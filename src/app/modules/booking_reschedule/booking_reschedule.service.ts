/* eslint-disable @typescript-eslint/no-explicit-any */
import httpStatus from 'http-status';
import { JwtPayload } from 'jsonwebtoken';
import mongoose from 'mongoose';
import AppError from '../../error/appError';
import { ENUM_NOTIFICATION_TYPE } from '../../utilities/enum';
import { notifyRequestEvent } from '../notification/booking.notifications';
import { cancelBookingJobs, scheduleBookingJobs } from '../notification/notification.jobs';
import {
  declineChangeRequest,
  settleRequestNotification,
  createChangeRequest,
  partyRoleOf,
} from '../booking/booking.request';
import Booking from '../booking/booking.model';
import { ENUM_NOTIFICATION_TYPE as NOTIFICATION_EVENT_TYPE } from '../notification/notification.enum';
import Notification from '../notification/notification.model';
import { USER_ROLE } from '../user/user.constant';
import { ENUM_BOOKING_STATUS } from '../../utilities/enum';
import { formatSalonDate, toSalonDateTime } from '../../utilities/salonTime';
import { assertWithinBusinessHours } from '../bussinessHour/businessHour.utils';
import {
  assertBookingCanBeModified,
  assertRequestNotExpired,
  assertNewSlotAllowed,
  findSlotConflicts,
  getActiveRequest,
  noPendingRequestError,
  pendingRequestExistsError,
  requestForbiddenError,
} from '../booking/booking.utils';
import { IBookingReschedule } from './booking_reschedule.interface';

const assertUserCanRespondToRescheduleRequest = (
  userData: JwtPayload,
  notification: { type?: string; receiver?: unknown },
  booking: {
    customerId?: { toString(): string };
    shopId?: { toString(): string };
  },
) => {
  const profileId = userData.profileId?.toString();
  const isRescheduleRequest =
    notification.type === NOTIFICATION_EVENT_TYPE.BOOKING_RESCHEDULE_REQUESTED ||
    notification.type === ENUM_NOTIFICATION_TYPE.RESCHEDULE_BOOKING;
  const isReceiver =
    Boolean(profileId) && notification.receiver?.toString() === profileId;
  const isBookingParty =
    (userData.role === USER_ROLE.customer &&
      booking.customerId?.toString() === profileId) ||
    (userData.role === USER_ROLE.client &&
      booking.shopId?.toString() === profileId);

  if (!isRescheduleRequest || !isReceiver || !isBookingParty) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      'You are not allowed to respond to this reschedule request',
    );
  }
};

const createRescheduleRequest = async (
  userData: JwtPayload,
  payload: IBookingReschedule,
) => {
  const profileId = userData.profileId?.toString();
  const ownerFilter =
    profileId && userData.role === USER_ROLE.client
      ? { shopId: profileId }
      : profileId && userData.role === USER_ROLE.customer
        ? { customerId: profileId }
        : null;
  if (!ownerFilter) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      'You are not allowed to reschedule this booking',
    );
  }
  const booking = await Booking.findOne({
    _id: payload.bookingId,
    status: ENUM_BOOKING_STATUS.BOOKED,
    ...ownerFilter,
  });
  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  const actor = userData.role === USER_ROLE.client ? 'client' : 'customer';
  assertBookingCanBeModified(booking, 'reschedule', actor);
  if (getActiveRequest(booking)) throw pendingRequestExistsError();

  const startDate = toSalonDateTime(
    payload.rescheduleDate,
    payload.rescheduleTime,
  );
  if (Number.isNaN(startDate.getTime())) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Invalid reschedule date or time',
      'RESCHEDULE_INVALID_SLOT',
    );
  }
  if (startDate.getTime() === new Date(booking.startTime).getTime()) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'The selected time is the current appointment time',
      'RESCHEDULE_SAME_TIME',
    );
  }
  assertNewSlotAllowed(startDate, actor);

  const endDate = new Date(startDate);
  endDate.setMinutes(startDate.getMinutes() + booking.totalDuration);
  // Reject closed days and times outside the shop's / staff member's hours.
  await assertWithinBusinessHours({
    shopId: booking.shopId,
    staffId: booking.staffId,
    date: payload.rescheduleDate,
    startDate,
    endDate,
  });

  // Conflicts with other bookings, including slots held by their open
  // reschedule requests (this booking itself is ignored)
  const conflicts = await findSlotConflicts({
    staffId: booking.staffId,
    startDate,
    endDate,
    excludeBookingId: booking._id,
  });
  if (conflicts.length > 0) {
    throw new AppError(
      httpStatus.CONFLICT,
      'The selected time slot is conflict with other booking. Please choose a different time',
      'BOOKING_SLOT_CONFLICT',
    );
  }

  // Opens the request (holds the slot) and notifies the other side
  return createChangeRequest({
    booking,
    type: 'reschedule',
    requestedBy: userData.role === USER_ROLE.client ? 'client' : 'customer',
    requestedStartTime: startDate,
    requestedEndTime: endDate,
  });
};

const changeRescheduleRequestStatus = async (
  userData: JwtPayload,
  notificationId: string,
  status: string,
) => {
  let result;
  if (status === 'accept') {
    result = await acceptRescheduleRequest(userData, notificationId);
  } else {
    result = await rejectRescheduleRequest(userData, notificationId);
  }

  return result;
};

/**
 * Moves the booking to the requested time after re-checking that the slot is
 * still free and inside business hours. Used by the notification based
 * accept and by PATCH /booking/:id/pending-request/respond.
 */
export const acceptRescheduleCore = async (params: {
  accepter: 'customer' | 'client';
  booking: any;
  newStart: Date;
  notificationId?: string;
}) => {
  const { accepter, booking, newStart } = params;
  if (booking.status !== ENUM_BOOKING_STATUS.BOOKED) {
    throw new AppError(
      httpStatus.CONFLICT,
      'Only a booked appointment can be rescheduled',
    );
  }
  // the requester's time rules were checked when the request was made; on
  // accepting, the new time only has to be in the future
  assertNewSlotAllowed(newStart, 'client');
  const endDate = new Date(newStart.getTime() + booking.totalDuration * 60000);

  // Hours or bookings may have changed since the request was made.
  await assertWithinBusinessHours({
    shopId: booking.shopId,
    staffId: booking.staffId,
    date: formatSalonDate(newStart),
    startDate: newStart,
    endDate,
  });

  const session = await mongoose.startSession();
  let updatedBooking: any;
  try {
    session.startTransaction();
    const conflicts = await findSlotConflicts({
      staffId: booking.staffId,
      startDate: newStart,
      endDate,
      excludeBookingId: booking._id,
      session,
    });
    if (conflicts.length > 0) {
      throw new AppError(
        httpStatus.CONFLICT,
        'The selected time slot is conflict with other booking. Please choose a different time',
        'BOOKING_SLOT_CONFLICT',
      );
    }

    updatedBooking = await Booking.findOneAndUpdate(
      { _id: booking._id, status: ENUM_BOOKING_STATUS.BOOKED },
      {
        $set: {
          startTime: newStart,
          endTime: endDate,
          slotHeld: true,
          pendingRequest: null,
        },
      },
      { new: true, session },
    );
    if (!updatedBooking) {
      throw new AppError(
        httpStatus.CONFLICT,
        'Booking status changed before the reschedule was accepted.',
      );
    }
    await session.commitTransaction();
  } catch (error) {
    await session.abortTransaction();
    const code =
      (error as { code?: number; cause?: { code?: number } })?.code ??
      (error as { cause?: { code?: number } })?.cause?.code;
    if (code === 11000) {
      throw new AppError(
        httpStatus.CONFLICT,
        'The selected time slot is conflict with other booking. Please choose a different time',
        'BOOKING_SLOT_CONFLICT',
      );
    }
    throw error;
  } finally {
    session.endSession();
  }

  const request = booking.pendingRequest;
  await settleRequestNotification(
    request,
    params.notificationId,
    'accepted',
  );
  try {
    // reminders and the review request follow the new time
    await cancelBookingJobs(updatedBooking._id);
    await scheduleBookingJobs(updatedBooking, { reset: true });
    await notifyRequestEvent({
      type: 'RESCHEDULE_ACCEPTED',
      bookingId: updatedBooking,
      actorRole: accepter,
      occurrence: new Date(request?.createdAt || Date.now()).getTime(),
    });
  } catch (error) {
    console.error('Post-reschedule follow-up failed:', error);
  }
  return updatedBooking;
};

const acceptRescheduleRequest = async (
  userData: JwtPayload,
  notificationId: string,
) => {
  const notification: any = await Notification.findById(notificationId);
  if (!notification) {
    throw new AppError(httpStatus.NOT_FOUND, 'Notification not found');
  }
  const booking = await Booking.findById(notification.bookingId);

  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  assertUserCanRespondToRescheduleRequest(userData, notification, booking);
  if (notification.requestStatus) throw noPendingRequestError();
  assertRequestNotExpired(booking);
  // requests made after the pending-request rollout are tracked on the booking
  if (booking.pendingRequest && !getActiveRequest(booking)) {
    throw noPendingRequestError();
  }
  if (!notification.rescheduleDateTime) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Reschedule time is missing');
  }
  await acceptRescheduleCore({
    accepter: userData.role === USER_ROLE.client ? 'client' : 'customer',
    booking,
    newStart: new Date(notification.rescheduleDateTime),
    notificationId,
  });
};

const rejectRescheduleRequest = async (
  userData: JwtPayload,
  notificationId: string,
) => {
  const notification = await Notification.findById(notificationId);
  if (!notification) {
    throw new AppError(httpStatus.NOT_FOUND, 'Notification not found');
  }
  const booking = await Booking.findById(notification.bookingId);

  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  assertUserCanRespondToRescheduleRequest(userData, notification, booking);
  if ((notification as any).requestStatus) throw noPendingRequestError();
  assertRequestNotExpired(booking);
  await declineChangeRequest({
    booking,
    actorRole: partyRoleOf(userData, booking) || 'customer',
    fallbackNotificationId: notificationId,
    fallbackType: 'reschedule',
  });
};

const RescheduleRequestServices = {
  createRescheduleRequest,
  changeRescheduleRequestStatus,
};

export default RescheduleRequestServices;
