/* eslint-disable no-unused-vars */
/* eslint-disable no-undef */
/* eslint-disable no-console */
/* eslint-disable @typescript-eslint/no-explicit-any */

import httpStatus from 'http-status';
import cron from 'node-cron';
import AppError from '../../error/appError';
import {
  assertBookingCanBeModified,
  assertNewBookingStart,
  BOOKING_MODIFY_CUTOFF_MS,
  assertRequestNotExpired,
  findSlotConflicts,
  getActiveRequest,
  noPendingRequestError,
  pendingRequestExistsError,
  requestForbiddenError,
} from './booking.utils';
import {
  settleRequestNotification,
  createChangeRequest,
  declineChangeRequest,
  partyRoleOf,
  withdrawChangeRequest,
} from './booking.request';
import { acceptRescheduleCore } from '../booking_reschedule/booking_reschedule.service';
import { notifyRequestEvent } from '../notification/booking.notifications';
import { cancelBookingJobs } from '../notification/notification.jobs';
import calculateTotalServiceTime from '../../helper/calculateTotalServiceTime';
import BlockHour from '../blockHour/blockHour.model';
import Discount from '../discount/discount.model';
import Service from '../service/service.model';
import Booking from './booking.model';

import { JwtPayload } from 'jsonwebtoken';
import mongoose from 'mongoose';
import Stripe from 'stripe';
import QueryBuilder from '../../builder/QueryBuilder';
import config from '../../config';
import {
  PAY_ON_SHOP_TXN_PREFIX,
  PLATFORM_FEE_PERCENT,
} from '../../constant';
import { appEventEmitter } from '../../events/eventEmitter';
import emitNewBookingNotification from '../../helper/emitNewBookingNotification';
import { getStripeAccountReadiness } from '../../helper/isAccountReady';
import {
  ENUM_BOOKING_STATUS,
  ENUM_NOTIFICATION_TYPE,
  ENUM_PAYMENT_METHOD,
  ENUM_PAYMENT_PURPOSE,
  ENUM_PAYMENT_TYPE,
} from '../../utilities/enum';
import Client from '../client/client.model';
import Customer from '../customer/customer.model';
import { ENUM_NOTIFICATION_TYPE as NOTIFICATION_EVENT_TYPE } from '../notification/notification.enum';
import Notification from '../notification/notification.model';
import Transaction from '../transaction/transaction.model';
import { USER_ROLE } from '../user/user.constant';
import {
  DATE_ONLY_REGEX,
  endOfSalon,
  getSalonWeekday,
  startOfSalon,
  salonRangeFor,
  toSalonDateTime,
} from '../../utilities/salonTime';
import { REVENUE_BOOKING_MATCH } from './booking.revenue';
import BookingRefund, {
  BOOKING_REFUND_REASON as REFUND_REASON,
  BOOKING_REFUND_STATUS,
} from './bookingRefund.model';
import { assertWithinBusinessHours } from '../bussinessHour/businessHour.utils';
import {
  claimBookingFinancialOperation,
  processBookingFinancialOperation,
} from './bookingFinancialOperation.service';
import { BOOKING_FINANCIAL_OPERATION_TYPE } from './bookingFinancialOperation.model';
import { currentCustomerTermsVersion } from '../manage-web/termsSnapshot';
import {
  discardQueuedRefund,
  ensureBookingPayment,
  ensureManualPayoutSchedule,
  lateCancelRefundCents,
  paymentSummaryFor,
  platformFeeCents,
  processRefund,
  queueRefund,
  refundWindowEndFor,
  scheduleRelease,
} from './bookingPayment.service';
import { BOOKING_REFUND_REASON } from './bookingRefund.model';
import {
  notifyBookingMarkedCanceled,
  notifyWalkInCanceled,
} from '../notification/booking.notifications';
const stripe = new Stripe(config.stripe.stripe_secret_key as string);

const toStripeAmount = (amount: number) => Math.round(amount * 100);
const CHECKOUT_HOLD_MS = 5 * 60 * 1000;
const CHECKOUT_SESSION_MAX_AGE_SECONDS = 30 * 60 + 60;
const ACTIVE_BOOKING_STATUSES = [
  ENUM_BOOKING_STATUS.PENDING,
  ENUM_BOOKING_STATUS.BOOKED,
];
const SLOT_TAKEN_MESSAGE =
  'The selected time slot is conflict with other booking. Please choose a different time.';

const slotTakenError = () =>
  new AppError(httpStatus.CONFLICT, SLOT_TAKEN_MESSAGE, 'BOOKING_SLOT_CONFLICT');

const isDuplicateKeyError = (error: unknown) => {
  const candidate = error as { code?: number; cause?: { code?: number } };
  return candidate?.code === 11000 || candidate?.cause?.code === 11000;
};

const isSameCustomer = (
  bookingCustomerId: { toString(): string } | null | undefined,
  customerId: string,
) =>
  Boolean(
    customerId &&
      bookingCustomerId &&
      bookingCustomerId.toString() === customerId.toString(),
  );

const isSameStart = (left: Date, right: Date) =>
  new Date(left).getTime() === new Date(right).getTime();

// Insert, then drop this row if an earlier active booking already overlaps it.
// A second request for the same customer and start time gets the first row back.
const claimBookingSlot = async (doc: Record<string, unknown>, customerId: string) => {
  let createdBooking;
  try {
    createdBooking = await Booking.create(doc);
  } catch (error) {
    if (!isDuplicateKeyError(error)) {
      throw error;
    }
    const existing = await Booking.findOne({
      staffId: doc.staffId,
      startTime: doc.startTime,
      status: { $in: ACTIVE_BOOKING_STATUSES },
    });
    if (
      existing &&
      isSameCustomer(existing.customerId, customerId) &&
      existing.paymentType === doc.paymentType
    ) {
      return { booking: existing, created: false };
    }
    throw slotTakenError();
  }

  const earlierOverlap = await Booking.findOne({
    _id: { $lt: createdBooking._id },
    staffId: createdBooking.staffId,
    startTime: { $lt: createdBooking.endTime },
    endTime: { $gt: createdBooking.startTime },
    status: { $in: ACTIVE_BOOKING_STATUSES },
  });
  if (!earlierOverlap) {
    return { booking: createdBooking, created: true };
  }

  await Booking.deleteOne({
    _id: createdBooking._id,
    status: { $in: ACTIVE_BOOKING_STATUSES },
  });

  if (
    isSameCustomer(earlierOverlap.customerId, customerId) &&
    isSameStart(earlierOverlap.startTime, createdBooking.startTime) &&
    earlierOverlap.paymentType === createdBooking.paymentType
  ) {
    return { booking: earlierOverlap, created: false };
  }
  throw slotTakenError();
};

const getSucceededChargeInCents = async (paymentIntentId: string) => {
  const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
  const chargedCents = paymentIntent.amount_received;
  if (
    paymentIntent.status !== 'succeeded' ||
    paymentIntent.currency !== 'eur' ||
    !Number.isInteger(chargedCents) ||
    chargedCents < 1
  ) {
    throw new AppError(
      httpStatus.CONFLICT,
      'Booking payment is not a succeeded EUR charge',
    );
  }
  return chargedCents;
};

const salonTransferAfterPlatformFee = (chargedCents: number) => {
  const adminFeeCents = Math.round((chargedCents * PLATFORM_FEE_PERCENT) / 100);
  return {
    adminFeeCents,
    transferAmountInCents: chargedCents - adminFeeCents,
  };
};

const createPayOnShopBooking = async (customerId: string, payload: any) => {
  const { serviceIds, date, startTime, shopId } = payload;
  const shop = await Client.findById(shopId);
  if (!shop) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Shop not found', 'SHOP_NOT_FOUND');
  }

  const now = new Date();
  const discount = await Discount.findOne({
    shop: shopId,
    discountStartDate: { $lte: now },
    discountEndDate: { $gte: now },
  });

  const servicesWithPrices = await Promise.all(
    serviceIds.map(async (serviceId: string) => {
      const service = await Service.findById(serviceId).select('price');
      if (!service) throw new Error(`Service with ID ${serviceId} not found`);

      // Check if discount applies to this service
      let isServiceDiscounted = false;
      if (discount) {
        if (discount.services === 'all-services') {
          isServiceDiscounted = true;
        } else if (Array.isArray(discount.services)) {
          isServiceDiscounted = discount.services.some(
            (id: any) => id.toString() === service._id.toString(),
          );
        }
      }

      // Calculate discount price if discount applies
      const price = isServiceDiscounted
        ? service.price - (service.price * discount!.discountPercentage) / 100
        : service.price;

      return { serviceId: service._id, price };
    }),
  );

  const totalPrice = servicesWithPrices.reduce(
    (total, service) => total + service.price,
    0,
  );

  const totalDuration = await calculateTotalServiceTime(serviceIds);

  // Create the start date as the correct UTC instant for this local (salon
  // timezone) date + time, so it matches the slots shown to the customer.
  const startDate = toSalonDateTime(date, startTime);
  assertNewBookingStart(startDate, false);

  // Create the end date based on total duration
  const endDate = new Date(startDate);
  endDate.setMinutes(startDate.getMinutes() + totalDuration);

  // Reject closed days and times outside the shop's / staff member's hours.
  await assertWithinBusinessHours({
    shopId,
    staffId: payload.staffId,
    date,
    startDate,
    endDate,
  });

  // Check for conflicting bookings
  const existingBookings = await findSlotConflicts({
    staffId: payload.staffId,
    startDate,
    endDate,
  });

  const ownExactBooking = existingBookings.find(
    (booking) =>
      booking.paymentType === ENUM_PAYMENT_TYPE.PAY_ON_SHOP &&
      isSameCustomer(booking.customerId, customerId) &&
      isSameStart(booking.startTime, startDate),
  );
  if (ownExactBooking) {
    return ownExactBooking;
  }

  if (existingBookings.length > 0) {
    throw slotTakenError();
  }

  // Fetch blocked hours for the staff and shop
  const blockHours = await BlockHour.find({
    entityId: payload.staffId,
    entityType: 'Staff',
    day: getSalonWeekday(date),
  });

  const businessBlockHour = await BlockHour.find({
    entityId: shopId,
    entityType: 'Shop',
    day: getSalonWeekday(date),
  });

  // Check if the selected time is within a blocked hour
  const isBlocked = blockHours.some(
    (bh) =>
      // the whole appointment must stay clear of the block (same rule as the slot list)
      startDate < toSalonDateTime(date, bh.endTime) &&
      endDate > toSalonDateTime(date, bh.startTime),
  );

  const isBusinessBlocked = businessBlockHour.some(
    (bh) =>
      // the whole appointment must stay clear of the block (same rule as the slot list)
      startDate < toSalonDateTime(date, bh.endTime) &&
      endDate > toSalonDateTime(date, bh.startTime),
  );

  if (isBlocked || isBusinessBlocked) {
    throw new Error(
      'The selected time slot is blocked. Please choose a different time.',
    );
  }

  const { booking: result, created } = await claimBookingSlot(
    {
      ...payload,
      shopCategoryId: shop.shopCategoryId,
      startTime: startDate,
      endTime: endDate,
      customerId,
      services: servicesWithPrices,
      status: ENUM_BOOKING_STATUS.BOOKED,
      totalPrice,
      totalDuration,
      slotHeld: true,
    },
    customerId,
  );

  if (!created) {
    return result;
  }

  await emitNewBookingNotification(result);

  return result;
};

const createOnlineBooking = async (customerId: string, payload: any) => {
  const { serviceIds, date, startTime, shopId } = payload;
  const shop = await Client.findById(shopId);
  if (!shop) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Shop not found', 'SHOP_NOT_FOUND');
  }

  if (payload.paymentType !== ENUM_PAYMENT_TYPE.ONLINE) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Only online payment type is supported for Stripe checkout',
    );
  }

  // cheap time rule first (B-20: online payment needs 2h notice)
  assertNewBookingStart(toSalonDateTime(date, startTime), true);
  const readiness = await getStripeAccountReadiness(shop.stripAccountId);
  if (!readiness.ready) {
    throw new AppError(httpStatus.FORBIDDEN, readiness.message);
  }

  // Destination charge (money held on the salon's account, 48h refund
  // window) needs the account on manual payouts; otherwise fall back to the
  // legacy separate charge + transfer so a booking is never blocked.
  const useDestinationCharge =
    shop.stripeManualPayouts ||
    (await ensureManualPayoutSchedule(String(shop._id), shop.stripAccountId));

  const now = new Date();

  // Fetch active discount for the shop once
  const discount = await Discount.findOne({
    shop: shopId,
    discountStartDate: { $lte: now },
    discountEndDate: { $gte: now },
  });

  console.log('Active discount:', discount);

  // Fetch services with their applicable prices-----------------------
  const servicesWithPrices = await Promise.all(
    serviceIds.map(async (serviceId: string) => {
      const service = await Service.findById(serviceId).select('price');
      if (!service) throw new Error(`Service with ID ${serviceId} not found`);

      // Check if discount applies to this service
      let isServiceDiscounted = false;
      if (discount) {
        if (discount.services === 'all-services') {
          isServiceDiscounted = true;
        } else if (Array.isArray(discount.services)) {
          isServiceDiscounted = discount.services.some(
            (id: any) => id.toString() === service._id.toString(),
          );
        }
      }

      const price = isServiceDiscounted
        ? service.price - (service.price * discount!.discountPercentage) / 100
        : service.price;

      return { serviceId: service._id, price };
    }),
  );

  const totalPrice = servicesWithPrices.reduce(
    (total, service) => total + service.price,
    0,
  );

  const totalDuration = await calculateTotalServiceTime(serviceIds);

  // Create the start date as the correct UTC instant for this local (salon
  // timezone) date + time, so it matches the slots shown to the customer.
  const startDate = toSalonDateTime(date, startTime);

  // Create the end date based on total duration
  const endDate = new Date(startDate);
  endDate.setMinutes(startDate.getMinutes() + totalDuration);

  // Reject closed days and times outside the shop's / staff member's hours.
  await assertWithinBusinessHours({
    shopId,
    staffId: payload.staffId,
    date,
    startDate,
    endDate,
  });
  console.log('start', startDate, 'end', endDate);
  // Check for conflicting bookings----------------
  const existingBookings = await findSlotConflicts({
    staffId: payload.staffId,
    startDate,
    endDate,
  });
  if (existingBookings.length > 0) {
    throw slotTakenError();
  }

  // Fetch blocked hours for the staff and shop
  const blockHours = await BlockHour.find({
    entityId: payload.staffId,
    entityType: 'Staff',
    day: getSalonWeekday(date),
  });

  const businessBlockHour = await BlockHour.find({
    entityId: shopId,
    entityType: 'Shop',
    day: getSalonWeekday(date),
  });

  // Check if the selected time is within a blocked hour
  const isBlocked = blockHours.some(
    (bh) =>
      // the whole appointment must stay clear of the block (same rule as the slot list)
      startDate < toSalonDateTime(date, bh.endTime) &&
      endDate > toSalonDateTime(date, bh.startTime),
  );

  const isBusinessBlocked = businessBlockHour.some(
    (bh) =>
      // the whole appointment must stay clear of the block (same rule as the slot list)
      startDate < toSalonDateTime(date, bh.endTime) &&
      endDate > toSalonDateTime(date, bh.startTime),
  );

  if (isBlocked || isBusinessBlocked) {
    throw new Error(
      'The selected time slot is blocked. Please choose a different time.',
    );
  }

  const { booking: result, created } = await claimBookingSlot(
    {
      ...payload,
      shopCategoryId: shop.shopCategoryId,
      startTime: startDate,
      endTime: endDate,
      customerId,
      services: servicesWithPrices,
      status: ENUM_BOOKING_STATUS.PENDING,
      totalPrice,
      totalDuration,
      slotHeld: true,
      ...(useDestinationCharge ? { stripeChargeModel: 'destination' } : {}),
    },
    customerId,
  );
  if (!created) {
    throw slotTakenError();
  }

  const amountInCents = toStripeAmount(totalPrice);
  const { transferAmountInCents } = salonTransferAfterPlatformFee(amountInCents);
  if (transferAmountInCents < 1) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Booking amount is too small to transfer to the salon.',
    );
  }

  if (
    !config.stripe.stripe_secret_key ||
    !config.stripe.booking_payment_success_url ||
    !config.stripe.payment_cancel_url
  ) {
    throw new AppError(
      httpStatus.INTERNAL_SERVER_ERROR,
      'Stripe payment configuration is incomplete. Please verify the Stripe secret key and redirect URLs.',
    );
  }

  let checkoutSessionId: string | undefined;
  try {
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [
        {
          price_data: {
            currency: 'eur',
            product_data: {
              name: 'Salon Appointment',
            },
            unit_amount: amountInCents,
          },
          quantity: 1,
        },
      ],
      metadata: {
        bookingId: result._id.toString(),
        paymentPurpose: ENUM_PAYMENT_PURPOSE.BOOKING,
      },
      payment_intent_data: {
        metadata: {
          bookingId: result._id.toString(),
          paymentPurpose: ENUM_PAYMENT_PURPOSE.BOOKING,
        },
        ...(useDestinationCharge
          ? {
              transfer_data: { destination: shop.stripAccountId },
              application_fee_amount: platformFeeCents(amountInCents),
              transfer_group: `booking-${result._id.toString()}`,
            }
          : {}),
      },
      expires_at:
        Math.floor(Date.now() / 1000) + CHECKOUT_SESSION_MAX_AGE_SECONDS,
      success_url: `${config.stripe.booking_payment_success_url}`,
      cancel_url: `${config.stripe.payment_cancel_url}`,
    });
    checkoutSessionId = session.id;

    const savedSession = await Booking.updateOne(
      { _id: result._id, status: ENUM_BOOKING_STATUS.PENDING },
      { $set: { checkoutSessionId: session.id } },
    );
    if (savedSession.modifiedCount === 0) {
      await stripe.checkout.sessions.expire(session.id).catch((expireError) => {
        console.error('Failed to expire checkout after the hold ended:', expireError);
      });
      throw new AppError(
        httpStatus.CONFLICT,
        'The booking hold ended before checkout could start',
      );
    }

    return { url: session.url };
  } catch (error: any) {
    const removedHold = await Booking.deleteOne({
      _id: result._id,
      status: ENUM_BOOKING_STATUS.PENDING,
    });
    if (checkoutSessionId && removedHold.deletedCount > 0) {
      await stripe.checkout.sessions
        .expire(checkoutSessionId)
        .catch((expireError) => {
          console.error(
            'Failed to expire checkout after booking creation failed:',
            expireError,
          );
        });
    }
    if (error instanceof AppError) {
      throw error;
    }
    console.error('Stripe checkout session creation failed:', error);
    throw new AppError(
      httpStatus.BAD_GATEWAY,
      error?.message || 'Failed to initialize online payment checkout',
    );
  }
};

const optionalText = (value: unknown, maxLength: number) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new AppError(httpStatus.BAD_REQUEST, 'Invalid text value');
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      `Text must be at most ${maxLength} characters`,
    );
  }
  return trimmed || undefined;
};

// Customer bookings record terms acceptance; shop (self) bookings may carry
// walk-in customer details. Client-sent values for the other side are dropped.
const prepareBookingPayload = async (
  customerId: string | undefined,
  raw: any,
) => {
  const {
    walkInCustomerName,
    walkInCustomerPhone,
    walkInCustomerEmail,
    termsAccepted,
    ...payload
  } = raw ?? {};
  // only the server sets the acceptance record; withdrawal flags are gone (L-04)
  for (const key of ['termsAcceptedAt', 'termsVersion', 'withdrawalWaiver', 'withdrawalWaiverAt']) {
    delete payload[key];
  }

  if (!customerId) {
    // booking created by the shop for a walk-in customer
    const email = optionalText(walkInCustomerEmail, 254)?.toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        'Please enter a valid e-mail address for the customer.',
        'BOOKING_INVALID_EMAIL',
      );
    }
    return {
      ...payload,
      walkInCustomerName: optionalText(walkInCustomerName, 100),
      walkInCustomerPhone: optionalText(walkInCustomerPhone, 30),
      walkInCustomerEmail: email,
    };
  }

  // L-03 (§ 305 Abs. 2 BGB): customers must tick the T&C box; the server
  // records which version was accepted and when.
  if (termsAccepted !== true) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Terms and privacy policy must be accepted before booking',
      'BOOKING_TERMS_NOT_ACCEPTED',
    );
  }
  return {
    ...payload,
    termsAcceptedAt: new Date(),
    termsVersion: (await currentCustomerTermsVersion()) ?? undefined,
  };
};

const createBooking = async (customerId: string, rawPayload: any) => {
  let result;
  const payload = await prepareBookingPayload(customerId, rawPayload);
  const { paymentType } = payload;

  if (paymentType === ENUM_PAYMENT_TYPE.PAY_ON_SHOP) {
    result = await createPayOnShopBooking(customerId, payload);
  } else if (paymentType === ENUM_PAYMENT_TYPE.ONLINE) {
    result = await createOnlineBooking(customerId, payload);
  } else {
    throw new AppError(httpStatus.BAD_REQUEST, 'Unsupported payment type');
  }
  console.log('result', result);
  return result;
};

/** Q7a: how long cancelled bookings stay in the customer's history. */
const CANCELED_HISTORY_MONTHS = 12;

const getCustomerBookings = async (
  customerId: string,
  query: Record<string, unknown>,
) => {
  // Q7a: cancelled bookings are only returned when asked for explicitly,
  // and only for 12 months after the appointment date; the default list
  // (no status filter) keeps hiding them.
  const wantsCanceled = query.status === ENUM_BOOKING_STATUS.CANCELED;
  const baseFilter: Record<string, unknown> = { customerId };
  if (wantsCanceled) {
    const cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - CANCELED_HISTORY_MONTHS);
    baseFilter.startTime = { $gte: cutoff };
  } else if (!query.status) {
    baseFilter.status = { $ne: ENUM_BOOKING_STATUS.CANCELED };
  }
  const bookingQuery = new QueryBuilder(
    Booking.find(baseFilter).populate({
      path: 'shopId',
      select: 'shopName shopImages location address',
    }),
    query,
  )
    .search(['customerId'])
    .filter()
    .sort()
    .paginate()
    .fields();
  const meta = await bookingQuery.countTotal();
  const rows = await bookingQuery.modelQuery;
  // older cancellations have no `canceledAt`: the last update is the cancel
  const result = wantsCanceled
    ? rows.map((row: any) => {
        const plain = row?.toJSON ? row.toJSON() : row;
        return { ...plain, canceledAt: plain.canceledAt || plain.updatedAt };
      })
    : rows;

  return {
    meta,
    result,
  };
};

// owner views expose the customer's phone as `customerId.phone` (Customer.phoneNumber)
const withCustomerPhone = (booking: any) => {
  const plain = booking?.toJSON ? booking.toJSON() : booking;
  if (plain?.customerId && typeof plain.customerId === 'object') {
    plain.customerId.phone = plain.customerId.phoneNumber ?? null;
  }
  return plain;
};

/**
 * B-20: per customer, how often they did not show up or cancelled a
 * pay-at-salon booking at short notice at this salon.
 */
const customerStatsFor = async (shopId: string, customerIds: unknown[]) => {
  const ids = [...new Set(customerIds.filter(Boolean).map(String))]
    .filter((id) => mongoose.Types.ObjectId.isValid(id))
    .map((id) => new mongoose.Types.ObjectId(id));
  const stats = new Map<string, { noShows: number; shortNoticeCancellations: number }>();
  if (!ids.length) return stats;
  const rows = await Booking.aggregate([
    {
      $match: {
        shopId: new mongoose.Types.ObjectId(String(shopId)),
        customerId: { $in: ids },
        $or: [{ isNoShow: true }, { isShortNoticeCancellation: true }],
      },
    },
    {
      $group: {
        _id: '$customerId',
        noShows: { $sum: { $cond: ['$isNoShow', 1, 0] } },
        shortNoticeCancellations: {
          $sum: { $cond: ['$isShortNoticeCancellation', 1, 0] },
        },
      },
    },
  ]);
  rows.forEach((r: any) =>
    stats.set(String(r._id), {
      noShows: r.noShows,
      shortNoticeCancellations: r.shortNoticeCancellations,
    }),
  );
  return stats;
};

const withCustomerStats = (
  booking: any,
  stats: Map<string, { noShows: number; shortNoticeCancellations: number }>,
) => {
  const customerId = booking?.customerId?._id || booking?.customerId;
  if (!customerId) return booking;
  return {
    ...booking,
    customerStats: stats.get(String(customerId)) || {
      noShows: 0,
      shortNoticeCancellations: 0,
    },
  };
};

// get single booking
const getSingleBooking = async (id: string, userData: JwtPayload) => {
  const partyFilter =
    userData?.role === USER_ROLE.client
      ? { shopId: userData.profileId }
      : { customerId: userData?.profileId };
  const result = await Booking.findOne({ _id: id, ...partyFilter })
    .populate({
      path: 'shopId',
      select: 'shopImages shopName location address',
    })
    .populate({
      path: 'services.serviceId',
      select: 'serviceName price durationMinutes',
    })
    .populate({
      path: 'customerId',
      select: 'firstName lastName profile_image phoneNumber',
    })
    .populate({ path: 'staffId', select: 'name appointmentColor' });
  if (!result) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  // N-01: refunds, refund window and payout state of online bookings
  const payment = await paymentSummaryFor(result);
  if (userData?.role !== USER_ROLE.client) {
    return { ...result.toJSON(), payment };
  }
  const stats = await customerStatsFor(String(userData.profileId), [
    (result.customerId as any)?._id,
  ]);
  return { ...withCustomerStats(withCustomerPhone(result), stats), payment };
};

// cancel reschedule request
const createCancelBookingRequest = async (
  userData: JwtPayload,
  bookingId: string,
) => {
  let booking;
  if (userData.role === USER_ROLE.client) {
    booking = await Booking.findOne({
      _id: bookingId,
      shopId: userData?.profileId,
      status: ENUM_BOOKING_STATUS.BOOKED,
    });
  } else if (userData?.role === USER_ROLE.customer) {
    booking = await Booking.findOne({
      _id: bookingId,
      customerId: userData?.profileId,
      status: ENUM_BOOKING_STATUS.BOOKED,
    });
  }
  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  const actor = userData.role === USER_ROLE.client ? 'client' : 'customer';
  assertBookingCanBeModified(booking, 'cancel', actor);
  if (getActiveRequest(booking)) throw pendingRequestExistsError();

  // Opens the request and notifies the other side
  return createChangeRequest({
    booking,
    type: 'cancel',
    requestedBy: actor,
  });
};

const assertUserCanRespondToCancelRequest = (
  userData: JwtPayload,
  notification: { type?: string; receiver?: unknown },
  booking: {
    customerId?: { toString(): string };
    shopId?: { toString(): string };
  },
) => {
  const profileId = userData.profileId?.toString();
  const isCancelRequest =
    notification.type === NOTIFICATION_EVENT_TYPE.BOOKING_CANCEL_REQUESTED ||
    notification.type === ENUM_NOTIFICATION_TYPE.CANCEL_BOOKING;
  const isReceiver =
    Boolean(profileId) && notification.receiver?.toString() === profileId;
  const isBookingParty =
    (userData.role === USER_ROLE.customer &&
      booking.customerId?.toString() === profileId) ||
    (userData.role === USER_ROLE.client &&
      booking.shopId?.toString() === profileId);

  if (!isCancelRequest || !isReceiver || !isBookingParty) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      'You are not allowed to respond to this cancellation request',
    );
  }
};

const changeCancelBookingRequestStatus = async (
  userData: JwtPayload,
  notificationId: string,
  status: string,
) => {
  let result;
  if (status === 'accept') {
    result = await acceptCancelBookingRequest(userData, notificationId);
  } else {
    result = await rejectCancelBookingRequest(userData, notificationId);
  }

  return result;
};

const acceptCancelBookingRequest = async (
  userData: JwtPayload,
  notificationId: string,
) => {
  const notification = await Notification.findById(notificationId);
  if (!notification) {
    throw new AppError(httpStatus.NOT_FOUND, 'Notification not found');
  }
  const booking = await Booking.findById(notification.bookingId);
  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  assertUserCanRespondToCancelRequest(userData, notification, booking);
  if ((notification as any).requestStatus) throw noPendingRequestError();
  assertRequestNotExpired(booking);
  if (booking.pendingRequest && !getActiveRequest(booking)) {
    throw noPendingRequestError();
  }
  await acceptCancelCore({
    userData,
    booking,
    requestCreatedAt: notification.createdAt || new Date(),
    notificationId,
  });
};

// Cancels the booking (refund / salon transfer as before), clears the request
// and tells the requester. Shared by the notification based accept and
// PATCH /booking/:id/pending-request/respond.
const acceptCancelCore = async (params: {
  userData: JwtPayload;
  booking: any;
  requestCreatedAt: Date;
  notificationId?: string;
}) => {
  const { userData, booking, requestCreatedAt } = params;
  const shop = await Client.findById(booking.shopId).select(
    'shopName shopImages stripAccountId _id user',
  );

  let refundAmountInCents = 0;
  let transferAmountInCents = 0;
  let refundReason: (typeof BOOKING_REFUND_REASON)[keyof typeof BOOKING_REFUND_REASON] =
    BOOKING_REFUND_REASON.CUSTOMER_CANCELLATION;
  if (booking.paymentType === ENUM_PAYMENT_TYPE.ONLINE) {
    if (!booking.paymentIntentId) {
      throw new AppError(
        httpStatus.SERVICE_UNAVAILABLE,
        'Salon Stripe account or booking payment is unavailable for cancellation.',
      );
    }
    const chargedCents = await getSucceededChargeInCents(
      booking.paymentIntentId,
    );
    if (userData.role === USER_ROLE.customer) {
      // the salon cancelled (customer accepted its request): full refund
      refundAmountInCents = chargedCents;
      refundReason = BOOKING_REFUND_REASON.SALON_CANCELLATION;
    } else if (userData.role === USER_ROLE.client) {
      // customer cancellation, judged by when it was requested:
      // >= 24h before start -> full refund; later -> 50/50, the salon keeps
      // its half without platform fee (cancelled bookings carry none)
      const startTime = new Date(booking.startTime);
      const timeDifferenceInMs = startTime.getTime() - requestCreatedAt.getTime();
      if (timeDifferenceInMs >= BOOKING_MODIFY_CUTOFF_MS) {
        refundAmountInCents = chargedCents;
      } else {
        refundAmountInCents = lateCancelRefundCents(chargedCents);
        transferAmountInCents = chargedCents - refundAmountInCents;
        refundReason = BOOKING_REFUND_REASON.LATE_CANCELLATION;
      }
    }
  }

  const request = booking.pendingRequest;
  const canceledBy: 'customer' | 'client' =
    request?.requestedBy || (userData.role === USER_ROLE.client ? 'customer' : 'client');

  if (
    booking.paymentType === ENUM_PAYMENT_TYPE.ONLINE &&
    booking.stripeChargeModel === 'destination'
  ) {
    // the money is on the salon account: refund against the charge, the
    // salon keeps the rest (fee waived); nothing has to be transferred
    await cancelDestinationBooking({
      bookingId: booking._id,
      refundCents: refundAmountInCents,
      reason: refundReason,
      canceledBy,
    });
    return finishCancellation({ ...params, request, canceledBy });
  }

  if (
    (refundAmountInCents > 0 || transferAmountInCents > 0) &&
    (!booking.paymentIntentId ||
      (transferAmountInCents > 0 && !shop?.stripAccountId))
  ) {
    throw new AppError(
      httpStatus.SERVICE_UNAVAILABLE,
      'Salon Stripe account or booking payment is unavailable for cancellation.',
    );
  }

  const financialOperation = await claimBookingFinancialOperation({
    bookingId: booking._id,
    type: BOOKING_FINANCIAL_OPERATION_TYPE.CANCELLATION,
    sourcePaymentIntentId: booking.paymentIntentId,
    destinationAccountId: shop?.stripAccountId,
    refundAmountInCents,
    transferAmountInCents,
    currency: 'eur',
  });
  await processBookingFinancialOperation(financialOperation._id.toString());

  await Booking.updateOne(
    { _id: booking._id, status: ENUM_BOOKING_STATUS.CANCELED },
    { $set: { canceledBy, canceledAt: new Date() } },
  );
  return finishCancellation({ ...params, request, canceledBy });
};

/**
 * Cancels a destination-charge booking: refund queued first (so it can never
 * be lost), then the atomic status change, then the refund is executed.
 */
const cancelDestinationBooking = async (opts: {
  bookingId: mongoose.Types.ObjectId;
  refundCents: number;
  reason: (typeof BOOKING_REFUND_REASON)[keyof typeof BOOKING_REFUND_REASON];
  canceledBy: 'customer' | 'client' | 'system';
  cancelReason?: string;
}) => {
  await ensureBookingPayment(opts.bookingId);
  const refund =
    opts.refundCents > 0
      ? await queueRefund({
          bookingId: opts.bookingId,
          amountCents: opts.refundCents,
          reason: opts.reason,
          waiveRemainingFee: true,
          initiatedBy: { role: 'system' },
        })
      : null;
  const canceled = await Booking.findOneAndUpdate(
    { _id: opts.bookingId, status: ENUM_BOOKING_STATUS.BOOKED },
    {
      $set: {
        status: ENUM_BOOKING_STATUS.CANCELED,
        slotHeld: false,
        pendingRequest: null,
        canceledBy: opts.canceledBy,
        canceledAt: new Date(),
        ...(opts.cancelReason ? { cancelReason: opts.cancelReason } : {}),
      },
    },
    { new: true },
  );
  if (!canceled) {
    if (refund) await discardQueuedRefund(refund._id);
    throw new AppError(
      httpStatus.CONFLICT,
      'Booking status changed while accepting the cancellation request.',
    );
  }
  await cancelBookingJobs(opts.bookingId).catch((error) =>
    console.error('Failed to cancel booking reminders:', error),
  );
  // nothing is left to refund on a cancelled booking: release the salon share
  await scheduleRelease(opts.bookingId, new Date());
  if (refund) await processRefund(refund._id.toString());
};

/** Short-notice flag, request notification and the "cancel accepted" notices. */
const finishCancellation = async (params: {
  userData: JwtPayload;
  booking: any;
  requestCreatedAt: Date;
  notificationId?: string;
  request: any;
  canceledBy: 'customer' | 'client';
}) => {
  const { userData, booking, requestCreatedAt, request } = params;
  const canceledBooking = await Booking.findById(booking._id);
  if (!canceledBooking || canceledBooking.status !== ENUM_BOOKING_STATUS.CANCELED) {
    throw new AppError(
      httpStatus.CONFLICT,
      'Booking status changed while accepting the cancellation request.',
    );
  }
  // B-20: a customer cancelling inside the 24 hour window is allowed but
  // recorded, like no-shows, for the salon to see.
  const requestedAt = new Date(request?.createdAt || requestCreatedAt).getTime();
  if (
    params.canceledBy === 'customer' &&
    new Date(booking.startTime).getTime() - requestedAt < BOOKING_MODIFY_CUTOFF_MS
  ) {
    await Booking.updateOne(
      { _id: booking._id },
      { $set: { isShortNoticeCancellation: true } },
    );
  }
  await settleRequestNotification(
    request,
    params.notificationId,
    'accepted',
  );
  try {
    await cancelBookingJobs(booking._id);
    await notifyRequestEvent({
      type: 'CANCEL_ACCEPTED',
      bookingId: canceledBooking,
      actorRole: userData.role === USER_ROLE.client ? 'client' : 'customer',
      occurrence: new Date(request?.createdAt || requestCreatedAt).getTime(),
    });
  } catch (error) {
    console.error('Post-cancellation follow-up failed:', error);
  }
};

const rejectCancelBookingRequest = async (
  userData: JwtPayload,
  notificationId: string,
) => {
  const notification = await Notification.findById(notificationId);
  if (!notification) {
    throw new AppError(httpStatus.NOT_FOUND, 'Notification not found');
  }
  const booking = await Booking.findById(notification.bookingId);

  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  assertUserCanRespondToCancelRequest(userData, notification, booking);
  if ((notification as any).requestStatus) throw noPendingRequestError();
  assertRequestNotExpired(booking);
  await declineChangeRequest({
    booking,
    actorRole: userData.role === USER_ROLE.client ? 'client' : 'customer',
    fallbackNotificationId: notificationId,
    fallbackType: 'cancel',
  });
};

// PATCH /booking/:id/pending-request/respond (the party that did NOT make the request)
const respondToPendingRequest = async (
  userData: JwtPayload,
  bookingId: string,
  action: 'accept' | 'decline',
  reason?: string,
) => {
  const booking: any = await Booking.findById(bookingId);
  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  const role = partyRoleOf(userData, booking);
  if (!role) {
    throw requestForbiddenError('You are not a party of this booking.');
  }
  assertRequestNotExpired(booking);
  const request = getActiveRequest(booking);
  if (!request) throw noPendingRequestError();
  if (request.requestedBy === role) {
    throw requestForbiddenError(
      'The party that made the request cannot respond to it.',
    );
  }

  if (action === 'decline') {
    await declineChangeRequest({ booking, actorRole: role, reason });
  } else if (request.type === 'reschedule') {
    if (!request.requestedStartTime) {
      throw new AppError(httpStatus.BAD_REQUEST, 'Reschedule time is missing');
    }
    await acceptRescheduleCore({
      accepter: role,
      booking,
      newStart: new Date(request.requestedStartTime),
    });
  } else {
    await acceptCancelCore({
      userData,
      booking,
      requestCreatedAt: new Date(request.createdAt),
    });
  }
  return Booking.findById(bookingId);
};

// DELETE /booking/:id/pending-request (only the requester)
const withdrawPendingRequest = async (
  userData: JwtPayload,
  bookingId: string,
) => withdrawChangeRequest(userData, bookingId);

const getShopBookings = async (
  shopId: string,
  query: Record<string, unknown>,
) => {
  if (query.startTime) {
    // Match the whole salon-local (Germany) calendar day of the given value.
    // "YYYY-MM-DD" is read as a salon date; a full ISO instant is mapped to
    // the salon day it falls on.
    const rawStart = String(query.startTime);
    const dayAnchor = DATE_ONLY_REGEX.test(rawStart)
      ? toSalonDateTime(rawStart, '12:00')
      : new Date(rawStart);
    query.startTime = {
      $gte: startOfSalon('day', dayAnchor),
      $lte: endOfSalon('day', dayAnchor),
    };
  }
  if (!query.sort) {
    query.sort = 'startTime';
  }

  // Check for service filter in query
  // if (query.serviceId) {
  //   query['services.serviceId'] = query.serviceId;
  //   delete query.serviceId;
  // }
  // if (query.staffId) {
  //   query['staffId'] = query.staffId;
  // }
  const bookingQuery = new QueryBuilder(
    Booking.find({
      shopId,
      status: {
        $in: [ENUM_BOOKING_STATUS.BOOKED, ENUM_BOOKING_STATUS.COMPLETED],
      },
    })
      .populate({
        path: 'staffId',
        select: 'name appointmentColor',
      })
      .populate({ path: 'shopId', select: 'shopName' }).populate({path: 'customerId', select: 'firstName lastName profile_image phoneNumber'}),
    query,
  )
    .search(['name'])
    .filter()
    .sort()
    .paginate()
    .fields();

  // Populate `services.serviceId` with the full service details
  bookingQuery.modelQuery = bookingQuery.modelQuery.populate({
    path: 'services.serviceId',
    model: 'Service',
    select: 'serviceName durationMinutes price',
  });
  const meta = await bookingQuery.countTotal();
  const rows = (await bookingQuery.modelQuery).map(withCustomerPhone);
  const stats = await customerStatsFor(
    shopId,
    rows.map((b: any) => b?.customerId?._id || b?.customerId),
  );
  const result = rows.map((b: any) => withCustomerStats(b, stats));

  return {
    meta,
    result,
  };
};

// get pay on shop booking history
const getPayOnShopBookingHistory = async (
  shopId: string,
  query: Record<string, unknown>,
) => {
  const payOnShopBookingQuery = new QueryBuilder(
    Booking.find({
      shopId: shopId,
      paymentType: ENUM_PAYMENT_TYPE.PAY_ON_SHOP,
      status: { $ne: ENUM_BOOKING_STATUS.CANCELED },
    }).select('startTime endTime totalPrice services walkInCustomerName'),
    query,
  )
    .search([])
    .filter()
    .sort()
    .paginate()
    .fields();

  payOnShopBookingQuery.modelQuery = payOnShopBookingQuery.modelQuery.populate({
    path: 'services.serviceId',
    model: 'Service',
    select: 'serviceName price',
  });
  const [meta, result, shop] = await Promise.all([
    payOnShopBookingQuery.countTotal(),
    payOnShopBookingQuery.modelQuery,
    Client.findById(shopId).select('payOnShopChargeDueAmount'),
  ]);

  // Pay-at-salon bookings are free for the salon (B-18); kept for older apps.
  const summary = {
    chargePerBooking: 0,
    totalDueAmount: shop?.payOnShopChargeDueAmount ?? 0,
    currency: 'EUR',
  };

  return {
    meta,
    summary,
    result,
  };
};

const summarizeBookings = async (match: Record<string, unknown>) => {
  const [result] = await Booking.aggregate([
    { $match: match },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              total: { $sum: '$totalPrice' },
              bookingCount: { $sum: 1 },
            },
          },
        ],
        serviceDetails: [
          { $unwind: '$services' },
          {
            $group: {
              _id: '$services.serviceId',
              serviceCount: { $sum: 1 },
              totalSales: { $sum: '$services.price' },
            },
          },
          {
            $lookup: {
              from: 'services',
              localField: '_id',
              foreignField: '_id',
              as: 'serviceDetails',
            },
          },
          { $unwind: '$serviceDetails' },
          {
            $project: {
              serviceName: '$serviceDetails.serviceName',
              serviceCount: 1,
              totalSales: 1,
            },
          },
        ],
      },
    },
  ]);
  return {
    total: result?.totals?.[0]?.total || 0,
    bookingCount: result?.totals?.[0]?.bookingCount || 0,
    serviceDetails: result?.serviceDetails || [],
  };
};

/**
 * Salon refunds issued in the period (Q5: subtracted in the period the refund
 * was issued) and the platform fee they returned, in cents. Refunds from
 * cancellations / no-shows are left out: those bookings never count.
 */
const salonRefundsIn = async (
  base: { shopId: mongoose.Types.ObjectId; staffId?: mongoose.Types.ObjectId },
  range: { start: Date; end: Date } | null,
) => {
  const rows = await BookingRefund.aggregate<{
    refundCents: number;
    feeCents: number;
  }>([
    {
      $match: {
        status: BOOKING_REFUND_STATUS.SUCCEEDED,
        reason: REFUND_REASON.SALON_REFUND,
        ...(range ? { succeededAt: { $gte: range.start, $lte: range.end } } : {}),
      },
    },
    {
      $lookup: {
        from: 'bookings',
        localField: 'bookingId',
        foreignField: '_id',
        as: 'booking',
      },
    },
    { $unwind: '$booking' },
    {
      $match: {
        'booking.shopId': base.shopId,
        ...(base.staffId ? { 'booking.staffId': base.staffId } : {}),
      },
    },
    {
      $group: {
        _id: null,
        refundCents: { $sum: '$amountCents' },
        // Stripe refunds the fee proportionally to the refunded amount
        feeCents: {
          $sum: {
            $round: [{ $divide: [{ $multiply: ['$amountCents', PLATFORM_FEE_PERCENT] }, 100] }, 0],
          },
        },
      },
    },
  ]);
  return { refundCents: rows[0]?.refundCents || 0, feeCents: rows[0]?.feeCents || 0 };
};

/** Platform fee charged on online bookings that count as revenue (cents). */
const platformFeeCentsOf = async (match: Record<string, unknown>) => {
  const [row] = await Booking.aggregate<{ feeCents: number }>([
    { $match: { ...match, paymentType: ENUM_PAYMENT_TYPE.ONLINE } },
    {
      $group: {
        _id: null,
        feeCents: {
          $sum: {
            $round: [
              { $divide: [{ $multiply: [{ $round: [{ $multiply: ['$totalPrice', 100] }, 0] }, PLATFORM_FEE_PERCENT] }, 100] },
              0,
            ],
          },
        },
      },
    },
  ]);
  return row?.feeCents || 0;
};

/**
 * Q5 "Anerkannter Umsatz" (period by appointment date) = price of completed
 * bookings − salon refunds issued in the period, gross for both payment
 * methods, no VAT. Platform fee as a separate line (online bookings only;
 * pay at salon is fee-free). Scheduled = booked appointments still ahead.
 */
const getSalesAndServiceData = async (
  shopId: string,
  query: Record<string, unknown>,
) => {
  const base: any = { shopId: new mongoose.Types.ObjectId(shopId) };
  if (query.staffId) {
    base.staffId = new mongoose.Types.ObjectId(query.staffId as string);
  }

  const now = new Date();
  const range = salonRangeFor(query.timeRange, now);
  const period = range ? { $gte: range.start, $lte: range.end } : {};

  const revenueMatch = {
    ...base,
    ...REVENUE_BOOKING_MATCH,
    ...(range ? { startTime: period } : {}),
  };
  const [completed, scheduled, feeCents, refunds] = await Promise.all([
    summarizeBookings(revenueMatch),
    summarizeBookings({
      ...base,
      status: ENUM_BOOKING_STATUS.BOOKED,
      startTime: range
        ? { $gte: new Date(Math.max(range.start.getTime(), now.getTime())), $lte: range.end }
        : { $gt: now },
    }),
    platformFeeCentsOf(revenueMatch),
    salonRefundsIn(base, range),
  ]);

  const grossCents = Math.round(completed.total * 100);
  const recognisedCents = grossCents - refunds.refundCents;
  const recognised = {
    gross: grossCents / 100,
    refunds: refunds.refundCents / 100,
    total: recognisedCents / 100,
    platformFee: Math.max(0, feeCents - refunds.feeCents) / 100,
    bookingCount: completed.bookingCount,
  };

  return {
    totalSales: recognised.total,
    serviceDetails: completed.serviceDetails,
    // `realised` kept for older app builds: same figure as `recognised.total`
    realised: { total: recognised.total, bookingCount: recognised.bookingCount },
    recognised,
    scheduled: {
      total: scheduled.total,
      bookingCount: scheduled.bookingCount,
    },
    scheduledServiceDetails: scheduled.serviceDetails,
  };
};

const markNoShow = async (shopId: string, id: string) => {
  let result;
  const currentTime = new Date();
  const booking = await Booking.findOne({
    _id: id,
    shopId: shopId,
    status: ENUM_BOOKING_STATUS.BOOKED,
    // B-20: the salon may mark a no-show as soon as the appointment started
    startTime: { $lte: currentTime },
  });
  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  // const result = await Booking.findByIdAndUpdate(
  //   id,
  //   { status: 'completed' },
  //   { new: true, runValidators: true },
  // );

  // return result;
  if (booking.paymentType === ENUM_PAYMENT_TYPE.ONLINE) {
    // online no-show: 50/50 like a late cancellation (customer gets half
    // back, the salon keeps half without platform fee)
    result =
      booking.stripeChargeModel === 'destination'
        ? await completeDestinationBooking(id, { noShow: true })
        : await completeLegacyStripeNoShow(id);
  } else if (booking.paymentType === ENUM_PAYMENT_TYPE.PAY_ON_SHOP) {
    result = await completePayOnShopBooking(id, true);
  } else {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Unsupported booking payment method',
    );
  }
  return result;
};

// const getSingleBooking = async (id: string) => {
//   const booking = await Booking.findById(id).populate('services.serviceId');
//   if (!booking) {
//     throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
//   }
//   return booking;
// };

const markAsComplete = async (userData: JwtPayload, bookingId: string) => {
  let result;
  const profileId = userData.profileId?.toString();
  const ownerFilter =
    profileId && userData.role === USER_ROLE.client
      ? { shopId: profileId }
      : profileId && userData.role === USER_ROLE.customer
        ? { customerId: profileId }
        : null;
  if (!ownerFilter) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      'You are not allowed to complete this booking',
    );
  }
  const booking = await Booking.findOne({
    _id: bookingId,
    status: ENUM_BOOKING_STATUS.BOOKED,
    ...ownerFilter,
  });
  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  if (booking.paymentType === ENUM_PAYMENT_TYPE.ONLINE) {
    result = await completeStripeBooking(bookingId);
  } else if (booking.paymentType === ENUM_PAYMENT_TYPE.PAY_ON_SHOP) {
    result = await completePayOnShopBooking(bookingId);
  } else {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Unsupported booking payment method',
    );
  }
  return result;
};

const completePayOnShopBooking = async (
  bookingId: string,
  isNoShow = false,
) => {
  const booking = await Booking.findOne({
    _id: bookingId,
    status: ENUM_BOOKING_STATUS.BOOKED,
  });

  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  const result = await Booking.findOneAndUpdate(
    { _id: bookingId, status: ENUM_BOOKING_STATUS.BOOKED },
    { $set: { status: ENUM_BOOKING_STATUS.COMPLETED, isNoShow, slotHeld: false } },
    { new: true, runValidators: true },
  );
  if (!result) {
    throw new AppError(
      httpStatus.CONFLICT,
      'Booking status changed before completion.',
    );
  }

  // Pay-on-shop money only actually changes hands when the appointment is
  // completed, so the transaction log entry is created here rather than at
  // booking creation time. No-show bookings never collect payment, so they
  // skip this (isNoShow = true).
  if (!isNoShow) {
    await Transaction.findOneAndUpdate(
      { transactionId: `${PAY_ON_SHOP_TXN_PREFIX}${bookingId}` },
      {
        senderEntityId: booking.customerId,
        senderEntityType: 'Customer',
        receiverEntityId: booking.shopId,
        receiverEntityType: 'Client',
        amount: booking.totalPrice,
        type: 'Booking',
        paymentMethod: ENUM_PAYMENT_METHOD.PAY_ON_SHOP,
        transactionId: `${PAY_ON_SHOP_TXN_PREFIX}${bookingId}`,
        status: 'success',
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
  }

  return result;
};

/**
 * Destination charge: completing only changes the status and opens the 48h
 * refund window (end of appointment + 48h); the payout follows automatically
 * after it. A no-show refunds half right away, fee-free for the salon.
 */
const completeDestinationBooking = async (
  bookingId: string,
  opts: { noShow: boolean },
) => {
  const booking = await Booking.findOne({
    _id: bookingId,
    status: ENUM_BOOKING_STATUS.BOOKED,
  });
  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  if (Date.now() < booking.startTime.getTime()) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Cannot complete booking before start time',
    );
  }
  const payment = await ensureBookingPayment(booking._id);
  const refund = opts.noShow
    ? await queueRefund({
        bookingId: booking._id,
        amountCents: lateCancelRefundCents(payment.amountCents),
        reason: BOOKING_REFUND_REASON.NO_SHOW,
        waiveRemainingFee: true,
        initiatedBy: { role: 'system' },
      })
    : null;
  const completed = await Booking.findOneAndUpdate(
    { _id: bookingId, status: ENUM_BOOKING_STATUS.BOOKED },
    {
      $set: {
        status: ENUM_BOOKING_STATUS.COMPLETED,
        slotHeld: false,
        pendingRequest: null,
        ...(opts.noShow ? { isNoShow: true } : {}),
      },
    },
    { new: true, runValidators: true },
  );
  if (!completed) {
    if (refund) await discardQueuedRefund(refund._id);
    throw new AppError(httpStatus.CONFLICT, 'Booking status has changed');
  }
  await scheduleRelease(booking._id, refundWindowEndFor(booking.endTime));
  if (refund) await processRefund(refund._id.toString());
  return completed;
};

/** Older online booking (separate charge): no-show = half refund + half transfer. */
const completeLegacyStripeNoShow = async (bookingId: string) => {
  const booking = await Booking.findOne({
    _id: bookingId,
    status: ENUM_BOOKING_STATUS.BOOKED,
  });
  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  const shop = await Client.findById(booking.shopId).select('stripAccountId');
  if (!shop?.stripAccountId || !booking.paymentIntentId) {
    throw new AppError(
      httpStatus.SERVICE_UNAVAILABLE,
      'Salon Stripe account or booking payment is unavailable for transfer.',
    );
  }
  const chargedCents = await getSucceededChargeInCents(booking.paymentIntentId);
  const refundAmountInCents = lateCancelRefundCents(chargedCents);
  const financialOperation = await claimBookingFinancialOperation({
    bookingId: booking._id,
    type: BOOKING_FINANCIAL_OPERATION_TYPE.COMPLETION,
    sourcePaymentIntentId: booking.paymentIntentId,
    destinationAccountId: shop.stripAccountId,
    refundAmountInCents,
    transferAmountInCents: chargedCents - refundAmountInCents,
    currency: 'eur',
  });
  await Booking.updateOne({ _id: booking._id }, { $set: { isNoShow: true } });
  await processBookingFinancialOperation(financialOperation._id.toString());
  return Booking.findById(booking._id);
};

const completeStripeBooking = async (bookingId: string) => {
  const booking = await Booking.findOne({
    _id: bookingId,
    status: ENUM_BOOKING_STATUS.BOOKED,
  });

  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  if (booking.stripeChargeModel === 'destination') {
    return completeDestinationBooking(bookingId, { noShow: false });
  }
  // Compare current datetime with startTime
  const currentDateTime = new Date();
  if (currentDateTime < booking.startTime) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Cannot complete booking before start time',
    );
  }
  const shop = await Client.findById(booking?.shopId);
  if (!shop) {
    throw new AppError(httpStatus.NOT_FOUND, 'Shop not found', 'SHOP_NOT_FOUND');
  }
  if (!shop.stripAccountId || !booking.paymentIntentId) {
    throw new AppError(
      httpStatus.SERVICE_UNAVAILABLE,
      'Salon Stripe account or booking payment is unavailable for transfer.',
    );
  }
  const chargedCents = await getSucceededChargeInCents(booking.paymentIntentId);
  const { transferAmountInCents } = salonTransferAfterPlatformFee(chargedCents);
  if (transferAmountInCents < 1) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Booking amount is too small to transfer to the salon.',
    );
  }

  const financialOperation = await claimBookingFinancialOperation({
    bookingId: booking._id,
    type: BOOKING_FINANCIAL_OPERATION_TYPE.COMPLETION,
    sourcePaymentIntentId: booking.paymentIntentId,
    destinationAccountId: shop.stripAccountId,
    refundAmountInCents: 0,
    transferAmountInCents,
    currency: 'eur',
  });
  await processBookingFinancialOperation(financialOperation._id.toString());
  const completedBooking = await Booking.findOne({
    _id: bookingId,
    status: ENUM_BOOKING_STATUS.COMPLETED,
  });
  if (!completedBooking) {
    throw new AppError(httpStatus.CONFLICT, 'Booking status has changed');
  }

  return completedBooking;
};

const releaseUnpaidPendingBooking = async (booking: {
  _id: { toString(): string };
  checkoutSessionId?: string;
}) => {
  if (booking.checkoutSessionId) {
    let session = await stripe.checkout.sessions.retrieve(
      booking.checkoutSessionId,
    );
    if (session.payment_status === 'paid') {
      return;
    }
    if (session.status === 'open') {
      try {
        session = await stripe.checkout.sessions.expire(
          booking.checkoutSessionId,
        );
      } catch (error) {
        session = await stripe.checkout.sessions.retrieve(
          booking.checkoutSessionId,
        );
        if (session.payment_status === 'paid') {
          return;
        }
        if (session.status === 'open') {
          throw error;
        }
      }
    }
    if (session.payment_status === 'paid') {
      return;
    }
  }

  await Booking.deleteOne({
    _id: booking._id,
    status: ENUM_BOOKING_STATUS.PENDING,
  });
};

// Unpaid online holds block the staff slot for 5 minutes. Close Checkout
// before deleting the booking so a later payment cannot capture money.
let isReleasingUnpaidBookings = false;
cron.schedule('* * * * *', async () => {
  if (isReleasingUnpaidBookings) {
    return;
  }
  isReleasingUnpaidBookings = true;
  try {
    const holdCutoff = new Date(Date.now() - CHECKOUT_HOLD_MS);
    const staleBookings = await Booking.find({
      status: ENUM_BOOKING_STATUS.PENDING,
      createdAt: { $lte: holdCutoff },
    })
      .select('_id checkoutSessionId')
      .limit(50);

    for (const booking of staleBookings) {
      try {
        await releaseUnpaidPendingBooking(booking);
      } catch (error) {
        console.error(
          `Failed to release unpaid booking ${booking._id}:`,
          error,
        );
      }
    }
  } catch (error) {
    console.error('Error releasing unpaid bookings:', error);
  } finally {
    isReleasingUnpaidBookings = false;
  }
});

// Auto-complete bookings whose appointment time has passed -----------------
// Gives staff a 3 hour grace window to mark a no-show before a booking is
// assumed completed, so past appointments move out of "Upcoming" and the
// customer can leave a review.
const AUTO_COMPLETE_GRACE_PERIOD_MS = 3 * 60 * 60 * 1000;
let isAutoCompletingBookings = false;

cron.schedule('*/15 * * * *', async () => {
  if (isAutoCompletingBookings) {
    console.log('Skipping auto-complete run: previous run still in progress');
    return;
  }
  isAutoCompletingBookings = true;
  try {
    const graceCutoff = new Date(Date.now() - AUTO_COMPLETE_GRACE_PERIOD_MS);
    const overdueBookings = await Booking.find({
      status: ENUM_BOOKING_STATUS.BOOKED,
      endTime: { $lte: graceCutoff },
    });

    for (const booking of overdueBookings) {
      const bookingId = booking._id.toString();
      try {
        if (booking.paymentType === ENUM_PAYMENT_TYPE.ONLINE) {
          await completeStripeBooking(bookingId);
        } else if (booking.paymentType === ENUM_PAYMENT_TYPE.PAY_ON_SHOP) {
          await completePayOnShopBooking(bookingId);
        }
      } catch (error) {
        // Leave status as BOOKED on failure so the next tick retries it.
        console.error(`Auto-complete failed for booking ${bookingId}:`, error);
      }
    }

    if (overdueBookings.length > 0) {
      console.log(`Auto-completed ${overdueBookings.length} overdue bookings`);
    }
  } catch (error) {
    console.error('Error running auto-complete booking cron job:', error);
  } finally {
    isAutoCompletingBookings = false;
  }
});

/**
 * N-02: the salon marks a pay-at-salon booking as cancelled (no money passed
 * through the platform, so nothing is refunded). Allowed until the booking is
 * completed; the customer is informed.
 */
const markPayOnShopBookingCanceled = async (
  userData: JwtPayload,
  bookingId: string,
  reason?: string,
) => {
  if (!mongoose.Types.ObjectId.isValid(bookingId)) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  const booking = await Booking.findOne({
    _id: bookingId,
    shopId: userData.profileId,
  });
  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  if (booking.paymentType !== ENUM_PAYMENT_TYPE.PAY_ON_SHOP) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Only pay-at-salon bookings can be marked as cancelled.',
      'BOOKING_MARK_CANCELED_NOT_ALLOWED',
    );
  }
  const trimmedReason = reason?.trim() || undefined;
  const canceled = await Booking.findOneAndUpdate(
    { _id: bookingId, status: ENUM_BOOKING_STATUS.BOOKED },
    {
      $set: {
        status: ENUM_BOOKING_STATUS.CANCELED,
        slotHeld: false,
        pendingRequest: null,
        canceledBy: 'client',
        canceledAt: new Date(),
        ...(userData.id && mongoose.Types.ObjectId.isValid(userData.id)
          ? { canceledByUserId: userData.id }
          : {}),
        ...(trimmedReason ? { cancelReason: trimmedReason } : {}),
      },
    },
    { new: true },
  );
  if (!canceled) {
    throw new AppError(
      httpStatus.CONFLICT,
      'Only booked appointments can be marked as cancelled.',
      'BOOKING_MARK_CANCELED_NOT_ALLOWED',
    );
  }
  await cancelBookingJobs(canceled._id).catch((error) =>
    console.error('Failed to cancel booking reminders:', error),
  );
  if (booking.pendingRequest) {
    await settleRequestNotification(booking.pendingRequest, undefined, 'expired').catch(
      (error) => console.error('Failed to settle request notification:', error),
    );
  }
  // Q7b: account customers get push + e-mail; walk-ins get the notice on
  // their e-mail if one was captured (no SMS). The app tells the salon when
  // the customer could not be informed.
  let walkInNotified = { email: false };
  if (canceled.customerId) {
    await notifyBookingMarkedCanceled({
      bookingId: canceled._id.toString(),
      reason: trimmedReason,
    }).catch((error) => console.error('Mark-cancelled notification failed:', error));
  } else {
    walkInNotified = await notifyWalkInCanceled({
      bookingId: canceled._id.toString(),
      reason: trimmedReason,
    }).catch((error) => {
      console.error('Walk-in cancellation notice failed:', error);
      return { email: false };
    });
  }
  return { ...canceled.toJSON(), walkInNotified };
};

const BookingService = {
  markPayOnShopBookingCanceled,
  createBooking,
  getCustomerBookings,
  createCancelBookingRequest,
  changeCancelBookingRequestStatus,
  getShopBookings,
  getPayOnShopBookingHistory,
  getSalesAndServiceData,
  markNoShow,
  getSingleBooking,
  markAsComplete,
  respondToPendingRequest,
  withdrawPendingRequest,
};

export default BookingService;
