/* eslint-disable no-console */
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * L-06 — GDPR data subject rights (Art. 15, 17, 20 DSGVO).
 *
 * Export: a machine-readable JSON file with the user's account, profile,
 * bookings, reviews, messages and payments, sent to the account e-mail.
 *
 * Deletion: personal data is erased. Records the platform must keep under
 * § 147 AO (payment / booking records with money involved, transaction log)
 * are kept but blocked from further processing (`retentionUntil`), stripped
 * of free text, and no longer linked to a person once the profile is gone.
 * Every step is idempotent and runs without a database transaction, so a
 * deletion interrupted half-way can simply be repeated.
 */
import fs from 'fs';
import path from 'path';
import httpStatus from 'http-status';
import mongoose from 'mongoose';
import AppError from '../../error/appError';
import { assertSocialReauth, revokeSocialTokens } from '../auth/socialAuth.service';
import { TSocialProvider } from '../auth/socialAuth.verify';
import { ENUM_BOOKING_STATUS } from '../../utilities/enum';
import sendEmail from '../../utilities/sendEmail';
import buildNotificationEmail from '../../mailTemplete/notificationEmail';
import BlockHour from '../blockHour/blockHour.model';
import Booking from '../booking/booking.model';
import BookingPayment, {
  BOOKING_PAYMENT_STATUS,
} from '../booking/bookingPayment.model';
import BookingRefund from '../booking/bookingRefund.model';
import BusinessHour from '../bussinessHour/businessHour.model';
import Cart from '../cart/cart.model';
import Client from '../client/client.model';
import Conversation from '../conversation/conversation.model';
import Customer from '../customer/customer.model';
import { Device } from '../device/device.model';
import Discount from '../discount/discount.model';
import Message from '../message/message.model';
import Notification from '../notification/notification.model';
import ScheduledNotification from '../notification/scheduledNotification.model';
import ProductBookmark from '../productBookmark/product.bookmark.model';
import { Rating } from '../rating/rating.model';
import Service from '../service/service.model';
import ShopBookmark from '../shopBookmak/shop.bookmark.model';
import Staff from '../staff/staff.model';
import Transaction from '../transaction/transaction.model';
import { USER_ROLE } from './user.constant';
import { User } from './user.model';

/** § 147 Abs. 3 AO: booking / payment records are kept for 10 years. */
const RETENTION_YEARS = 10;
const EXPORT_COOLDOWN_MS = 10 * 60 * 1000;

type Actor = { id?: string; role?: string };

const profileOf = async (actor: Actor) => {
  if (actor.role === USER_ROLE.customer) {
    return { kind: 'customer' as const, profile: await Customer.findOne({ user: actor.id }).lean() };
  }
  if (actor.role === USER_ROLE.client) {
    return { kind: 'client' as const, profile: await Client.findOne({ user: actor.id }).lean() };
  }
  throw new AppError(httpStatus.FORBIDDEN, 'Not available for this account type');
};

// ------------------------------------------------------------------ export

const pick = (doc: any, keys: string[]) =>
  doc ? Object.fromEntries(keys.filter((k) => doc[k] !== undefined).map((k) => [k, doc[k]])) : null;

/** Art. 15 / 20: everything stored about the user, in one JSON document. */
export const buildAccountExport = async (actor: Actor) => {
  const user = await User.findById(actor.id).lean();
  if (!user) throw new AppError(httpStatus.NOT_FOUND, 'User not found');
  const { kind, profile } = await profileOf(actor);
  const profileId = (profile as any)?._id;

  const account = pick(user, [
    'email', 'role', 'status', 'isVerified', 'language', 'timezoneOffset',
    'notificationPreferences', 'createdAt', 'updatedAt',
  ]);
  if (account) {
    (account as any).hasPassword = Boolean((user as any).password);
    (account as any).linkedSignIns = ((user as any).authProviders || []).map((p: any) => ({
      provider: p.provider,
      email: p.email,
      linkedAt: p.linkedAt,
    }));
  }
  const profileData = profile
    ? Object.fromEntries(
        Object.entries(profile as Record<string, unknown>).filter(
          ([k]) => !['__v', 'user', 'stripAccountId'].includes(k),
        ),
      )
    : null;

  const bookingFilter = kind === 'customer' ? { customerId: profileId } : { shopId: profileId };
  const bookings = profileId
    ? await Booking.find(bookingFilter)
        .sort({ startTime: -1 })
        .populate({ path: kind === 'customer' ? 'shopId' : 'customerId', select: kind === 'customer' ? 'shopName address' : 'firstName lastName' })
        .populate({ path: 'services.serviceId', select: 'serviceName' })
        .lean()
    : [];
  const bookingIds = bookings.map((b: any) => b._id);

  const reviews = profileId
    ? await Rating.find(kind === 'customer' ? { customer: profileId } : { shop: profileId }).lean()
    : [];
  const messages = profileId
    ? await Message.find({ $or: [{ msgByUserId: profileId }, { receiverId: profileId }] })
        .sort({ createdAt: 1 })
        .lean()
    : [];
  const [transactions, refunds] = await Promise.all([
    profileId
      ? Transaction.find({ $or: [{ senderEntityId: profileId }, { receiverEntityId: profileId }] }).lean()
      : [],
    BookingRefund.find({ bookingId: { $in: bookingIds } })
      .select('bookingId amountCents reason status createdAt succeededAt')
      .lean(),
  ]);
  const staff = kind === 'client' && profileId ? await Staff.find({ shop: profileId }).lean() : [];
  const services = kind === 'client' && profileId ? await Service.find({ shop: profileId }).lean() : [];

  return {
    exportedAt: new Date().toISOString(),
    legalBasis: 'Art. 15 and Art. 20 GDPR',
    account,
    profile: profileData,
    bookings: bookings.map((b: any) => ({
      id: b._id,
      status: b.status,
      startTime: b.startTime,
      endTime: b.endTime,
      services: (b.services || []).map((s: any) => ({ name: s.serviceId?.serviceName, price: s.price })),
      totalPrice: b.totalPrice,
      paymentType: b.paymentType,
      note: b.note,
      ...(kind === 'customer'
        ? { salon: b.shopId ? { name: b.shopId.shopName, address: b.shopId.address } : null }
        : {
            customer: b.customerId
              ? [b.customerId.firstName, b.customerId.lastName].filter(Boolean).join(' ')
              : b.walkInCustomerName || null,
          }),
      canceledBy: b.canceledBy,
      canceledAt: b.canceledAt,
      cancelReason: b.cancelReason,
      termsAcceptedAt: b.termsAcceptedAt,
      termsVersion: b.termsVersion,
      createdAt: b.createdAt,
    })),
    reviews: reviews.map((r: any) => ({
      shopRating: r.shopRating,
      staffRating: r.staffRating,
      text: r.shopRatingDescription,
    })),
    messages: messages.map((m: any) => ({
      direction: String(m.msgByUserId) === String(profileId) ? 'sent' : 'received',
      text: m.text,
      images: m.imageUrl,
      videos: m.videoUrl,
      documents: m.pdfUrl,
      seen: m.seen,
      createdAt: m.createdAt,
    })),
    payments: transactions.map((t: any) => ({
      type: t.type,
      amount: t.amount,
      paymentMethod: t.paymentMethod,
      status: t.status,
      createdAt: t.createdAt,
    })),
    refunds: refunds.map((r: any) => ({
      bookingId: r.bookingId,
      amount: r.amountCents / 100,
      reason: r.reason,
      status: r.status,
      createdAt: r.createdAt,
    })),
    ...(kind === 'client'
      ? {
          staff: staff.map((s: any) => pick(s, ['name', 'specialization', 'createdAt'])),
          services: services.map((s: any) => pick(s, ['serviceName', 'price', 'durationMinutes'])),
        }
      : {}),
  };
};

/** Sends the export as a JSON attachment to the account e-mail. */
export const sendAccountExport = async (actor: Actor) => {
  const user = await User.findById(actor.id).select('email language lastDataExportAt');
  if (!user) throw new AppError(httpStatus.NOT_FOUND, 'User not found');
  const last = (user as any).lastDataExportAt as Date | undefined;
  if (last && Date.now() - last.getTime() < EXPORT_COOLDOWN_MS) {
    throw new AppError(
      httpStatus.TOO_MANY_REQUESTS,
      'Your data export was just sent. Please check your inbox or try again in a few minutes.',
      'DATA_EXPORT_TOO_SOON',
    );
  }
  const data = await buildAccountExport(actor);
  const lang = (user as any).language === 'en' ? 'en' : 'de';
  const title = lang === 'de' ? 'Ihre Daten bei Carenes' : 'Your data at Carenes';
  const body =
    lang === 'de'
      ? 'Im Anhang finden Sie alle Daten, die wir zu Ihrem Konto gespeichert haben (Profil, Buchungen, Bewertungen, Nachrichten und Zahlungen), als maschinenlesbare JSON-Datei.'
      : 'Attached you will find all data we store for your account (profile, bookings, reviews, messages and payments) as a machine-readable JSON file.';
  await sendEmail({
    email: user.email,
    subject: title,
    html: buildNotificationEmail({ lang, title, paragraphs: [body] }),
    attachments: [
      {
        filename: `carenes-data-${new Date().toISOString().slice(0, 10)}.json`,
        content: Buffer.from(JSON.stringify(data, null, 2), 'utf8'),
      },
    ],
  });
  await User.updateOne({ _id: user._id }, { $set: { lastDataExportAt: new Date() } });
  return { email: user.email };
};

// ---------------------------------------------------------------- deletion

const retentionUntil = () => {
  const until = new Date();
  until.setFullYear(until.getFullYear() + RETENTION_YEARS);
  return until;
};

/** Profile picture stored in our own uploads folder (best effort). */
const removeUploadedFile = (url?: string | null) => {
  if (!url || /^https?:\/\//i.test(url)) return;
  const relative = url.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!relative.startsWith('uploads/')) return;
  const file = path.join(process.cwd(), relative);
  fs.promises.unlink(file).catch(() => undefined);
};

/**
 * Bookings of the deleted person: free text removed; bookings with money
 * involved are kept for the statutory period and blocked from processing.
 */
const blockOrStripBookings = async (filter: Record<string, unknown>) => {
  const now = new Date();
  const until = retentionUntil();
  const bookings = await Booking.find(filter).select('_id paymentType paymentIntentId status').lean();
  const financialIds: mongoose.Types.ObjectId[] = [];
  const otherIds: mongoose.Types.ObjectId[] = [];
  for (const b of bookings as any[]) {
    const hasMoney =
      Boolean(b.paymentIntentId) ||
      (b.paymentType === 'pay-on-shop' && b.status === ENUM_BOOKING_STATUS.COMPLETED);
    (hasMoney ? financialIds : otherIds).push(b._id);
  }
  if (financialIds.length) {
    await Booking.updateMany(
      { _id: { $in: financialIds } },
      { $set: { personalDataErasedAt: now, retentionUntil: until }, $unset: { note: 1, cancelReason: 1 } },
    );
  }
  if (otherIds.length) {
    await Booking.updateMany(
      { _id: { $in: otherIds } },
      { $set: { personalDataErasedAt: now }, $unset: { note: 1, cancelReason: 1 } },
    );
  }
  return { retained: financialIds.length, stripped: otherIds.length };
};

const deleteChats = async (profileId: mongoose.Types.ObjectId) => {
  await Message.deleteMany({ $or: [{ msgByUserId: profileId }, { receiverId: profileId }] });
  await Conversation.deleteMany({ participants: profileId });
};

const deleteCommonTraces = async (profileId: mongoose.Types.ObjectId) => {
  await Device.deleteMany({ userId: String(profileId) });
  await Notification.deleteMany({ receiver: String(profileId) });
  await ScheduledNotification.deleteMany({ recipientUserId: String(profileId) });
  await deleteChats(profileId);
};

const deleteCustomerData = async (customer: any) => {
  const id = customer._id as mongoose.Types.ObjectId;
  const upcoming = await Booking.exists({
    customerId: id,
    status: { $in: [ENUM_BOOKING_STATUS.BOOKED, ENUM_BOOKING_STATUS.PENDING] },
  });
  if (upcoming) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Please cancel your upcoming appointments before deleting your account.',
      'ACCOUNT_HAS_UPCOMING_BOOKINGS',
    );
  }
  const bookings = await blockOrStripBookings({ customerId: id });
  // reviews: the text and the link to the person go, the anonymous stars stay
  // (they are part of the salon's / staff member's rating totals)
  await Rating.updateMany(
    { customer: id },
    { $unset: { customer: 1, shopRatingDescription: 1 } },
  );
  await ShopBookmark.deleteMany({ costumer: id });
  await ProductBookmark.deleteMany({ costumer: id });
  await Cart.deleteMany({ customer: id });
  await deleteCommonTraces(id);
  removeUploadedFile(customer.profile_image);
  await Customer.deleteOne({ _id: id });
  return bookings;
};

const deleteClientData = async (client: any) => {
  const id = client._id as mongoose.Types.ObjectId;
  const active = await Booking.exists({ shopId: id, status: ENUM_BOOKING_STATUS.BOOKED });
  if (active) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'You have to complete all upcoming bookings or cancel these bookings and then you can delete your account.',
      'ACCOUNT_HAS_UPCOMING_BOOKINGS',
    );
  }
  if ((client.payOnShopChargeDueAmount ?? 0) >= 10) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Please pay your open pay-on-shop fees before deleting your account.',
    );
  }
  const unpaid = await BookingPayment.exists({
    shopId: id,
    status: { $in: [BOOKING_PAYMENT_STATUS.HELD, BOOKING_PAYMENT_STATUS.RELEASED] },
  });
  if (unpaid) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Some booking payments have not been paid out to your bank account yet. Please try again after the payout.',
      'ACCOUNT_HAS_PENDING_PAYOUTS',
    );
  }
  const bookings = await blockOrStripBookings({ shopId: id });
  // reviews about the salon are deleted with it
  await Rating.deleteMany({ shop: id });
  const staff = await Staff.find({ shop: id }).select('_id').lean();
  const staffIds = staff.map((s: any) => s._id);
  await BusinessHour.deleteMany({ entityId: { $in: [id, ...staffIds] } });
  await BlockHour.deleteMany({ entityId: { $in: [id, ...staffIds] } });
  await Staff.deleteMany({ shop: id });
  await Service.deleteMany({ shop: id });
  await Discount.deleteMany({ shop: id });
  await ShopBookmark.deleteMany({ shop: id });
  await deleteCommonTraces(id);
  (client.shopImages || []).forEach((img: string) => removeUploadedFile(img));
  removeUploadedFile(client.profile_image);
  await Client.deleteOne({ _id: id });
  return bookings;
};

/** Art. 17: deletes the account; statutory records are blocked instead. */
export type TDeleteConfirmation = {
  password?: string;
  // accounts without a password confirm with a fresh Google / Apple token
  provider?: TSocialProvider;
  idToken?: string;
  nonce?: string;
};

export const deleteAccountData = async (actor: Actor, confirm: TDeleteConfirmation) => {
  const user = await User.findById(actor.id).select('+password');
  if (!user) throw new AppError(httpStatus.NOT_FOUND, 'User not found');
  if (user.password) {
    const isMatch = await User.isPasswordMatched(confirm.password as string, user.password);
    if (!isMatch) {
      throw new AppError(httpStatus.FORBIDDEN, 'Password does not match', 'AUTH_INVALID_PASSWORD');
    }
  } else {
    await assertSocialReauth(user, confirm);
  }

  let result = { retained: 0, stripped: 0 };
  if (actor.role === USER_ROLE.customer) {
    const customer = await Customer.findOne({ user: user._id }).lean();
    if (customer) result = await deleteCustomerData(customer);
  } else if (actor.role === USER_ROLE.client) {
    const client = await Client.findOne({ user: user._id }).lean();
    if (client) result = await deleteClientData(client);
  } else {
    throw new AppError(httpStatus.FORBIDDEN, 'Admin accounts cannot be deleted here');
  }
  // Sign in with Apple: revoke our access at Apple (guideline 5.1.1(v))
  await revokeSocialTokens(user._id);
  await User.deleteOne({ _id: user._id });

  return {
    success: true,
    retainedRecords: result.retained,
    message:
      'Your account and personal data have been deleted. Booking and payment records we must keep for 10 years under § 147 AO have been blocked from any further processing and will be deleted when that period ends.',
  };
};
