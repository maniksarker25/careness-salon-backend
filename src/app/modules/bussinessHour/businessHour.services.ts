/* eslint-disable @typescript-eslint/no-explicit-any */
import httpStatus from 'http-status';
import { JwtPayload } from 'jsonwebtoken';
import { Types } from 'mongoose';
import AppError from '../../error/appError';
import {
  formatSalonDate,
  formatSalonTime,
  getSalonWeekday,
  getUpcomingSalonDates,
  isValidDateOnly,
  toSalonDateTime,
} from '../../utilities/salonTime';
import BlockHour from '../blockHour/blockHour.model';
import Booking from '../booking/booking.model';
import Staff from '../staff/staff.model';
import { ENUM_BOOKING_STATUS } from '../../utilities/enum';
import { IBusinessHour } from './businessHour.interface';
import BusinessHour from './businessHour.model';
import {
  loadHoursByDay,
  normalizeTime,
  ownsBusinessHour,
  resolveEffectiveHours,
  sortByWeekday,
} from './businessHour.utils';

const AVAILABLE_DATES_WINDOW_DAYS = 14;
const SLOT_MINUTES = 15;
const SLOT_MS = SLOT_MINUTES * 60 * 1000;
const MAX_DURATION_MINUTES = 12 * 60;

const getStaffOrThrow = async (staffId: string) => {
  const staff = await Staff.findById(staffId).select('shop').lean();
  if (!staff) {
    throw new AppError(httpStatus.NOT_FOUND, 'Staff not found');
  }
  return staff;
};

/** Optional `duration` query value (minutes) -> ms; invalid values fall back to one slot. */
const durationMsOf = (duration?: unknown) => {
  const minutes = Number(duration);
  if (!Number.isFinite(minutes) || minutes <= 0) return SLOT_MS;
  return Math.min(Math.ceil(minutes), MAX_DURATION_MINUTES) * 60 * 1000;
};

type Busy = { start: number; end: number };

/** Bookings and active reschedule holds of the staff member inside [from, to). */
const loadBusyRanges = async (
  staffId: string,
  from: Date,
  to: Date,
  excludeBookingId?: string,
): Promise<Busy[]> => {
  const exclude =
    excludeBookingId && Types.ObjectId.isValid(excludeBookingId)
      ? { _id: { $ne: new Types.ObjectId(excludeBookingId) } }
      : {};
  const [bookings, holds] = await Promise.all([
    Booking.find({
      ...exclude,
      staffId,
      status: {
        $in: [ENUM_BOOKING_STATUS.PENDING, ENUM_BOOKING_STATUS.BOOKED],
      },
      startTime: { $lt: to },
      endTime: { $gt: from },
    })
      .select('startTime endTime')
      .lean(),
    // a pending reschedule request holds its requested slot (see findSlotConflicts)
    Booking.find({
      ...exclude,
      staffId,
      status: ENUM_BOOKING_STATUS.BOOKED,
      'pendingRequest.type': 'reschedule',
      'pendingRequest.expiresAt': { $gt: new Date() },
      'pendingRequest.requestedStartTime': { $lt: to },
      'pendingRequest.requestedEndTime': { $gt: from },
    })
      .select('pendingRequest')
      .lean(),
  ]);
  return [
    ...bookings.map((b: any) => ({
      start: new Date(b.startTime).getTime(),
      end: new Date(b.endTime).getTime(),
    })),
    ...holds.map((b: any) => ({
      start: new Date(b.pendingRequest.requestedStartTime).getTime(),
      end: new Date(b.pendingRequest.requestedEndTime).getTime(),
    })),
  ];
};

/**
 * All 15-minute start times of one salon day. A start is free when the whole
 * service (`durationMs`) fits before closing, overlaps no booking / reschedule
 * hold / block hour and has not begun yet.
 */
const buildDaySlots = (
  date: string,
  effective: { openTime: string; closeTime: string },
  blockHours: { startTime: string; endTime: string }[],
  busy: Busy[],
  durationMs: number,
) => {
  const openMs = toSalonDateTime(date, effective.openTime).getTime();
  const closeMs = toSalonDateTime(date, effective.closeTime).getTime();
  const nowMs = Date.now();
  const blocked = blockHours.map((bh) => ({
    start: toSalonDateTime(date, bh.startTime).getTime(),
    end: toSalonDateTime(date, bh.endTime).getTime(),
  }));
  const slots: { time: string; isBooked: boolean }[] = [];

  for (let startMs = openMs; startMs < closeMs; startMs += SLOT_MS) {
    // starts that are already over are not listed at all
    if (startMs + SLOT_MS <= nowMs) continue;
    const time = formatSalonTime(new Date(startMs));
    // a start inside a block hour is not listed (break, not booked out)
    if (blocked.some((b) => startMs >= b.start && startMs < b.end)) continue;

    const endMs = startMs + durationMs;
    const overlaps = (r: Busy) => startMs < r.end && endMs > r.start;
    const isBooked =
      startMs < nowMs ||
      endMs > closeMs ||
      blocked.some(overlaps) ||
      busy.some(overlaps);
    slots.push({ time, isBooked });
  }
  return slots;
};

const getAvailableDates = async (
  staffId: string,
  opts: { duration?: unknown; excludeBookingId?: string } = {},
) => {
  const staff = await getStaffOrThrow(staffId);
  const hours = await loadHoursByDay(staff.shop, staffId);
  const durationMs = durationMsOf(opts.duration);
  const dates = getUpcomingSalonDates(AVAILABLE_DATES_WINDOW_DAYS);

  const [blockHours, busy] = await Promise.all([
    BlockHour.find({
      $or: [
        { entityId: staffId, entityType: 'Staff' },
        { entityId: staff.shop, entityType: 'Shop' },
      ],
    })
      .select('day startTime endTime')
      .lean(),
    loadBusyRanges(
      staffId,
      toSalonDateTime(dates[0], '00:00'),
      toSalonDateTime(dates[dates.length - 1], '23:59'),
      opts.excludeBookingId,
    ),
  ]);

  return dates.map((date) => {
    const day = getSalonWeekday(date);
    const effective = resolveEffectiveHours(
      hours.shop.get(day),
      hours.staff.get(day),
    );
    if (!effective.isOpen) {
      return { date, day, isAvailable: false, isClosed: true, freeSlots: 0 };
    }
    const freeSlots = buildDaySlots(
      date,
      effective,
      blockHours.filter((bh: any) => bh.day === day),
      busy,
      durationMs,
    ).filter((slot) => !slot.isBooked).length;

    // closed days and days without a free start look the same in the app (CR-02)
    return {
      date,
      day,
      isAvailable: freeSlots > 0,
      isClosed: false,
      freeSlots,
      openTime: effective.openTime,
      closeTime: effective.closeTime,
    };
  });
};

const getAvailableTimeSlots = async (
  staffId: string,
  date: string,
  opts: { duration?: unknown; excludeBookingId?: string } = {},
) => {
  if (!isValidDateOnly(date)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Date is required in YYYY-MM-DD format',
    );
  }

  const staff = await getStaffOrThrow(staffId);
  const day = getSalonWeekday(date);

  const hours = await loadHoursByDay(staff.shop, staffId);
  const effective = resolveEffectiveHours(
    hours.shop.get(day),
    hours.staff.get(day),
  );
  // shop closed, staff closed, or no usable hours -> nothing to book
  if (!effective.isOpen) return [];
  if (date < formatSalonDate()) return [];

  const [blockHours, busy] = await Promise.all([
    BlockHour.find({
      $or: [
        { entityId: staffId, entityType: 'Staff' },
        { entityId: staff.shop, entityType: 'Shop' },
      ],
      day,
    })
      .select('startTime endTime')
      .lean(),
    loadBusyRanges(
      staffId,
      toSalonDateTime(date, effective.openTime),
      toSalonDateTime(date, effective.closeTime),
      opts.excludeBookingId,
    ),
  ]);

  return buildDaySlots(
    date,
    effective,
    blockHours,
    busy,
    durationMsOf(opts.duration),
  );
};

const getBusinessHour = async (entityId: string, entityType: string) => {
  const [businessHours, blockHours] = await Promise.all([
    BusinessHour.find({ entityId, entityType }).lean(),
    BlockHour.find({ entityId, entityType }).lean(),
  ]);

  return sortByWeekday(businessHours).map((bh) => ({
    ...bh,
    blockHours: blockHours
      .filter((block) => block.day === bh.day)
      .map(({ startTime, endTime, _id }) => ({ startTime, endTime, _id })),
  }));
};

const updateBusinessHour = async (
  userData: JwtPayload,
  id: string,
  payload: Partial<IBusinessHour>,
) => {
  const businessHour = await BusinessHour.findById(id);
  if (!businessHour) {
    throw new AppError(httpStatus.NOT_FOUND, 'Business hour not found');
  }

  const canEdit = await ownsBusinessHour(
    businessHour.entityType,
    businessHour.entityId,
    userData.profileId,
  );
  if (!canEdit) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      'You are not allowed to update these business hours',
    );
  }

  // day / entityId / entityType are never editable. null or missing times
  // mean "leave unchanged" (apps often send null when a day is closed).
  const update: Partial<IBusinessHour> = {};
  if (typeof payload.isClosed === 'boolean') update.isClosed = payload.isClosed;
  if (payload.openTime != null) {
    const openTime = normalizeTime(payload.openTime);
    if (!openTime) {
      throw new AppError(httpStatus.BAD_REQUEST, 'Invalid open time format');
    }
    update.openTime = openTime;
  }
  if (payload.closeTime != null) {
    const closeTime = normalizeTime(payload.closeTime);
    if (!closeTime) {
      throw new AppError(httpStatus.BAD_REQUEST, 'Invalid close time format');
    }
    update.closeTime = closeTime;
  }

  // validate the resulting state, not just the patch
  const isClosed = update.isClosed ?? businessHour.isClosed;
  const openTime = update.openTime ?? businessHour.openTime;
  const closeTime = update.closeTime ?? businessHour.closeTime;
  if (!isClosed) {
    if (!openTime || !closeTime) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        'Open time and close time are required for an open day',
      );
    }
    if (openTime >= closeTime) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        'Close time must be after open time',
      );
    }
  }

  return BusinessHour.findByIdAndUpdate(
    id,
    { $set: update },
    { new: true, runValidators: true },
  );
};

const BusinessHourServices = {
  getAvailableDates,
  getAvailableTimeSlots,
  getBusinessHour,
  updateBusinessHour,
};

export default BusinessHourServices;
