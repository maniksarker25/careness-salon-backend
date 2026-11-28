/* eslint-disable @typescript-eslint/no-explicit-any */
import ScheduledNotification from './scheduledNotification.model';

const HOUR = 60 * 60 * 1000;

const BOOKING_JOB_TYPES = [
  'REMINDER_24H',
  'REMINDER_2H',
  'REVIEW_REQUEST',
  'REVIEW_REQUEST_FOLLOWUP',
];

type Job = {
  key: string;
  type: string;
  recipientUserId: string;
  bookingId?: any;
  sendAt: Date;
  payload?: Record<string, unknown>;
};

/**
 * Inserts the job; an existing key is left untouched. With `reset` the job is
 * re-armed instead (used when a booking moves to a new time).
 */
export const upsertJob = async (job: Job, reset = false) => {
  const { key, ...fields } = job;
  try {
    if (reset) {
      await ScheduledNotification.updateOne(
        { key },
        {
          $set: { ...fields, status: 'pending', attempts: 0 },
          $unset: { lastError: 1, sentAt: 1 },
        },
        { upsert: true },
      );
    } else {
      await ScheduledNotification.updateOne(
        { key },
        { $setOnInsert: { ...fields, status: 'pending' } },
        { upsert: true },
      );
    }
  } catch (error: any) {
    if (error?.code !== 11000) throw error; // concurrent insert of the same key
  }
};

/** Cancels the not-yet-sent reminders and review requests of a booking. */
export const cancelBookingJobs = async (bookingId: any) => {
  await ScheduledNotification.updateMany(
    { bookingId, status: 'pending', type: { $in: BOOKING_JOB_TYPES } },
    { $set: { status: 'canceled' } },
  );
};

/**
 * Schedules 24h / 2h reminders and the review request of a booking. Reminders
 * whose time has already passed (booking made too close to the start) are
 * skipped. `reset` re-creates them after a reschedule.
 */
export const scheduleBookingJobs = async (
  booking: {
    _id: any;
    customerId?: any;
    startTime: Date;
    endTime: Date;
  },
  opts: { reset?: boolean } = {},
) => {
  if (!booking.customerId) return;
  if (opts.reset) await cancelBookingJobs(booking._id);

  const base = {
    recipientUserId: booking.customerId.toString(),
    bookingId: booking._id,
    payload: { startTime: booking.startTime.getTime() },
  };
  const id = booking._id.toString();
  const now = Date.now();
  const start = booking.startTime.getTime();

  const jobs: Job[] = [
    {
      ...base,
      key: `booking_${id}_reminder_24h`,
      type: 'REMINDER_24H',
      sendAt: new Date(start - 24 * HOUR),
    },
    {
      ...base,
      key: `booking_${id}_reminder_2h`,
      type: 'REMINDER_2H',
      sendAt: new Date(start - 2 * HOUR),
    },
    {
      ...base,
      key: `booking_${id}_review_request`,
      type: 'REVIEW_REQUEST',
      sendAt: new Date(booking.endTime.getTime() + 2 * HOUR),
    },
  ];
  for (const job of jobs) {
    if (job.type !== 'REVIEW_REQUEST' && job.sendAt.getTime() <= now) continue;
    await upsertJob(job, opts.reset);
  }
};
