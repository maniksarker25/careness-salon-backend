/* eslint-disable @typescript-eslint/no-explicit-any */
import { JwtPayload } from 'jsonwebtoken';
import { ENUM_BOOKING_STATUS } from '../../utilities/enum';
import { notifyRequestEvent } from '../notification/booking.notifications';
import Notification from '../notification/notification.model';
import { USER_ROLE } from '../user/user.constant';
import Booking from './booking.model';
import {
  BOOKING_MODIFY_CUTOFF_MS,
  getActiveRequest,
  noPendingRequestError,
  pendingRequestExistsError,
  requestForbiddenError,
} from './booking.utils';

/** Which side of the booking the logged in user is, or null for outsiders. */
export const partyRoleOf = (
  user: JwtPayload,
  booking: { customerId?: any; shopId?: any },
): 'customer' | 'client' | null => {
  const profileId = user.profileId?.toString();
  if (!profileId) return null;
  if (user.role === USER_ROLE.customer && booking.customerId?.toString() === profileId) {
    return 'customer';
  }
  if (user.role === USER_ROLE.client && booking.shopId?.toString() === profileId) {
    return 'client';
  }
  return null;
};

export type RequestOutcome = 'accepted' | 'declined' | 'expired' | 'withdrawn';

/**
 * Keeps the request notification in the list but marks how it ended, so the
 * apps show "Accepted / Declined / Expired / Withdrawn" instead of the buttons.
 */
export const settleRequestNotification = async (
  request: { notificationId?: any } | null | undefined,
  fallbackNotificationId: string | undefined,
  requestStatus: RequestOutcome,
  declineReason?: string,
) => {
  const id = request?.notificationId || fallbackNotificationId;
  if (!id) return;
  const reason = declineReason?.trim();
  await Notification.updateOne(
    { _id: id },
    {
      $set: {
        requestStatus,
        ...(reason ? { declineReason: reason } : {}),
      },
    },
  );
};

/**
 * Opens a reschedule / cancel request on a booked booking. Atomic: a second
 * request while one is open fails with BOOKING_REQUEST_PENDING. The request
 * notification (old accept/decline flow) is stored on the request.
 */
export const createChangeRequest = async (params: {
  booking: any;
  type: 'reschedule' | 'cancel';
  requestedBy: 'customer' | 'client';
  requestedStartTime?: Date;
  requestedEndTime?: Date;
}) => {
  const { booking, type, requestedBy } = params;
  const now = new Date();
  const claimed: any = await Booking.findOneAndUpdate(
    {
      _id: booking._id,
      status: ENUM_BOOKING_STATUS.BOOKED,
      $or: [
        { pendingRequest: null },
        { 'pendingRequest.expiresAt': { $lte: now } },
      ],
    },
    {
      $set: {
        pendingRequest: {
          type,
          requestedBy,
          requestedStartTime: params.requestedStartTime,
          requestedEndTime: params.requestedEndTime,
          createdAt: now,
          expiresAt: new Date(booking.startTime.getTime() - BOOKING_MODIFY_CUTOFF_MS),
        },
      },
    },
    { new: true },
  );
  if (!claimed) throw pendingRequestExistsError();

  try {
    const result = await notifyRequestEvent({
      type: type === 'reschedule' ? 'RESCHEDULE_REQUESTED' : 'CANCEL_REQUESTED',
      bookingId: claimed,
      actorRole: requestedBy,
      requestedStartTime: params.requestedStartTime,
      occurrence: now.getTime(),
      storedType:
        type === 'reschedule'
          ? 'BOOKING_RESCHEDULE_REQUESTED'
          : 'BOOKING_CANCEL_REQUESTED',
      rescheduleDateTime: params.requestedStartTime,
      salonInitiatedCancel: type === 'cancel' && requestedBy === 'client',
    });
    const notificationId = (result as any)?.notificationId;
    if (notificationId) {
      claimed.pendingRequest.notificationId = notificationId;
      await Booking.updateOne(
        { _id: claimed._id },
        { $set: { 'pendingRequest.notificationId': notificationId } },
      );
    }
  } catch (error) {
    // the request exists even if telling the other side failed; it expires on its own
    console.error('Change request notification failed:', error);
  }
  return claimed;
};

/** Counterparty declines: the original appointment stands. */
export const declineChangeRequest = async (params: {
  booking: any;
  actorRole: 'customer' | 'client';
  reason?: string;
  fallbackNotificationId?: string;
  /** for legacy requests created before `pendingRequest` existed */
  fallbackType?: 'reschedule' | 'cancel';
}) => {
  const { booking, actorRole } = params;
  const request = booking.pendingRequest;
  const before: any = await Booking.findOneAndUpdate(
    { _id: booking._id, ...(request ? { 'pendingRequest.createdAt': request.createdAt } : {}) },
    { $set: { pendingRequest: null } },
    { new: false },
  );
  if (request && !before?.pendingRequest) throw noPendingRequestError();
  const type = request?.type || params.fallbackType;
  await settleRequestNotification(
    request,
    params.fallbackNotificationId,
    'declined',
    params.reason,
  );
  await notifyRequestEvent({
    type: type === 'cancel' ? 'CANCEL_DECLINED' : 'RESCHEDULE_DECLINED',
    bookingId: booking._id,
    actorRole,
    reason: params.reason,
    occurrence: new Date(request?.createdAt || Date.now()).getTime(),
  });
};

/** Requester takes the request back; the held slot is released. */
export const withdrawChangeRequest = async (user: JwtPayload, bookingId: string) => {
  const booking: any = await Booking.findById(bookingId);
  if (!booking) throw noPendingRequestError();
  const role = partyRoleOf(user, booking);
  if (!role) {
    throw requestForbiddenError('You are not a party of this booking.');
  }
  const request = getActiveRequest(booking);
  if (!request) throw noPendingRequestError();
  if (request.requestedBy !== role) {
    throw requestForbiddenError('Only the party that made the request can withdraw it.');
  }
  const before: any = await Booking.findOneAndUpdate(
    { _id: booking._id, 'pendingRequest.createdAt': request.createdAt },
    { $set: { pendingRequest: null } },
    { new: false },
  );
  if (!before?.pendingRequest) throw noPendingRequestError();
  await settleRequestNotification(request, undefined, 'withdrawn');
  await notifyRequestEvent({
    type: 'REQUEST_WITHDRAWN',
    bookingId: booking._id,
    actorRole: role,
    occurrence: new Date(request.createdAt).getTime(),
  });
  return Booking.findById(booking._id);
};
