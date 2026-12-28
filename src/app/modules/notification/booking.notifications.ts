/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  LEGAL_CANCELLATION,
  LEGAL_CANCELLATION_ONLINE,
  LEGAL_CONTRACT_PARTNER,
  LEGAL_NOTICE_HEADING,
  LEGAL_TERMS_HEADING,
  LEGAL_VAT,
  LEGAL_WITHDRAWAL,
  legalTermsText,
} from '../../constant/legalText';
import { getTermsSnapshot, termsHtmlToText } from '../manage-web/termsSnapshot';
import buildNotificationEmail, {
  EmailSection,
} from '../../mailTemplete/notificationEmail';
import { ENUM_PAYMENT_TYPE } from '../../utilities/enum';
import { buildIcs } from '../../utilities/ics';
import {
  formatSalonDateForLang,
  formatSalonTime,
} from '../../utilities/salonTime';
import Booking from '../booking/booking.model';
import Client from '../client/client.model';
import Customer from '../customer/customer.model';
import Service from '../service/service.model';
import { NotificationEvent } from './notification.enum';
import { NotifLang, NotifVars, renderNotification } from './notification.i18n';
import { notify, NotifyInput } from './notification.dispatcher';
import { scheduleBookingJobs } from './notification.jobs';
import sendEmail from '../../utilities/sendEmail';
import sendSMS, { isSmsConfigured, toE164 } from '../../helper/sendSms';

/** Short booking reference shown to customers, e.g. "CA-1F3A9C2B". */
export const bookingReference = (bookingId: unknown) =>
  `CA-${String(bookingId).slice(-8).toUpperCase()}`;

export const formatEuro = (amount: number, lang: NotifLang) =>
  new Intl.NumberFormat(lang === 'de' ? 'de-DE' : 'en-GB', {
    style: 'currency',
    currency: 'EUR',
  }).format(amount);

const copy = {
  de: {
    shop: 'Salon',
    services: 'Leistungen',
    date: 'Datum',
    time: 'Uhrzeit',
    total: 'Gesamtbetrag',
    customer: 'Kunde',
    duration: 'Dauer',
    minutes: 'Minuten',
    newBookingIntro: 'Es wurde eine neue Buchung für Ihren Salon vorgenommen:',
    payment: 'Zahlungsart',
    online: 'Online-Zahlung',
    onShop: 'Zahlung vor Ort im Salon',
    policyHeading: 'Stornierung und Änderung',
    policy:
      'Bis 24 Stunden vor Beginn können Sie kostenfrei stornieren oder verschieben; der Betrag wird automatisch vollständig erstattet. Bei späterer Stornierung oder Nichterscheinen werden 50 % des Betrags erstattet.',
    policyPayOnShop:
      'Bis 24 Stunden vor Beginn können Sie kostenfrei stornieren oder verschieben. Bei späterer Stornierung oder Nichterscheinen schulden Sie dem Salon gemäß AGB den vollen Betrag.',
    broker:
      'Ihr Vertragspartner ist der Salon. Carenes vermittelt diese Buchung und wird nicht selbst Vertragspartner.',
    reference: 'Buchungsnummer',
    partner: 'Vertragspartner (Salon)',
    owner: 'Inhaber',
    contact: 'Kontakt',
    termsFullHeading: 'Allgemeine Geschäftsbedingungen (vollständiger Text)',
    confirmedIntro: 'Ihr Termin ist bestätigt. Hier sind Ihre Buchungsdetails:',
    calendar: 'Termin bei',
    receipt: 'Zahlungsbeleg',
  },
  en: {
    shop: 'Salon',
    services: 'Services',
    date: 'Date',
    time: 'Time',
    total: 'Total',
    customer: 'Customer',
    duration: 'Duration',
    minutes: 'minutes',
    newBookingIntro: 'A new booking has been made at your salon:',
    payment: 'Payment method',
    online: 'Online payment',
    onShop: 'Pay at the salon',
    policyHeading: 'Cancellation and changes',
    policy:
      'You can cancel or reschedule free of charge up to 24 hours before the start; the amount is refunded in full automatically. If you cancel later or do not show up, 50 % of the amount is refunded.',
    policyPayOnShop:
      'You can cancel or reschedule free of charge up to 24 hours before the start. If you cancel later or do not show up, you owe the salon the full amount under the terms and conditions.',
    broker:
      'Your contract partner is the salon. Carenes only brokers this booking and does not become a party to the contract.',
    reference: 'Booking reference',
    partner: 'Contract partner (salon)',
    owner: 'Owner',
    contact: 'Contact',
    termsFullHeading: 'Terms and conditions (full text)',
    confirmedIntro: 'Your appointment is confirmed. Here are your booking details:',
    calendar: 'Appointment at',
    receipt: 'Payment receipt',
  },
};

export type BookingContext = {
  booking: any;
  bookingId: string;
  shop: any;
  customer: any;
  serviceNames: string[];
};

export const loadBookingContext = async (
  bookingOrId: any,
): Promise<BookingContext | null> => {
  const booking =
    bookingOrId && bookingOrId.startTime
      ? bookingOrId
      : await Booking.findById(bookingOrId);
  if (!booking) return null;
  const [shop, customer, services] = await Promise.all([
    Client.findById(booking.shopId)
      .select('shopName address shopImages user firstName lastName email phoneNumber')
      .lean(),
    booking.customerId
      ? Customer.findById(booking.customerId)
          .select('firstName lastName profile_image user')
          .lean()
      : null,
    Service.find({
      _id: { $in: (booking.services || []).map((s: any) => s.serviceId) },
    })
      .select('serviceName')
      .lean(),
  ]);
  return {
    booking,
    bookingId: booking._id.toString(),
    shop,
    customer,
    serviceNames: services.map((s: any) => s.serviceName).filter(Boolean),
  };
};

const customerName = (ctx: BookingContext) =>
  [ctx.customer?.firstName, ctx.customer?.lastName].filter(Boolean).join(' ') ||
  ctx.booking.walkInCustomerName ||
  '';

const customerRef = (ctx: BookingContext) => ({
  profileId: ctx.booking.customerId.toString(),
  role: 'customer' as const,
});
const shopRef = (ctx: BookingContext) => ({
  profileId: ctx.booking.shopId.toString(),
  role: 'client' as const,
});

const shopImage = (ctx: BookingContext) => ctx.shop?.shopImages?.[0] || '';
const customerImage = (ctx: BookingContext) =>
  ctx.customer?.profile_image || '';

/** Variables every booking text can use (all times in salon time). */
export const bookingVars = (
  ctx: BookingContext,
  lang: NotifLang,
  start: Date = ctx.booking.startTime,
): NotifVars => ({
  service: ctx.serviceNames.join(', '),
  customer: customerName(ctx),
  shop: ctx.shop?.shopName || '',
  address: ctx.shop?.address || '',
  date: formatSalonDateForLang(start, lang),
  time: formatSalonTime(start),
  payOnShop: ctx.booking?.paymentType === ENUM_PAYMENT_TYPE.PAY_ON_SHOP,
});

/* The recipient's language is only known inside notify(), so the booking
 * dependent parts (vars, email) are built lazily per language. */
type LangBuilder<T> = (lang: NotifLang) => T;
const byLang = <T>(build: LangBuilder<T>) => ({
  de: build('de'),
  en: build('en'),
});

type SimpleEmailOpts = {
  type: NotificationEvent;
  ctx: BookingContext;
  vars: { de: NotifVars; en: NotifVars };
  attachments?: (lang: NotifLang) => any[];
  sections?: (lang: NotifLang) => EmailSection[];
  intro?: (lang: NotifLang) => string;
};

const buildEmail =
  (o: SimpleEmailOpts): NonNullable<NotifyInput['email']> =>
  ({ lang, firstName, formal }) => {
    const { title, body } = renderNotification(o.type, lang, o.vars[lang]);
    const v = o.vars[lang];
    const c = copy[lang];
    return {
      subject: title,
      html: buildNotificationEmail({
        lang,
        title,
        firstName,
        formal,
        paragraphs: [o.intro ? o.intro(lang) : body],
        details: [
          [c.shop, [v.shop, v.address].filter(Boolean).join(', ')],
          [c.date, v.date || ''],
          [c.time, v.time || ''],
        ],
        sections: o.sections?.(lang),
      }),
      attachments: o.attachments?.(lang),
    };
  };

/** Salon gets notified of a new booking; the customer gets the confirmation; reminders are scheduled. */
export const onBookingConfirmed = async (bookingOrId: any) => {
  const ctx = await loadBookingContext(bookingOrId);
  if (!ctx) return;
  const { booking, bookingId } = ctx;
  // bookings the shop creates itself (walk-ins) have no customer and need no notice
  if (!booking.customerId) return;

  const vars = byLang((lang) => bookingVars(ctx, lang));

  // salon: BOOKING_CREATED
  await notify({
    type: 'BOOKING_CREATED',
    category: 'bookings',
    recipient: shopRef(ctx),
    dedupeKey: `booking_${bookingId}_created`,
    bookingId,
    image: customerImage(ctx),
    vars: vars.de, // replaced below per language
    meta: {
      customerId: booking.customerId.toString(),
      shopId: booking.shopId.toString(),
      startTime: booking.startTime,
      paymentType: booking.paymentType,
      totalPrice: booking.totalPrice,
    },
    email: ({ lang, firstName, formal }) => {
      const c = copy[lang];
      const v = vars[lang];
      const { title } = renderNotification('BOOKING_CREATED', lang, v);
      return {
        subject: title,
        html: buildNotificationEmail({
          lang,
          title,
          firstName,
          formal,
          paragraphs: [c.newBookingIntro],
          details: [
            [c.customer, v.customer || ''],
            [c.services, v.service || ''],
            [c.date, v.date || ''],
            [c.time, `${v.time || ''}${lang === 'de' ? ' Uhr' : ''}`],
            [c.duration, `${booking.totalDuration} ${c.minutes}`],
            [c.total, formatEuro(booking.totalPrice, lang)],
            [
              c.payment,
              booking.paymentType === ENUM_PAYMENT_TYPE.ONLINE
                ? c.online
                : c.onShop,
            ],
          ],
        }),
      };
    },
    varsByLang: vars,
  } as NotifyInput);

  const termsSnapshot = await getTermsSnapshot(booking.termsVersion);
  const terms = termsSnapshot
    ? {
        text: termsHtmlToText(termsSnapshot.html),
        versionDate: formatSalonDateForLang(new Date(termsSnapshot.version), 'de'),
      }
    : null;

  // customer: BOOKING_CONFIRMED (email can never be switched off)
  await notify({
    type: 'BOOKING_CONFIRMED',
    category: 'bookings',
    recipient: customerRef(ctx),
    dedupeKey: `booking_${bookingId}_confirmed`,
    bookingId,
    image: shopImage(ctx),
    vars: vars.de,
    varsByLang: vars,
    emailPolicy: 'always',
    email: ({ lang, firstName }) => {
      const c = copy[lang];
      const v = vars[lang];
      const title = renderNotification('BOOKING_CONFIRMED', lang, v).title;
      const isPayOnShop =
        ctx.booking.paymentType === ENUM_PAYMENT_TYPE.PAY_ON_SHOP;
      // L-02 / Q2: policy of this booking, then the legal section with the
      // T&C version the customer accepted (inline, a link is not enough)
      const sections: EmailSection[] = [
        {
          heading: c.policyHeading,
          text: isPayOnShop ? c.policyPayOnShop : c.policy,
        },
        { title: true, text: LEGAL_NOTICE_HEADING },
        LEGAL_CONTRACT_PARTNER,
        LEGAL_WITHDRAWAL,
        isPayOnShop ? LEGAL_CANCELLATION : LEGAL_CANCELLATION_ONLINE,
        LEGAL_VAT,
      ];
      if (terms) {
        sections.push(
          { heading: LEGAL_TERMS_HEADING, text: legalTermsText(terms.versionDate) },
          { heading: c.termsFullHeading, text: terms.text },
        );
      }
      const owner = [ctx.shop?.firstName, ctx.shop?.lastName]
        .filter(Boolean)
        .join(' ');
      const contact = [ctx.shop?.phoneNumber, ctx.shop?.email]
        .filter(Boolean)
        .join(' · ');
      return {
        subject: title,
        html: buildNotificationEmail({
          lang,
          title,
          firstName,
          paragraphs: [c.confirmedIntro, c.broker],
          details: [
            [c.reference, bookingReference(bookingId)],
            [c.partner, [v.shop, v.address].filter(Boolean).join(', ')],
            ...(owner ? [[c.owner, owner] as [string, string]] : []),
            ...(contact ? [[c.contact, contact] as [string, string]] : []),
            [c.services, v.service || ''],
            [c.duration, `${booking.totalDuration} ${c.minutes}`],
            [c.date, v.date || ''],
            [c.time, `${v.time || ''}${lang === 'de' ? ' Uhr' : ''}`],
            [c.total, formatEuro(booking.totalPrice, lang)],
            [c.payment, isPayOnShop ? c.onShop : c.online],
          ],
          sections,
        }),
      };
    },
  } as NotifyInput);

  await scheduleBookingJobs(booking);
};

type RequestEventOpts = {
  type:
    | 'RESCHEDULE_REQUESTED'
    | 'RESCHEDULE_ACCEPTED'
    | 'RESCHEDULE_DECLINED'
    | 'CANCEL_REQUESTED'
    | 'CANCEL_ACCEPTED'
    | 'CANCEL_DECLINED'
    | 'REQUEST_EXPIRED'
    | 'REQUEST_WITHDRAWN';
  bookingId: any;
  /** who did it (the notification goes to the other side) */
  actorRole: 'customer' | 'client';
  /** set for REQUEST_EXPIRED: notify both sides instead of the counterparty */
  both?: boolean;
  requestedStartTime?: Date; // reschedule requests: the proposed time
  reason?: string;
  /** distinguishes repeated events on one booking, e.g. the request createdAt */
  occurrence: string | number;
  /** keep the legacy in-app type so the old accept/decline UI keeps working */
  storedType?: string;
  rescheduleDateTime?: Date;
  meta?: Record<string, unknown>;
  salonInitiatedCancel?: boolean;
};

export const notifyRequestEvent = async (o: RequestEventOpts) => {
  const ctx = await loadBookingContext(o.bookingId);
  if (!ctx || !ctx.booking.customerId) return null;
  const { bookingId } = ctx;

  const actorName = (lang: NotifLang) =>
    o.actorRole === 'client'
      ? ctx.shop?.shopName || (lang === 'de' ? 'Der Salon' : 'The salon')
      : customerName(ctx) || (lang === 'de' ? 'Der Kunde' : 'The customer');

  const vars = byLang((lang) => ({
    ...bookingVars(ctx, lang),
    actor: actorName(lang),
    reason: o.reason,
    ...(o.requestedStartTime
      ? {
          newDate: formatSalonDateForLang(o.requestedStartTime, lang),
          newTime: formatSalonTime(o.requestedStartTime),
        }
      : {}),
  }));

  const recipients: Array<'customer' | 'client'> = o.both
    ? ['customer', 'client']
    : [o.actorRole === 'client' ? 'customer' : 'client'];

  const withEmail =
    o.type !== 'REQUEST_EXPIRED' && o.type !== 'REQUEST_WITHDRAWN';

  let lastResult = null;
  for (const role of recipients) {
    const toCustomer = role === 'customer';
    const forceCustomerEmail =
      toCustomer &&
      (o.salonInitiatedCancel ||
        (o.type === 'CANCEL_ACCEPTED' && o.actorRole === 'client'));
    // L-05: a cancellation by the salon cannot be switched off; other
    // request answers follow the customer's "requests" setting
    const mandatory = toCustomer && !!o.salonInitiatedCancel;
    lastResult = await notify({
      type: o.type,
      category: toCustomer && !mandatory ? 'requests' : 'bookings',
      pushPolicy: mandatory ? 'always' : undefined,
      recipient: toCustomer ? customerRef(ctx) : shopRef(ctx),
      dedupeKey: `booking_${bookingId}_${o.type.toLowerCase()}_${o.occurrence}_${role}`,
      bookingId,
      image: toCustomer ? shopImage(ctx) : customerImage(ctx),
      vars: vars.de,
      varsByLang: vars,
      storedType: o.storedType,
      rescheduleDateTime: o.rescheduleDateTime,
      meta: o.meta,
      bypassQuietHours: toCustomer && o.salonInitiatedCancel,
      emailPolicy: forceCustomerEmail ? 'always' : 'preference',
      email: withEmail
        ? buildEmail({
            type: o.type,
            ctx,
            vars,
            attachments:
              o.type === 'RESCHEDULE_ACCEPTED' && toCustomer
                ? (lang) => [
                    {
                      filename: 'appointment.ics',
                      content: Buffer.from(
                        buildIcs({
                          uid: `booking-${bookingId}@carenes.de`,
                          start: ctx.booking.startTime,
                          end: ctx.booking.endTime,
                          summary: `${copy[lang].calendar} ${ctx.shop?.shopName || ''}`.trim(),
                          location: ctx.shop?.address || undefined,
                          description: ctx.serviceNames.join(', '),
                        }),
                      ),
                      contentType: 'text/calendar; charset=UTF-8; method=PUBLISH',
                    },
                  ]
                : undefined,
          })
        : undefined,
    } as NotifyInput);
  }
  return lastResult;
};

/** Customer payment events (receipt email follows the bookings email preference). */
export const notifyPayment = async (opts: {
  type: 'PAYMENT_SUCCEEDED' | 'PAYMENT_FAILED';
  bookingId: any;
  amount?: number; // EUR
  eventKey: string;
}) => {
  const ctx = await loadBookingContext(opts.bookingId);
  if (!ctx || !ctx.booking.customerId) return;
  const vars = byLang((lang) => ({
    ...bookingVars(ctx, lang),
    amount:
      opts.amount !== undefined ? formatEuro(opts.amount, lang) : undefined,
  }));
  await notify({
    type: opts.type,
    category: 'bookings',
    recipient: customerRef(ctx),
    dedupeKey: `booking_${ctx.bookingId}_${opts.type.toLowerCase()}_${opts.eventKey}`,
    bookingId: ctx.bookingId,
    image: shopImage(ctx),
    entity: 'PAYMENT',
    varsByLang: vars,
    email: ({ lang, firstName }) => {
      const { title, body } = renderNotification(opts.type, lang, vars[lang]);
      const v = vars[lang];
      const c = copy[lang];
      return {
        subject: opts.type === 'PAYMENT_SUCCEEDED' ? `${c.receipt}: ${title}` : title,
        html: buildNotificationEmail({
          lang,
          title,
          firstName,
          paragraphs: [body],
          details: [
            [c.shop, [v.shop, v.address].filter(Boolean).join(', ')],
            [c.date, v.date || ''],
            [c.time, v.time || ''],
            ...(v.amount ? ([[c.total, v.amount]] as Array<[string, string]>) : []),
          ],
        }),
      };
    },
  } as NotifyInput);
};

/** Customer: money was refunded to the original payment (salon refund, cancellation, no-show). */
export const notifyRefundIssued = async (opts: {
  bookingId: any;
  amount: number; // EUR
  refundId: string;
}) => {
  const ctx = await loadBookingContext(opts.bookingId);
  if (!ctx || !ctx.booking.customerId) return;
  const vars = byLang((lang) => ({
    ...bookingVars(ctx, lang),
    amount: formatEuro(opts.amount, lang),
  }));
  await notify({
    type: 'REFUND_ISSUED',
    category: 'bookings',
    recipient: customerRef(ctx),
    dedupeKey: `booking_${ctx.bookingId}_refund_${opts.refundId}`,
    bookingId: ctx.bookingId,
    image: shopImage(ctx),
    entity: 'PAYMENT',
    varsByLang: vars,
    pushPolicy: 'always',
    emailPolicy: 'always',
    email: ({ lang, firstName }) => {
      const { title, body } = renderNotification('REFUND_ISSUED', lang, vars[lang]);
      const v = vars[lang];
      const c = copy[lang];
      return {
        subject: title,
        html: buildNotificationEmail({
          lang,
          title,
          firstName,
          paragraphs: [body],
          details: [
            [c.reference, bookingReference(ctx.bookingId)],
            [c.shop, [v.shop, v.address].filter(Boolean).join(', ')],
            [c.date, v.date || ''],
            [c.total, v.amount || ''],
          ],
        }),
      };
    },
  } as NotifyInput);
};

/** Customer: the salon marked a pay-at-salon booking as cancelled. */
export const notifyBookingMarkedCanceled = async (opts: {
  bookingId: any;
  reason?: string;
}) => {
  const ctx = await loadBookingContext(opts.bookingId);
  if (!ctx || !ctx.booking.customerId) return;
  const vars = byLang((lang) => ({
    ...bookingVars(ctx, lang),
    reason: opts.reason,
  }));
  await notify({
    type: 'BOOKING_MARKED_CANCELED',
    category: 'bookings',
    recipient: customerRef(ctx),
    dedupeKey: `booking_${ctx.bookingId}_marked_canceled`,
    bookingId: ctx.bookingId,
    image: shopImage(ctx),
    entity: 'BOOKING',
    varsByLang: vars,
    pushPolicy: 'always',
    emailPolicy: 'always',
    email: ({ lang, firstName }) => {
      const { title, body } = renderNotification('BOOKING_MARKED_CANCELED', lang, vars[lang]);
      return {
        subject: title,
        html: buildNotificationEmail({ lang, title, firstName, paragraphs: [body] }),
      };
    },
  } as NotifyInput);
};

/**
 * Q7b: a walk-in booking (no customer account) was cancelled by the salon.
 * The notice goes to the contact captured at the counter, in German (no
 * language is known for walk-ins). Returns which channels went out.
 */
export const notifyWalkInCanceled = async (opts: {
  bookingId: any;
  reason?: string;
}) => {
  const sent = { email: false, sms: false };
  const ctx = await loadBookingContext(opts.bookingId);
  if (!ctx) return sent;
  const booking = ctx.booking as {
    walkInCustomerName?: string;
    walkInCustomerEmail?: string;
    walkInCustomerPhone?: string;
  };
  const lang: NotifLang = 'de';
  const vars = { ...bookingVars(ctx, lang), reason: opts.reason };
  const { title, body } = renderNotification('BOOKING_MARKED_CANCELED', lang, vars);

  if (booking.walkInCustomerEmail) {
    try {
      await sendEmail({
        email: booking.walkInCustomerEmail,
        subject: title,
        html: buildNotificationEmail({
          lang,
          title,
          firstName: booking.walkInCustomerName?.split(' ')[0],
          paragraphs: [body],
        }),
      });
      sent.email = true;
    } catch (error) {
      console.error('Walk-in cancellation e-mail failed:', error);
    }
  }
  const phone = toE164(booking.walkInCustomerPhone);
  if (phone && isSmsConfigured()) {
    try {
      await sendSMS(phone, `${title}: ${body}`);
      sent.sms = true;
    } catch (error) {
      console.error('Walk-in cancellation SMS failed:', error);
    }
  }
  return sent;
};

/** Salon: a Stripe payout to its bank account was created. */
export const notifyPayoutInitiated = async (opts: {
  shopId: string;
  payoutId: string;
  amount: number; // EUR
}) =>
  notify({
    type: 'PAYOUT_INITIATED',
    category: 'bookings',
    recipient: { profileId: opts.shopId, role: 'client' },
    dedupeKey: `payout_${opts.payoutId}`,
    entity: 'PAYMENT',
    varsByLang: byLang((lang) => ({ amount: formatEuro(opts.amount, lang) })),
    meta: { payoutId: opts.payoutId },
    email: ({ lang, firstName, formal }) => {
      const { title, body } = renderNotification('PAYOUT_INITIATED', lang, {
        amount: formatEuro(opts.amount, lang),
      });
      return {
        subject: title,
        html: buildNotificationEmail({
          lang,
          title,
          firstName,
          formal,
          paragraphs: [body],
        }),
      };
    },
  } as NotifyInput);

/**
 * Account / payment notices for a salon (activation, fees, payout and payment
 * problems): stored and pushed in the salon owner's language. `email` adds a
 * message on the shared layout (always sent, these are account notices).
 */
export const notifyShopEvent = async (opts: {
  type: NotificationEvent;
  shopId: string;
  dedupeKey: string;
  shopName?: string;
  amount?: number; // EUR
  email?: boolean;
  entity?: NotifyInput['entity'];
  bookingId?: string;
  meta?: Record<string, unknown>;
}) => {
  const vars = byLang((lang) => ({
    shop: opts.shopName,
    amount: opts.amount !== undefined ? formatEuro(opts.amount, lang) : undefined,
  }));
  return notify({
    type: opts.type,
    category: 'bookings',
    recipient: { profileId: opts.shopId, role: 'client' },
    dedupeKey: opts.dedupeKey,
    entity: opts.entity || 'SHOP',
    bookingId: opts.bookingId,
    meta: opts.meta,
    varsByLang: vars,
    pushPolicy: 'always',
    bypassQuietHours: true,
    ...(opts.email
      ? {
          emailPolicy: 'always' as const,
          email: ({
            lang,
            firstName,
            formal,
          }: {
            lang: NotifLang;
            firstName?: string;
            formal: boolean;
          }) => {
            const { title, body } = renderNotification(opts.type, lang, vars[lang]);
            return {
              subject: title,
              html: buildNotificationEmail({
                lang,
                title,
                firstName,
                formal,
                paragraphs: [body],
              }),
            };
          },
        }
      : {}),
  } as NotifyInput);
};
