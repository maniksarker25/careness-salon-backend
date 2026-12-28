/* eslint-disable @typescript-eslint/no-explicit-any */
import dayjs from 'dayjs';
import sendPushNotification from '../../helper/sendPushNotification';
import sendEmail from '../../utilities/sendEmail';
import { SALON_TIMEZONE } from '../../utilities/salonTime';
import Client from '../client/client.model';
import Customer from '../customer/customer.model';
import { Device } from '../device/device.model';
import { TNotificationPreferences } from '../user/user.interface';
import { User } from '../user/user.model';
import {
  NOTIFICATION_ENTITY,
  NotificationCategory,
  NotificationEvent,
} from './notification.enum';
import { NotifLang, NotifVars, renderNotification } from './notification.i18n';
import Notification from './notification.model';
import ScheduledNotification from './scheduledNotification.model';

export type RecipientRef = { profileId: string; role: 'customer' | 'client' };

export type ResolvedRecipient = RecipientRef & {
  email?: string;
  firstName?: string;
  language: NotifLang;
  timezoneOffset?: number;
  prefs: TNotificationPreferences;
};

export const DEFAULT_PREFERENCES: TNotificationPreferences = {
  bookings: { push: true, email: true },
  reminders: { push: true, email: false },
  reviews: { push: true, email: false },
  chat: { push: true, email: false },
  newBookings: { push: true, email: true },
  requests: { push: true, email: true },
  dailyAgenda: { push: true, email: false },
  payouts: { push: true, email: true },
  // L-05 / § 7 UWG: opt-in only
  marketing: { push: false, email: false },
};

/** Categories each role can see and change. */
export const PREFERENCE_CATEGORIES: Record<
  'customer' | 'client',
  (keyof TNotificationPreferences)[]
> = {
  customer: ['bookings', 'requests', 'reminders', 'reviews', 'chat', 'marketing'],
  client: [
    'newBookings',
    'requests',
    'dailyAgenda',
    'reviews',
    'payouts',
    'chat',
  ],
};

/** Preferences of one role only (missing keys filled with the defaults). */
export const preferencesForRole = (
  stored: Partial<Record<keyof TNotificationPreferences, any>> | null | undefined,
  role: 'customer' | 'client',
): Partial<TNotificationPreferences> => {
  const all = mergePreferences(stored);
  return Object.fromEntries(
    PREFERENCE_CATEGORIES[role].map((category) => [category, all[category]]),
  );
};

/** Shop owner category of an event (customers keep the category the caller passed). */
const OWNER_EVENT_CATEGORY: Record<string, NotificationCategory> = {
  BOOKING_CREATED: 'newBookings',
  BOOKING_CONFIRMED: 'newBookings',
  RESCHEDULE_REQUESTED: 'requests',
  RESCHEDULE_ACCEPTED: 'requests',
  RESCHEDULE_DECLINED: 'requests',
  CANCEL_REQUESTED: 'requests',
  CANCEL_ACCEPTED: 'requests',
  CANCEL_DECLINED: 'requests',
  REQUEST_EXPIRED: 'requests',
  REQUEST_WITHDRAWN: 'requests',
  DAILY_AGENDA: 'dailyAgenda',
  NEW_REVIEW: 'reviews',
  NEW_MESSAGE: 'chat',
  PAYMENT_SUCCEEDED: 'payouts',
  PAYMENT_FAILED: 'payouts',
  PAYOUT_INITIATED: 'payouts',
  PAYOUT_FAILED: 'payouts',
  PAYMENT_ATTENTION: 'payouts',
  ADMIN_FEE_ALERT: 'payouts',
};

const categoryFor = (
  role: 'customer' | 'client',
  type: string,
  requested: NotificationCategory,
): NotificationCategory =>
  role === 'client'
    ? OWNER_EVENT_CATEGORY[type] ||
      (requested === 'bookings' ? 'newBookings' : requested)
    : requested;

export const mergePreferences = (
  stored?: Partial<Record<keyof TNotificationPreferences, any>> | null,
): TNotificationPreferences => {
  const result = {} as TNotificationPreferences;
  (Object.keys(DEFAULT_PREFERENCES) as (keyof TNotificationPreferences)[]).forEach(
    (category) => {
      const value = stored?.[category];
      result[category] = {
        push:
          typeof value?.push === 'boolean'
            ? value.push
            : DEFAULT_PREFERENCES[category].push,
        email:
          typeof value?.email === 'boolean'
            ? value.email
            : DEFAULT_PREFERENCES[category].email,
      };
    },
  );
  return result;
};

/** Customer / shop profile -> the user account holding language, timezone and preferences. */
export const resolveRecipient = async (
  ref: RecipientRef,
): Promise<ResolvedRecipient | null> => {
  const profile: any =
    ref.role === 'client'
      ? await Client.findById(ref.profileId).select('user firstName').lean()
      : await Customer.findById(ref.profileId).select('user firstName').lean();
  if (!profile?.user) return null;
  const user: any = await User.findById(profile.user)
    .select('email language timezoneOffset notificationPreferences isDeleted')
    .lean();
  if (!user || user.isDeleted) return null;
  return {
    ...ref,
    email: user.email || undefined,
    firstName: profile.firstName || undefined,
    language: user.language === 'en' ? 'en' : 'de',
    timezoneOffset:
      typeof user.timezoneOffset === 'number' ? user.timezoneOffset : undefined,
    prefs: mergePreferences(user.notificationPreferences),
  };
};

/* ------------------------------ quiet hours ------------------------------ */
const QUIET_START_HOUR = 21;
const QUIET_END_HOUR = 8;

const offsetMinutes = (offset: number | undefined, at: Date) =>
  typeof offset === 'number'
    ? offset
    : dayjs(at).tz(SALON_TIMEZONE).utcOffset();

/** True between 21:00 and 08:00 in the recipient's local time. */
export const isQuietHour = (offset: number | undefined, at = new Date()) => {
  const local = new Date(at.getTime() + offsetMinutes(offset, at) * 60000);
  const hour = local.getUTCHours();
  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR;
};

/** Next 08:00 in the recipient's local time (UTC instant). */
export const nextQuietEnd = (offset: number | undefined, at = new Date()) => {
  const off = offsetMinutes(offset, at);
  const local = new Date(at.getTime() + off * 60000);
  const dayShift = local.getUTCHours() >= QUIET_START_HOUR ? 1 : 0;
  return new Date(
    Date.UTC(
      local.getUTCFullYear(),
      local.getUTCMonth(),
      local.getUTCDate() + dayShift,
      QUIET_END_HOUR,
      0,
    ) -
      off * 60000,
  );
};

/* --------------------------------- push --------------------------------- */
export type PushPayload = {
  title: string;
  body: string;
  data: Record<string, unknown>;
  collapseId?: string;
};

const cleanData = (data: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(data).filter(([, v]) => v !== undefined && v !== null),
  );

/** Push to every active device of a profile (device tokens are keyed by profile id). */
export const sendPushToProfile = async (
  profileId: string,
  payload: PushPayload,
) => {
  const devices = await Device.find({ userId: profileId, isActive: true })
    .select('playerId')
    .lean();
  const playerIds = devices.map((d) => d.playerId).filter(Boolean);
  if (playerIds.length === 0) return;
  await sendPushNotification({
    playerIds,
    heading: payload.title,
    message: payload.body,
    data: cleanData(payload.data),
    collapseId: payload.collapseId,
  });
};

/**
 * Push honoring quiet hours: inside them the push is parked in the outbox and
 * sent at 08:00 (recipient local time) unless `bypassQuietHours`.
 */
export const deliverPush = async (
  recipient: ResolvedRecipient,
  payload: PushPayload,
  opts: { dedupeKey: string; bypassQuietHours?: boolean; bookingId?: string },
) => {
  if (!opts.bypassQuietHours && isQuietHour(recipient.timezoneOffset)) {
    const sendAt = nextQuietEnd(recipient.timezoneOffset);
    await ScheduledNotification.updateOne(
      { key: `push_deferred_${opts.dedupeKey}_${sendAt.getTime()}` },
      {
        $setOnInsert: {
          type: 'DEFERRED_PUSH',
          recipientUserId: recipient.profileId,
          bookingId: opts.bookingId,
          sendAt,
          payload,
          status: 'pending',
        },
      },
      { upsert: true },
    ).catch((error) => {
      if (error?.code !== 11000) throw error;
    });
    return;
  }
  await sendPushToProfile(recipient.profileId, payload);
};

/* --------------------------------- notify -------------------------------- */
export type EmailContent = {
  subject: string;
  html: string;
  attachments?: any[];
};

export type NotifyInput = {
  type: NotificationEvent;
  category: NotificationCategory;
  recipient: RecipientRef;
  /** unique per logical notification; a retry with the same key sends nothing twice */
  dedupeKey: string;
  vars?: NotifVars;
  /** text variables per recipient language (when they depend on the language) */
  varsByLang?: Record<NotifLang, NotifVars>;
  bookingId?: string;
  conversationId?: string;
  image?: string;
  /** stored in-app `type` when it must differ from the event type (legacy accept/decline flow) */
  storedType?: string;
  rescheduleDateTime?: Date;
  entity?: (typeof NOTIFICATION_ENTITY)[keyof typeof NOTIFICATION_ENTITY];
  meta?: Record<string, unknown>;
  inApp?: boolean; // default true
  push?: boolean; // default true (still subject to the preference)
  pushPolicy?: 'preference' | 'always'; // default preference
  email?: (ctx: {
    lang: NotifLang;
    firstName?: string;
    /** recipient is a salon owner: formal German ("Sie") */
    formal: boolean;
  }) => EmailContent;
  emailPolicy?: 'preference' | 'always'; // default preference
  bypassQuietHours?: boolean;
};

const isDuplicateKey = (error: any) =>
  error?.code === 11000 || error?.cause?.code === 11000;

export const notify = async (input: NotifyInput) => {
  const recipient = await resolveRecipient(input.recipient);
  if (!recipient) return null;
  const lang = recipient.language;
  const { title, body } = renderNotification(
    input.type,
    lang,
    input.varsByLang?.[lang] ?? input.vars ?? {},
  );

  let notificationId: string | undefined;
  if (input.inApp !== false) {
    try {
      const result: any = await Notification.findOneAndUpdate(
        { dedupeKey: input.dedupeKey },
        {
          $setOnInsert: {
            receiver: input.recipient.profileId,
            type: input.storedType || input.type,
            title,
            message: body,
            image: input.image,
            bookingId: input.bookingId,
            rescheduleDateTime: input.rescheduleDateTime,
            dedupeKey: input.dedupeKey,
            data: {
              entity: input.entity || NOTIFICATION_ENTITY.BOOKING,
              action: 'VIEW',
              entityId: input.bookingId,
              meta: {
                ...input.meta,
                eventType: input.type,
                bookingId: input.bookingId,
                conversationId: input.conversationId,
              },
            },
          },
        },
        {
          upsert: true,
          new: true,
          setDefaultsOnInsert: true,
          includeResultMetadata: true,
        },
      );
      if (result.lastErrorObject?.updatedExisting) {
        return { duplicate: true as const };
      }
      notificationId = result.value?._id?.toString();
    } catch (error) {
      if (isDuplicateKey(error)) return { duplicate: true as const };
      throw error;
    }
  }

  const prefs =
    recipient.prefs[categoryFor(recipient.role, input.type, input.category)];

  if (input.push !== false && (input.pushPolicy === 'always' || prefs.push)) {
    try {
      await deliverPush(
        recipient,
        {
          title,
          body,
          data: {
            type: input.type,
            bookingId: input.bookingId,
            conversationId: input.conversationId,
            notificationId,
          },
        },
        {
          dedupeKey: input.dedupeKey,
          bypassQuietHours: input.bypassQuietHours,
          bookingId: input.bookingId,
        },
      );
    } catch (error) {
      console.error(`Push for ${input.type} failed:`, error);
    }
  }

  if (
    input.email &&
    recipient.email &&
    (input.emailPolicy === 'always' || prefs.email)
  ) {
    try {
      const content = input.email({
        lang,
        firstName: recipient.firstName,
        formal: recipient.role === 'client',
      });
      await sendEmail({ email: recipient.email, ...content });
    } catch (error) {
      console.error(`Email for ${input.type} failed:`, error);
    }
  }

  return { duplicate: false as const, notificationId };
};
