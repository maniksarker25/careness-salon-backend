/* eslint-disable @typescript-eslint/no-explicit-any */
import cron from 'node-cron';
import { ENUM_BOOKING_STATUS } from '../../utilities/enum';
import {
  formatSalonDate,
  formatSalonTime,
  salonDayRange,
} from '../../utilities/salonTime';
import Booking from '../booking/booking.model';
import { Rating } from '../rating/rating.model';
import {
  bookingVars,
  loadBookingContext,
  notifyRequestEvent,
} from './booking.notifications';
import { notify, sendPushToProfile } from './notification.dispatcher';
import { upsertJob } from './notification.jobs';
import { settleRequestNotification } from '../booking/booking.request';
import { NotifLang, renderNotification } from './notification.i18n';
import ScheduledNotification from './scheduledNotification.model';
import Notification from './notification.model';
import buildNotificationEmail from '../../mailTemplete/notificationEmail';

const HOUR = 60 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const BATCH_LIMIT = 200;
// the auto-complete job needs up to 3h15 after the end; give up on review requests after this
const REVIEW_GIVE_UP_MS = 6 * HOUR;
const REVIEW_RETRY_MS = 15 * 60 * 1000;
const REVIEW_CYCLE_MS = 7 * 24 * HOUR;

type Outcome = { retryAt?: Date } | void;

// Deferred pushes that no longer make sense once the booking is canceled.
const STALE_IF_CANCELED = new Set([
  'BOOKING_CREATED',
  'BOOKING_CONFIRMED',
  'RESCHEDULE_REQUESTED',
  'RESCHEDULE_ACCEPTED',
  'RESCHEDULE_DECLINED',
  'CANCEL_REQUESTED',
  'REQUEST_WITHDRAWN',
  'REQUEST_EXPIRED',
]);

const byLang = <T>(build: (lang: NotifLang) => T) => ({
  de: build('de'),
  en: build('en'),
});

/* ------------------------------ job handlers ------------------------------ */
const sendReminder = async (job: any, kind: '24H' | '2H') => {
  const ctx = await loadBookingContext(job.bookingId);
  if (!ctx) return;
  const { booking, bookingId } = ctx;
  // moved, canceled or finished since scheduling: a fresh job exists (or none is wanted)
  if (
    booking.status !== ENUM_BOOKING_STATUS.BOOKED ||
    booking.startTime.getTime() !== job.payload?.startTime
  ) {
    return;
  }
  const type = kind === '24H' ? 'REMINDER_24H' : 'REMINDER_2H';
  const vars = byLang((lang) => bookingVars(ctx, lang));
  await notify({
    type,
    category: 'reminders',
    recipient: { profileId: booking.customerId.toString(), role: 'customer' },
    dedupeKey: `booking_${bookingId}_${type.toLowerCase()}_${booking.startTime.getTime()}`,
    bookingId,
    image: ctx.shop?.shopImages?.[0] || '',
    varsByLang: vars,
    // the 2h reminder is push only (plus the in-app entry every notification gets)
    email:
      kind === '24H'
        ? ({ lang, firstName }) => {
            const { title, body } = renderNotification(type, lang, vars[lang]);
            return {
              subject: title,
              html: buildNotificationEmail({
                lang,
                title,
                firstName,
                paragraphs: [body],
              }),
            };
          }
        : undefined,
  });
};

const sendReviewRequest = async (job: any, followUp: boolean): Promise<Outcome> => {
  const booking = await Booking.findById(job.bookingId);
  if (!booking || !booking.customerId) return;
  if (booking.status === ENUM_BOOKING_STATUS.BOOKED) {
    // not completed yet (auto-complete runs up to ~3h after the end)
    if (Date.now() - booking.endTime.getTime() < REVIEW_GIVE_UP_MS) {
      return { retryAt: new Date(Date.now() + REVIEW_RETRY_MS) };
    }
    return;
  }
  if (booking.status !== ENUM_BOOKING_STATUS.COMPLETED || booking.isNoShow) {
    return;
  }
  // ratings are per salon (not per booking): enough reviews for the completed visits?
  const [reviews, visits] = await Promise.all([
    Rating.countDocuments({
      customer: booking.customerId,
      shop: booking.shopId,
    }),
    Booking.countDocuments({
      customerId: booking.customerId,
      shopId: booking.shopId,
      status: ENUM_BOOKING_STATUS.COMPLETED,
      isNoShow: { $ne: true },
    }),
  ]);
  if (reviews >= visits) return;

  // One review cycle (request + one follow-up) per customer and salon: skip
  // if another booking at the same salon already triggered a prompt recently.
  const sameSalonBookingIds = await Booking.find({
    customerId: booking.customerId,
    shopId: booking.shopId,
    _id: { $ne: booking._id },
  }).distinct('_id');
  if (sameSalonBookingIds.length) {
    const recentPrompt = await Notification.exists({
      type: 'REVIEW_REQUEST',
      bookingId: { $in: sameSalonBookingIds },
      createdAt: { $gte: new Date(Date.now() - REVIEW_CYCLE_MS) },
    });
    if (recentPrompt) return;
  }

  const ctx = await loadBookingContext(booking);
  if (!ctx) return;
  const bookingId = ctx.bookingId;
  const vars = byLang((lang) => ({
    ...bookingVars(ctx, lang),
    followUp,
  }));
  await notify({
    type: 'REVIEW_REQUEST',
    category: 'reviews',
    recipient: { profileId: booking.customerId.toString(), role: 'customer' },
    dedupeKey: `booking_${bookingId}_review_${followUp ? 'followup' : 'request'}`,
    bookingId,
    image: ctx.shop?.shopImages?.[0] || '',
    varsByLang: vars,
    email: ({ lang, firstName }) => {
      const { title, body } = renderNotification(
        'REVIEW_REQUEST',
        lang,
        vars[lang],
      );
      return {
        subject: title,
        html: buildNotificationEmail({
          lang,
          title,
          firstName,
          paragraphs: [body],
        }),
      };
    },
  });

  // one reminder 24h later, then never
  if (!followUp) {
    await upsertJob({
      key: `booking_${bookingId}_review_followup`,
      type: 'REVIEW_REQUEST_FOLLOWUP',
      recipientUserId: booking.customerId.toString(),
      bookingId: booking._id,
      sendAt: new Date(Date.now() + 24 * HOUR),
    });
  }
};

const sendDailyAgenda = async (job: any) => {
  const { shopId, date } = job.payload || {};
  if (!shopId || !date) return;
  const { start, end } = salonDayRange(date);
  const bookings = await Booking.find({
    shopId,
    status: ENUM_BOOKING_STATUS.BOOKED,
    startTime: { $gte: start, $lt: end },
  })
    .select('startTime')
    .sort({ startTime: 1 })
    .lean();
  if (bookings.length === 0) return;
  const vars = {
    count: bookings.length,
    time: formatSalonTime(bookings[0].startTime),
  };
  await notify({
    type: 'DAILY_AGENDA',
    category: 'reminders',
    recipient: { profileId: String(shopId), role: 'client' },
    dedupeKey: `agenda_${shopId}_${date}`,
    vars,
  });
};

const processJob = async (job: any): Promise<Outcome> => {
  switch (job.type) {
    case 'REMINDER_24H':
      return sendReminder(job, '24H');
    case 'REMINDER_2H':
      return sendReminder(job, '2H');
    case 'REVIEW_REQUEST':
      return sendReviewRequest(job, false);
    case 'REVIEW_REQUEST_FOLLOWUP':
      return sendReviewRequest(job, true);
    case 'DAILY_AGENDA':
      return sendDailyAgenda(job);
    case 'DEFERRED_PUSH': {
      if (job.bookingId && STALE_IF_CANCELED.has(job.payload?.data?.type)) {
        const booking = await Booking.findById(job.bookingId).select('status');
        if (!booking || booking.status === ENUM_BOOKING_STATUS.CANCELED) return;
      }
      return sendPushToProfile(job.recipientUserId, job.payload);
    }
    default:
      return;
  }
};

/* --------------------------------- worker --------------------------------- */
export const processDueJobs = async () => {
  for (let i = 0; i < BATCH_LIMIT; i += 1) {
    // atomic claim: a job is handled by exactly one worker run
    const job: any = await ScheduledNotification.findOneAndUpdate(
      { status: 'pending', sendAt: { $lte: new Date() } },
      { $set: { status: 'sent', sentAt: new Date() }, $inc: { attempts: 1 } },
      { sort: { sendAt: 1 }, new: true },
    );
    if (!job) return;
    try {
      const outcome = await processJob(job);
      if (outcome && outcome.retryAt) {
        await ScheduledNotification.updateOne(
          { _id: job._id },
          {
            $set: { status: 'pending', sendAt: outcome.retryAt },
            $unset: { sentAt: 1 },
            $inc: { attempts: -1 },
          },
        );
      }
    } catch (error: any) {
      console.error(`Scheduled notification ${job.key} failed:`, error);
      await ScheduledNotification.updateOne(
        { _id: job._id },
        job.attempts >= MAX_ATTEMPTS
          ? { $set: { status: 'canceled', lastError: String(error?.message) } }
          : {
              $set: {
                status: 'pending',
                lastError: String(error?.message),
                sendAt: new Date(Date.now() + job.attempts * 2 * 60 * 1000),
              },
            },
      );
    }
  }
};

// 08:00 Europe/Berlin: one agenda per salon with appointments today. The job
// is created during the first minutes after 08:00 (tolerates a short restart);
// its unique key makes repeated runs harmless.
const enqueueDailyAgendas = async () => {
  const time = formatSalonTime(new Date());
  if (time < '08:00' || time > '08:10') return;
  const date = formatSalonDate();
  const { start, end } = salonDayRange(date);
  const shopIds = await Booking.distinct('shopId', {
    status: ENUM_BOOKING_STATUS.BOOKED,
    startTime: { $gte: start, $lt: end },
  });
  for (const shopId of shopIds) {
    await upsertJob({
      key: `agenda_${shopId}_${date}`,
      type: 'DAILY_AGENDA',
      recipientUserId: shopId.toString(),
      sendAt: new Date(),
      payload: { shopId: shopId.toString(), date },
    });
  }
};

// Clears reschedule / cancel requests whose time ran out (2h before the start).
export const expirePendingRequests = async () => {
  const now = new Date();
  const due = await Booking.find({
    'pendingRequest.expiresAt': { $lte: now },
  })
    .select('_id pendingRequest')
    .limit(BATCH_LIMIT)
    .lean();
  for (const { _id } of due) {
    // only the run that actually clears the request notifies
    const before: any = await Booking.findOneAndUpdate(
      { _id, 'pendingRequest.expiresAt': { $lte: now } },
      { $set: { pendingRequest: null } },
      { new: false },
    );
    const request = before?.pendingRequest;
    if (!request) continue;
    try {
      await settleRequestNotification(request, undefined, 'expired');
      await notifyRequestEvent({
        type: 'REQUEST_EXPIRED',
        bookingId: _id,
        actorRole: request.requestedBy,
        both: true,
        occurrence: new Date(request.createdAt).getTime(),
      });
    } catch (error) {
      console.error(`Request expiry notification failed for ${_id}:`, error);
    }
  }
};

let running = false;
cron.schedule('* * * * *', async () => {
  if (running) return;
  running = true;
  try {
    await expirePendingRequests();
    await enqueueDailyAgendas();
    await processDueJobs();
  } catch (error) {
    console.error('Notification worker error:', error);
  } finally {
    running = false;
  }
});
