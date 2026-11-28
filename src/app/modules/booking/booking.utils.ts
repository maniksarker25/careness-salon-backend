import httpStatus from 'http-status';
import mongoose from 'mongoose';
import AppError from '../../error/appError';
import { ENUM_BOOKING_STATUS } from '../../utilities/enum';
import Booking from './booking.model';

export const BOOKING_MODIFY_CUTOFF_MS = 2 * 60 * 60 * 1000;

/**
 * A booking can be cancelled or rescheduled only while it is `booked` and
 * starts at least 2 hours from now.
 */
export const assertBookingCanBeModified = (
  booking: { status?: string; startTime: Date | string },
  action: 'cancel' | 'reschedule',
) => {
  if (booking.status !== ENUM_BOOKING_STATUS.BOOKED) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      'Booking not found',
      'BOOKING_NOT_FOUND',
    );
  }
  const msUntilStart = new Date(booking.startTime).getTime() - Date.now();
  if (msUntilStart < BOOKING_MODIFY_CUTOFF_MS) {
    throw action === 'cancel'
      ? new AppError(
          httpStatus.BAD_REQUEST,
          'You can only send a cancellation request at least 2 hours before the booking start time.',
          'BOOKING_CANCEL_TOO_LATE',
        )
      : new AppError(
          httpStatus.BAD_REQUEST,
          'You can only send a reschedule request at least 2 hours before the booking start time.',
          'BOOKING_RESCHEDULE_TOO_LATE',
        );
  }
};

/** The requested new start must be in the future and at least 2 hours away. */
export const assertNewSlotAllowed = (newStart: Date) => {
  const msFromNow = newStart.getTime() - Date.now();
  if (msFromNow <= 0) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'The new time slot cannot be in the past.',
      'BOOKING_NEW_SLOT_IN_PAST',
    );
  }
  if (msFromNow < BOOKING_MODIFY_CUTOFF_MS) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'The new time slot must be at least 2 hours from now.',
      'BOOKING_NEW_SLOT_TOO_SOON',
    );
  }
};

/**
 * Bookings that block [startDate, endDate) for a staff member: pending/booked
 * bookings plus the slot HELD by another booking's open reschedule request.
 */
export const findSlotConflicts = async (params: {
  staffId: unknown;
  startDate: Date;
  endDate: Date;
  excludeBookingId?: unknown;
  session?: mongoose.ClientSession;
}) => {
  const { staffId, startDate, endDate, excludeBookingId, session } = params;
  const query = Booking.find({
    ...(excludeBookingId ? { _id: { $ne: excludeBookingId } } : {}),
    staffId,
    $or: [
      {
        status: {
          $in: [ENUM_BOOKING_STATUS.PENDING, ENUM_BOOKING_STATUS.BOOKED],
        },
        startTime: { $lt: endDate },
        endTime: { $gt: startDate },
      },
      {
        status: ENUM_BOOKING_STATUS.BOOKED,
        'pendingRequest.type': 'reschedule',
        'pendingRequest.expiresAt': { $gt: new Date() },
        'pendingRequest.requestedStartTime': { $lt: endDate },
        'pendingRequest.requestedEndTime': { $gt: startDate },
      },
    ],
  });
  return session ? query.session(session) : query;
};

/** The booking's open (not yet expired) change request, if any. */
export const getActiveRequest = (booking: {
  pendingRequest?: { expiresAt?: Date } | null;
}) => {
  const request = booking.pendingRequest;
  if (!request) return null;
  if (request.expiresAt && new Date(request.expiresAt).getTime() <= Date.now()) {
    return null;
  }
  return request as NonNullable<typeof request> & {
    type: 'reschedule' | 'cancel';
    requestedBy: 'customer' | 'client';
    requestedStartTime?: Date;
    requestedEndTime?: Date;
    createdAt: Date;
    expiresAt: Date;
    notificationId?: mongoose.Types.ObjectId;
  };
};

export const pendingRequestExistsError = () =>
  new AppError(
    httpStatus.CONFLICT,
    'This booking already has a pending change request.',
    'BOOKING_REQUEST_PENDING',
  );

export const noPendingRequestError = () =>
  new AppError(
    httpStatus.CONFLICT,
    'This booking has no pending change request.',
    'BOOKING_NO_PENDING_REQUEST',
  );

export const requestForbiddenError = (message: string) =>
  new AppError(httpStatus.FORBIDDEN, message, 'BOOKING_REQUEST_FORBIDDEN');

export const requestExpiredError = () =>
  new AppError(httpStatus.CONFLICT, 'This request has expired.', 'BOOKING_REQUEST_EXPIRED');

/** Rejects answering a request once the booking started or is no longer booked. */
export const assertRequestNotExpired = (booking: {
  status?: string;
  startTime: Date | string;
}) => {
  if (
    booking.status !== ENUM_BOOKING_STATUS.BOOKED ||
    new Date(booking.startTime).getTime() <= Date.now()
  ) {
    throw requestExpiredError();
  }
};
