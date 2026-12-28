import { NotificationEvent } from './notification.enum';

export type NotifLang = 'de' | 'en';

export type NotifVars = {
  /** booking is paid at the salon: customers may cancel it any time (B-20) */
  payOnShop?: boolean;
  service?: string;
  customer?: string;
  shop?: string;
  actor?: string;
  address?: string;
  date?: string;
  time?: string;
  newDate?: string;
  newTime?: string;
  count?: number;
  amount?: string;
  reason?: string;
  body?: string;
  sender?: string;
  followUp?: boolean;
  stars?: string;
};

type Text = { title: string; body: string };
type Template = (v: NotifVars) => Text;
type Dict = Record<Exclude<NotificationEvent, 'NEW_MESSAGE'>, Template>;

const withReason = (lang: NotifLang, reason?: string) =>
  reason ? (lang === 'de' ? ` Grund: ${reason}` : ` Reason: ${reason}`) : '';

const de: Dict = {
  BOOKING_CREATED: (v) => ({
    title: 'Neue Buchung',
    body: `Neue Buchung: ${v.service}, ${v.date}, ${v.time} Uhr – ${v.customer}`,
  }),
  BOOKING_CONFIRMED: (v) => ({
    title: 'Buchung bestätigt',
    body: `Ihr Termin bei ${v.shop} am ${v.date} um ${v.time} Uhr ist bestätigt.`,
  }),
  REMINDER_24H: (v) => ({
    title: 'Erinnerung an Ihren Termin',
    body: `Morgen um ${v.time} Uhr haben Sie einen Termin bei ${v.shop} (${v.service}). Eine kostenfreie Stornierung oder Verschiebung ist ab jetzt nicht mehr möglich.${v.payOnShop ? ' Falls Sie nicht kommen können, sagen Sie den Termin bitte trotzdem in der App ab.' : ' Bei einer Stornierung ab jetzt werden 50 % des Betrags erstattet.'}`,
  }),
  REMINDER_2H: (v) => ({
    title: 'Ihr Termin beginnt bald',
    body: `In 2 Stunden um ${v.time} Uhr: ${v.shop}${v.address ? `, ${v.address}` : ''}. ${v.payOnShop ? 'Falls Sie nicht kommen können, sagen Sie den Termin bitte in der App ab.' : ''}`.trim(),
  }),
  DAILY_AGENDA: (v) => ({
    title: 'Ihre Termine heute',
    body:
      v.count === 1
        ? `Heute: 1 Termin um ${v.time} Uhr`
        : `Heute: ${v.count} Termine, der erste um ${v.time} Uhr`,
  }),
  RESCHEDULE_REQUESTED: (v) => ({
    title: 'Anfrage zur Terminverschiebung',
    body: `${v.actor} möchte den Termin vom ${v.date}, ${v.time} Uhr auf den ${v.newDate}, ${v.newTime} Uhr verschieben.`,
  }),
  RESCHEDULE_ACCEPTED: (v) => ({
    title: 'Verschiebung akzeptiert',
    body: `${v.actor} hat die Verschiebung akzeptiert. Neuer Termin: ${v.date}, ${v.time} Uhr.`,
  }),
  RESCHEDULE_DECLINED: (v) => ({
    title: 'Verschiebung abgelehnt',
    body: `${v.actor} hat die Verschiebung abgelehnt. Der ursprüngliche Termin am ${v.date} um ${v.time} Uhr bleibt bestehen.${withReason('de', v.reason)}`,
  }),
  CANCEL_REQUESTED: (v) => ({
    title: 'Stornierungsanfrage',
    body: `${v.actor} möchte den Termin am ${v.date} um ${v.time} Uhr stornieren.`,
  }),
  CANCEL_ACCEPTED: (v) => ({
    title: 'Stornierung bestätigt',
    body: `Der Termin am ${v.date} um ${v.time} Uhr wurde storniert.`,
  }),
  CANCEL_DECLINED: (v) => ({
    title: 'Stornierung abgelehnt',
    body: `${v.actor} hat die Stornierung abgelehnt. Der Termin am ${v.date} um ${v.time} Uhr bleibt bestehen.${withReason('de', v.reason)}`,
  }),
  REQUEST_EXPIRED: (v) => ({
    title: 'Anfrage abgelaufen',
    body: `Die Anfrage ist abgelaufen. Der ursprüngliche Termin am ${v.date} um ${v.time} Uhr bleibt bestehen.`,
  }),
  REQUEST_WITHDRAWN: (v) => ({
    title: 'Anfrage zurückgezogen',
    body: `${v.actor} hat die Anfrage zurückgezogen. Der Termin am ${v.date} um ${v.time} Uhr bleibt bestehen.`,
  }),
  REVIEW_REQUEST: (v) => ({
    title: v.followUp ? 'Ihre Meinung zählt' : 'Wie war Ihr Termin?',
    body: v.followUp
      ? `Erzählen Sie anderen, wie Ihr Termin bei ${v.shop} war – eine kurze Bewertung reicht.`
      : `Bewerten Sie Ihren Besuch bei ${v.shop}. Das dauert nur eine Minute.`,
  }),
  PAYMENT_SUCCEEDED: (v) => ({
    title: 'Zahlung erfolgreich',
    body: `Ihre Zahlung von ${v.amount} für den Termin bei ${v.shop} am ${v.date} war erfolgreich.`,
  }),
  PAYMENT_FAILED: (v) => ({
    title: 'Zahlung fehlgeschlagen',
    body: `Ihre Zahlung${v.amount ? ` von ${v.amount}` : ''} für den Termin bei ${v.shop} konnte nicht abgeschlossen werden. Bitte versuchen Sie es erneut.`,
  }),
  PAYOUT_FAILED: () => ({
    title: 'Auszahlung fehlgeschlagen',
    body: 'Eine geplante Auszahlung auf Ihr Bankkonto ist fehlgeschlagen. Bitte prüfen Sie Ihre Bankdaten in Ihrem Stripe-Konto oder kontaktieren Sie den Support.',
  }),
  PAYMENT_ATTENTION: () => ({
    title: 'Zahlung erfordert Ihre Aufmerksamkeit',
    body: 'Eine Zahlung oder Überweisung zu einer Ihrer Buchungen konnte nicht automatisch abgeschlossen werden. Bitte kontaktieren Sie den Support.',
  }),
  SHOP_ACTIVATED: (v) => ({
    title: 'Ihr Salon wurde freigegeben',
    body: `Herzlichen Glückwunsch! ${v.shop ? `${v.shop} wurde` : 'Ihr Salon wurde'} freigegeben. Bitte verbinden Sie Ihr Bankkonto, um Zahlungen zu erhalten.`,
  }),
  SHOP_DEACTIVATED: (v) => ({
    title: 'Ihr Salon wurde deaktiviert',
    body: `${v.shop ? `${v.shop} wurde` : 'Ihr Salon wurde'} von einem Administrator deaktiviert. Bitte wenden Sie sich an den Support.`,
  }),
  ADMIN_FEE_ALERT: (v) => ({
    title: 'Offene Gebühren',
    body: `Ihre offenen Gebühren betragen aktuell ${v.amount}. Bitte begleichen Sie den Betrag, um Einschränkungen zu vermeiden.`,
  }),
  NEW_REVIEW: (v) => ({
    title: 'Neue Bewertung',
    body: `Neue Bewertung: ${v.stars} Sterne von ${v.customer}`,
  }),
  PAYOUT_INITIATED: (v) => ({
    title: 'Auszahlung veranlasst',
    body: `Eine Auszahlung von ${v.amount} wurde an Ihr Bankkonto veranlasst.`,
  }),
  REFUND_ISSUED: (v) => ({
    title: 'Erstattung veranlasst',
    body: `${v.shop} hat Ihnen ${v.amount} für den Termin am ${v.date} erstattet. Der Betrag wird auf Ihr ursprüngliches Zahlungsmittel zurückgebucht; die Gutschrift kann einige Werktage dauern.`,
  }),
  BOOKING_MARKED_CANCELED: (v) => ({
    title: 'Termin storniert',
    body: `${v.shop} hat Ihren Termin am ${v.date} um ${v.time} Uhr als storniert markiert.${withReason('de', v.reason)}`,
  }),
};

const en: Dict = {
  BOOKING_CREATED: (v) => ({
    title: 'New booking',
    body: `New booking: ${v.service}, ${v.date}, ${v.time} – ${v.customer}`,
  }),
  BOOKING_CONFIRMED: (v) => ({
    title: 'Booking confirmed',
    body: `Your appointment at ${v.shop} on ${v.date} at ${v.time} is confirmed.`,
  }),
  REMINDER_24H: (v) => ({
    title: 'Appointment reminder',
    body: `Tomorrow at ${v.time} you have an appointment at ${v.shop} (${v.service}). Free cancellation or rescheduling is no longer possible from now on.${v.payOnShop ? ' If you cannot make it, please still cancel the appointment in the app.' : ' If you cancel from now on, 50 % of the amount is refunded.'}`,
  }),
  REMINDER_2H: (v) => ({
    title: 'Your appointment starts soon',
    body: `In 2 hours at ${v.time}: ${v.shop}${v.address ? `, ${v.address}` : ''}. ${v.payOnShop ? 'If you cannot make it, please cancel the appointment in the app.' : ''}`.trim(),
  }),
  DAILY_AGENDA: (v) => ({
    title: 'Your appointments today',
    body:
      v.count === 1
        ? `Today: 1 appointment at ${v.time}`
        : `Today: ${v.count} appointments, first at ${v.time}`,
  }),
  RESCHEDULE_REQUESTED: (v) => ({
    title: 'Reschedule request',
    body: `${v.actor} would like to move the appointment from ${v.date}, ${v.time} to ${v.newDate}, ${v.newTime}.`,
  }),
  RESCHEDULE_ACCEPTED: (v) => ({
    title: 'Reschedule accepted',
    body: `${v.actor} accepted the reschedule. New appointment: ${v.date}, ${v.time}.`,
  }),
  RESCHEDULE_DECLINED: (v) => ({
    title: 'Reschedule declined',
    body: `${v.actor} declined the reschedule. The original appointment on ${v.date} at ${v.time} stands.${withReason('en', v.reason)}`,
  }),
  CANCEL_REQUESTED: (v) => ({
    title: 'Cancellation request',
    body: `${v.actor} would like to cancel the appointment on ${v.date} at ${v.time}.`,
  }),
  CANCEL_ACCEPTED: (v) => ({
    title: 'Cancellation confirmed',
    body: `The appointment on ${v.date} at ${v.time} has been canceled.`,
  }),
  CANCEL_DECLINED: (v) => ({
    title: 'Cancellation declined',
    body: `${v.actor} declined the cancellation. The appointment on ${v.date} at ${v.time} stands.${withReason('en', v.reason)}`,
  }),
  REQUEST_EXPIRED: (v) => ({
    title: 'Request expired',
    body: `The request has expired. The original appointment on ${v.date} at ${v.time} stands.`,
  }),
  REQUEST_WITHDRAWN: (v) => ({
    title: 'Request withdrawn',
    body: `${v.actor} withdrew the request. The appointment on ${v.date} at ${v.time} stands.`,
  }),
  REVIEW_REQUEST: (v) => ({
    title: v.followUp ? 'Your opinion matters' : 'How was your appointment?',
    body: v.followUp
      ? `Tell others how your appointment at ${v.shop} went – a short review is enough.`
      : `Rate your visit at ${v.shop}. It only takes a minute.`,
  }),
  PAYMENT_SUCCEEDED: (v) => ({
    title: 'Payment successful',
    body: `Your payment of ${v.amount} for the appointment at ${v.shop} on ${v.date} was successful.`,
  }),
  PAYMENT_FAILED: (v) => ({
    title: 'Payment failed',
    body: `Your payment${v.amount ? ` of ${v.amount}` : ''} for the appointment at ${v.shop} could not be completed. Please try again.`,
  }),
  PAYOUT_FAILED: () => ({
    title: 'Payout failed',
    body: 'A scheduled payout to your bank account failed. Please check your bank details in your Stripe account or contact support.',
  }),
  PAYMENT_ATTENTION: () => ({
    title: 'Payment needs your attention',
    body: 'A payment or transfer for one of your bookings could not be completed automatically. Please contact support.',
  }),
  SHOP_ACTIVATED: (v) => ({
    title: 'Your salon is approved',
    body: `Congratulations! ${v.shop ? `${v.shop} has` : 'Your salon has'} been approved. Please connect your bank account to receive payments.`,
  }),
  SHOP_DEACTIVATED: (v) => ({
    title: 'Your salon was deactivated',
    body: `${v.shop ? `${v.shop} was` : 'Your salon was'} deactivated by an administrator. Please contact support.`,
  }),
  ADMIN_FEE_ALERT: (v) => ({
    title: 'Outstanding fees',
    body: `Your outstanding fees currently amount to ${v.amount}. Please settle the amount to avoid restrictions.`,
  }),
  NEW_REVIEW: (v) => ({
    title: 'New review',
    body: `New review: ${v.stars} stars from ${v.customer}`,
  }),
  PAYOUT_INITIATED: (v) => ({
    title: 'Payout initiated',
    body: `A payout of ${v.amount} has been initiated to your bank account.`,
  }),
  REFUND_ISSUED: (v) => ({
    title: 'Refund issued',
    body: `${v.shop} has refunded ${v.amount} for your appointment on ${v.date}. The amount goes back to your original payment method; it can take a few business days to appear.`,
  }),
  BOOKING_MARKED_CANCELED: (v) => ({
    title: 'Appointment cancelled',
    body: `${v.shop} has marked your appointment on ${v.date} at ${v.time} as cancelled.${withReason('en', v.reason)}`,
  }),
};

const dictionaries: Record<NotifLang, Dict> = { de, en };

const chatFallback: Record<NotifLang, string> = {
  de: 'Neue Nachricht',
  en: 'New message',
};

export const renderNotification = (
  type: NotificationEvent,
  lang: NotifLang,
  vars: NotifVars,
): Text => {
  if (type === 'NEW_MESSAGE') {
    return {
      title: vars.sender || chatFallback[lang],
      body: vars.body || chatFallback[lang],
    };
  }
  return dictionaries[lang][type](vars);
};

export const chatAttachmentText: Record<
  NotifLang,
  { photo: string; video: string; document: string; generic: string }
> = {
  de: {
    photo: 'Hat ein Foto gesendet',
    video: 'Hat ein Video gesendet',
    document: 'Hat ein Dokument gesendet',
    generic: 'Hat eine Nachricht gesendet',
  },
  en: {
    photo: 'Sent a photo',
    video: 'Sent a video',
    document: 'Sent a document',
    generic: 'Sent a message',
  },
};
