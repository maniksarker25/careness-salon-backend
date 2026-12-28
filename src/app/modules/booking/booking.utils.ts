import httpStatus from 'http-status';
import mongoose from 'mongoose';
import AppError from '../../error/appError';
import { ENUM_BOOKING_STATUS } from '../../utilities/enum';
import Booking from './booking.model';

/** Free cancellation / rescheduling window for customers (Build 13 R-02). */
export const BOOKING_MODIFY_CUTOFF_MS = 24 * 60 * 60 * 1000;

/**
 * Minimum notice for a new customer appointment time: online payment and
 * customer reschedule targets must be at least this far away.
 */
export const BOOKING_MIN_NOTICE_MS = 2 * 60 * 60 * 1000;

export type BookingActor = 'customer' | 'client';

type RuleBooking = { paymentType?: string; startTime: Date | string };

const msUntilStart = (booking: { startTime: Date | string }) =>
  new Date(booking.startTime).getTime() - Date.now();

/**
 * Customer rules (window 24h since Build 13). The window protects the salon,
 * so it only binds customers; the salon itself may cancel / reschedule any
 * time before start.
 *   canCancel     = until the appointment starts
 *   canReschedule = startsIn >= 24h
 * A cancellation requested inside the 24h window is recorded as short-notice;
 * online-paid: 50 % is refunded, the salon keeps 50 % (client 28 Dec 2026);
 * pay at salon: the amount is owed to the salon under the T&C.
 */
export const customerCanCancel = (booking: RuleBooking) => msUntilStart(booking) > 0;

/** A customer cancellation requested now would be a late one (50/50 if online). */
export const isLateCancellation = (booking: RuleBooking) =>
  msUntilStart(booking) < BOOKING_MODIFY_CUTOFF_MS;

export const customerCanReschedule = (booking: RuleBooking) =>
  msUntilStart(booking) >= BOOKING_MODIFY_CUTOFF_MS;

/** Whether the 24 hour window applies to this request. */
export const isBoundByCutoff = (
  _booking: RuleBooking,
  action: 'cancel' | 'reschedule',
  actor: BookingActor,
) => actor === 'customer' && action === 'reschedule';

/**
 * A change request needs a `booked` booking that has not started yet; for
 * customers the B-20 time rules apply on top.
 */
export const assertBookingCanBeModified = (
  booking: { status?: string; paymentType?: string; startTime: Date | string },
  action: 'cancel' | 'reschedule',
  actor: BookingActor,
) => {
  if (booking.status !== ENUM_BOOKING_STATUS.BOOKED) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      'Booking not found',
      'BOOKING_NOT_FOUND',
    );
  }
  if (msUntilStart(booking) <= 0) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'This appointment has already started.',
      'BOOKING_ALREADY_STARTED',
    );
  }
  if (actor !== 'customer') return;
  if (action === 'cancel' && !customerCanCancel(booking)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'This appointment has already started.',
      'BOOKING_CANCEL_TOO_LATE',
    );
  }
  if (action === 'reschedule' && !customerCanReschedule(booking)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'You can only send a reschedule request at least 24 hours before the booking start time.',
      'BOOKING_RESCHEDULE_TOO_LATE',
    );
  }
};

/**
 * When an open request lapses: customer reschedule requests at the 24 hour
 * cutoff, everything else (cancellations, salon requests) at start.
 */
export const requestExpiryFor = (
  booking: RuleBooking,
  action: 'cancel' | 'reschedule',
  actor: BookingActor,
) => {
  const start = new Date(booking.startTime).getTime();
  return new Date(
    isBoundByCutoff(booking, action, actor) ? start - BOOKING_MODIFY_CUTOFF_MS : start,
  );
};

/**
 * A new appointment time can never be in the past; customers must also pick
 * a time at least 2 hours away (BOOKING_MIN_NOTICE_MS). The salon may choose
 * any future time.
 */
export const assertNewSlotAllowed = (
  newStart: Date,
  actor: BookingActor = 'customer',
) => {
  const msFromNow = newStart.getTime() - Date.now();
  if (msFromNow <= 0) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'The new time slot cannot be in the past.',
      'BOOKING_NEW_SLOT_IN_PAST',
    );
  }
  if (actor === 'customer' && msFromNow < BOOKING_MIN_NOTICE_MS) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'The new time slot must be at least 2 hours from now.',
      'BOOKING_NEW_SLOT_TOO_SOON',
    );
  }
};

/**
 * New bookings: never in the past (for anyone, the salon included). Online
 * payment needs at least 2 hours notice (B-20); pay-at-salon and
 * salon (walk-in) bookings may start any time from now.
 */
export const assertNewBookingStart = (start: Date, onlinePayment: boolean) => {
  const msFromNow = start.getTime() - Date.now();
  if (Number.isNaN(msFromNow)) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Invalid booking date or time', 'BOOKING_INVALID_SLOT');
  }
  if (msFromNow <= 0) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'The selected time is in the past.',
      'BOOKING_SLOT_IN_PAST',
    );
  }
  if (onlinePayment && msFromNow < BOOKING_MIN_NOTICE_MS) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Online payment is only available for appointments at least 2 hours from now.',
      'BOOKING_ONLINE_TOO_SOON',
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
