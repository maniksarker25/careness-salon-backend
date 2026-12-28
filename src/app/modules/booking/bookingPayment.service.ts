/* eslint-disable no-console */
/**
 * Online booking payments as Stripe destination charges (Build 13, N-01).
 *
 * Money flow
 *   1. Checkout charges the customer on the platform with
 *      `transfer_data.destination` = salon account and an application fee
 *      (platform commission). Stripe moves the money to the salon's connected
 *      account at once; the account runs on a MANUAL payout schedule, so the
 *      money stays there (never in the platform balance).
 *   2. A BookingPayment row tracks it (`held`). When the appointment is done
 *      (or marked no-show) `releaseAt` = end + 48h; on cancellation = now.
 *   3. Until `releaseAt` the salon may refund fully or partly (BookingRefund):
 *      refunds go back against the original charge, reverse the salon's share
 *      and refund the platform fee proportionally.
 *   4. After `releaseAt` the payment is `released`; the payout worker pays out
 *      the account's available balance minus what is still held for open
 *      refund windows. Afterwards there is no in-app refund.
 *
 * Bookings paid before this model (no `stripeChargeModel`) keep the old
 * separate-charge + transfer flow in bookingFinancialOperation.service.ts.
 */
import cron from 'node-cron';
import httpStatus from 'http-status';
import mongoose from 'mongoose';
import Stripe from 'stripe';
import config from '../../config';
import AppError from '../../error/appError';
import {
  LATE_CANCEL_REFUND_PERCENT,
  MIN_PAYOUT_CENTS,
  PLATFORM_FEE_PERCENT,
  REFUND_WINDOW_MS,
} from '../../constant';
import { ENUM_BOOKING_STATUS, ENUM_PAYMENT_METHOD } from '../../utilities/enum';
import Client from '../client/client.model';
import Transaction from '../transaction/transaction.model';
import {
  notifyRefundIssued,
  notifyShopEvent,
} from '../notification/booking.notifications';
import NotificationService from '../notification/notification.services';
import {
  ENUM_NOTIFICATION_TYPE,
  NOTIFICATION_ENTITY,
} from '../notification/notification.enum';
import { USER_ROLE } from '../user/user.constant';
import Booking from './booking.model';
import BookingPayment, {
  BOOKING_PAYMENT_STATUS,
  IBookingPayment,
} from './bookingPayment.model';
import BookingRefund, {
  ACTIVE_REFUND_STATUSES,
  BOOKING_REFUND_REASON,
  BOOKING_REFUND_STATUS,
  BookingRefundReason,
  IBookingRefund,
} from './bookingRefund.model';
import SalonPayout, {
  ISalonPayout,
  SALON_PAYOUT_STATUS,
  SalonPayoutStatus,
} from './salonPayout.model';

const stripe = new Stripe(config.stripe.stripe_secret_key as string);

const MAX_REFUND_ATTEMPTS = 12;
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;
const PROCESSING_TIMEOUT_MS = 10 * 60 * 1000;
// Stripe keeps idempotency keys for 24h; past that a retry could double-pay
const IDEMPOTENCY_WINDOW_MS = 23 * 60 * 60 * 1000;
const LOCK_MS = 60 * 1000;
const PAYOUT_FAILURE_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const BATCH_SIZE = 25;

type PaymentDoc = IBookingPayment & { _id: mongoose.Types.ObjectId };
type RefundDoc = IBookingRefund & { _id: mongoose.Types.ObjectId };
type PayoutDoc = ISalonPayout & { _id: mongoose.Types.ObjectId };
// eslint-disable-next-line no-unused-vars
type LockedPaymentFn<T> = (payment: PaymentDoc) => Promise<T>;

const idOf = (value: unknown): string | undefined =>
  typeof value === 'string'
    ? value
    : value && typeof value === 'object' && 'id' in value
      ? String((value as { id: string }).id)
      : undefined;

const stripeErrorDetails = (error: unknown) => {
  const record =
    typeof error === 'object' && error !== null
      ? (error as Record<string, unknown>)
      : {};
  const message =
    error instanceof Error
      ? error.message
      : typeof record.message === 'string'
        ? record.message
        : 'Unknown Stripe error';
  const statusCode =
    typeof record.statusCode === 'number' ? record.statusCode : undefined;
  const type = typeof record.type === 'string' ? record.type : undefined;
  const code = typeof record.code === 'string' ? record.code : undefined;
  const retryable =
    typeof record.retryable === 'boolean'
      ? record.retryable
      : statusCode === undefined ||
        statusCode === 429 ||
        statusCode >= 500 ||
        type === 'StripeConnectionError' ||
        type === 'StripeAPIError';
  return { message, retryable, code };
};

const nonRetryable = (message: string) =>
  Object.assign(new Error(message), { retryable: false });

const backoffMs = (attempt: number) =>
  Math.min(60_000 * 2 ** Math.max(attempt - 1, 0), MAX_BACKOFF_MS);

// ---------------------------------------------------------------- amounts

export const platformFeeCents = (amountCents: number) =>
  Math.round((amountCents * PLATFORM_FEE_PERCENT) / 100);

/** Customer share of a late cancellation / no-show (salon keeps the rest). */
export const lateCancelRefundCents = (chargedCents: number) =>
  Math.floor((chargedCents * LATE_CANCEL_REFUND_PERCENT) / 100);

export const eurToCents = (amount: number) => Math.round(amount * 100);
const centsToEur = (cents: number) => Math.round(cents) / 100;

// ------------------------------------------------- manual payout schedule

/**
 * Puts the salon's connected account on a manual payout schedule (funds stay
 * on the account until we trigger a payout). Returns whether it is manual now;
 * the result is mirrored in `Client.stripeManualPayouts`, which decides
 * whether new bookings are charged as destination charges.
 */
export const ensureManualPayoutSchedule = async (
  shopId: string,
  accountId?: string,
) => {
  if (!accountId) return false;
  try {
    const account = await stripe.accounts.retrieve(accountId);
    if (account.settings?.payouts?.schedule?.interval !== 'manual') {
      await stripe.accounts.update(accountId, {
        settings: { payouts: { schedule: { interval: 'manual' } } },
      });
    }
    await Client.updateOne({ _id: shopId }, { $set: { stripeManualPayouts: true } });
    return true;
  } catch (error) {
    console.error(
      `Could not set manual payouts for Stripe account ${accountId}:`,
      error,
    );
    await Client.updateOne(
      { _id: shopId },
      { $set: { stripeManualPayouts: false } },
    );
    return false;
  }
};

/** Start-up migration: every connected salon account to manual payouts. */
export const ensureManualPayoutsForAllSalons = async () => {
  const shops = await Client.find({
    stripAccountId: { $exists: true, $nin: [null, ''] },
  })
    .select('_id stripAccountId')
    .lean();
  let manual = 0;
  for (const shop of shops) {
    if (await ensureManualPayoutSchedule(String(shop._id), shop.stripAccountId)) {
      manual += 1;
    }
  }
  console.log(`Manual payout schedule active on ${manual}/${shops.length} salon accounts`);
};

// ------------------------------------------------------- payment ledger

/** When the destination funds become available on the connected account. */
const destinationFundsAvailableOn = async (
  charge: Stripe.Charge,
  accountId: string,
) => {
  try {
    const transferId = idOf(charge.transfer);
    if (!transferId) return undefined;
    const transfer = await stripe.transfers.retrieve(transferId);
    const destinationPaymentId = idOf(transfer.destination_payment);
    if (!destinationPaymentId) return undefined;
    const destinationPayment = await stripe.charges.retrieve(
      destinationPaymentId,
      { expand: ['balance_transaction'] },
      { stripeAccount: accountId },
    );
    const balanceTransaction =
      destinationPayment.balance_transaction as Stripe.BalanceTransaction | null;
    return balanceTransaction?.available_on
      ? new Date(balanceTransaction.available_on * 1000)
      : undefined;
  } catch (error) {
    console.error('Could not read destination funds availability:', error);
    return undefined;
  }
};

/**
 * Creates (idempotently) the ledger row for a paid destination-charge
 * booking. Called from the payment webhook and lazily wherever the row is
 * needed, so a failed webhook step can never lose the record.
 */
export const ensureBookingPayment = async (bookingId: unknown) => {
  const existing = await BookingPayment.findOne({ bookingId });
  if (existing) return existing as PaymentDoc;

  const booking = await Booking.findById(bookingId).select(
    'shopId customerId paymentIntentId stripeChargeModel',
  );
  if (!booking?.paymentIntentId || booking.stripeChargeModel !== 'destination') {
    throw new AppError(
      httpStatus.CONFLICT,
      'Booking has no destination-charge payment.',
      'BOOKING_PAYMENT_MISSING',
    );
  }
  const paymentIntent = await stripe.paymentIntents.retrieve(
    booking.paymentIntentId,
    { expand: ['latest_charge'] },
  );
  const charge = paymentIntent.latest_charge as Stripe.Charge | null;
  const destination = idOf(paymentIntent.transfer_data?.destination);
  if (
    paymentIntent.status !== 'succeeded' ||
    !charge ||
    !destination ||
    paymentIntent.currency !== 'eur'
  ) {
    throw new AppError(
      httpStatus.CONFLICT,
      'Booking payment is not a succeeded EUR destination charge.',
      'BOOKING_PAYMENT_MISSING',
    );
  }
  const fundsAvailableOn = await destinationFundsAvailableOn(charge, destination);
  try {
    return (await BookingPayment.findOneAndUpdate(
      { bookingId: booking._id },
      {
        $setOnInsert: {
          bookingId: booking._id,
          shopId: booking.shopId,
          customerId: booking.customerId || null,
          destinationAccountId: destination,
          paymentIntentId: paymentIntent.id,
          chargeId: charge.id,
          currency: paymentIntent.currency,
          amountCents: paymentIntent.amount_received,
          applicationFeeCents: paymentIntent.application_fee_amount || 0,
          fundsAvailableOn,
          status: BOOKING_PAYMENT_STATUS.HELD,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    )) as PaymentDoc;
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) {
      return (await BookingPayment.findOne({ bookingId: booking._id })) as PaymentDoc;
    }
    throw error;
  }
};

const acquireLock = async (paymentId: mongoose.Types.ObjectId) =>
  BookingPayment.findOneAndUpdate(
    {
      _id: paymentId,
      $or: [{ lockUntil: null }, { lockUntil: { $lte: new Date() } }],
    },
    { $set: { lockUntil: new Date(Date.now() + LOCK_MS) } },
    { new: true },
  );

const releaseLock = (paymentId: mongoose.Types.ObjectId) =>
  BookingPayment.updateOne({ _id: paymentId }, { $set: { lockUntil: null } });

const withPaymentLock = async <T>(
  paymentId: mongoose.Types.ObjectId,
  fn: LockedPaymentFn<T>,
) => {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const locked = await acquireLock(paymentId);
    if (locked) {
      try {
        return await fn(locked as PaymentDoc);
      } finally {
        await releaseLock(paymentId);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
  }
  throw new AppError(
    httpStatus.CONFLICT,
    'The payment is being updated. Please try again in a moment.',
    'BOOKING_PAYMENT_BUSY',
  );
};

/** Sum of refunds that count against the paid amount (cents). */
const activeRefundCents = async (bookingId: mongoose.Types.ObjectId) => {
  const [row] = await BookingRefund.aggregate<{ total: number }>([
    { $match: { bookingId, status: { $in: ACTIVE_REFUND_STATUSES } } },
    { $group: { _id: null, total: { $sum: '$amountCents' } } },
  ]);
  return row?.total || 0;
};

/** Sets when the refund window ends (never moves an earlier end later). */
export const scheduleRelease = async (bookingId: unknown, releaseAt: Date) => {
  await BookingPayment.updateOne(
    {
      bookingId,
      status: BOOKING_PAYMENT_STATUS.HELD,
      $or: [{ releaseAt: null }, { releaseAt: { $gt: releaseAt } }],
    },
    { $set: { releaseAt } },
  );
};

export const refundWindowEndFor = (endTime: Date) =>
  new Date(new Date(endTime).getTime() + REFUND_WINDOW_MS);

// ---------------------------------------------------------------- refunds

/**
 * Reserves a refund under the payment lock: the sum of all active refunds can
 * never exceed the paid amount. `salonWindow` additionally requires the 48h
 * refund window to be open (salon-initiated refunds).
 */
export const queueRefund = async (input: {
  bookingId: unknown;
  amountCents: number;
  reason: BookingRefundReason;
  waiveRemainingFee: boolean;
  initiatedBy: IBookingRefund['initiatedBy'];
  note?: string;
  salonWindow?: boolean;
}) => {
  if (!Number.isInteger(input.amountCents) || input.amountCents < 1) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'The refund amount must be at least 0.01 EUR.',
      'REFUND_INVALID_AMOUNT',
    );
  }
  const payment = await ensureBookingPayment(input.bookingId);
  return withPaymentLock(payment._id, async (locked) => {
    if (locked.status !== BOOKING_PAYMENT_STATUS.HELD) {
      throw new AppError(
        httpStatus.CONFLICT,
        'The refund period has ended; the amount has been released to the salon.',
        'REFUND_WINDOW_CLOSED',
      );
    }
    if (input.salonWindow) {
      if (!locked.releaseAt || locked.releaseAt.getTime() <= Date.now()) {
        throw new AppError(
          httpStatus.CONFLICT,
          'Refunds are only possible within 48 hours after the appointment.',
          'REFUND_WINDOW_CLOSED',
        );
      }
      if (locked.disputeStatus === 'open') {
        throw new AppError(
          httpStatus.CONFLICT,
          'The payment is disputed by the customer; it cannot be refunded in the app.',
          'REFUND_DISPUTE_OPEN',
        );
      }
    }
    const alreadyRefunded = await activeRefundCents(locked.bookingId);
    const remaining = locked.amountCents - alreadyRefunded;
    if (input.amountCents > remaining) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        `The refund exceeds the refundable amount (${centsToEur(remaining).toFixed(2)} EUR).`,
        'REFUND_EXCEEDS_REMAINING',
      );
    }
    return (await BookingRefund.create({
      bookingId: locked.bookingId,
      bookingPaymentId: locked._id,
      paymentIntentId: locked.paymentIntentId,
      amountCents: input.amountCents,
      currency: locked.currency,
      reason: input.reason,
      note: input.note,
      waiveRemainingFee: input.waiveRemainingFee,
      initiatedBy: input.initiatedBy,
      status: BOOKING_REFUND_STATUS.PENDING,
    })) as RefundDoc;
  });
};

/** Drops a refund that never reached Stripe (e.g. its cancellation failed). */
export const discardQueuedRefund = (refundId: mongoose.Types.ObjectId) =>
  BookingRefund.deleteOne({
    _id: refundId,
    status: BOOKING_REFUND_STATUS.PENDING,
    attemptCount: 0,
  });

const notifyRefundProblem = async (refund: RefundDoc, message: string) => {
  const booking = await Booking.findById(refund.bookingId).select('shopId');
  if (!booking) return false;
  let ok = true;
  try {
    await notifyShopEvent({
      type: 'PAYMENT_ATTENTION',
      shopId: booking.shopId.toString(),
      entity: NOTIFICATION_ENTITY.PAYMENT,
      bookingId: refund.bookingId.toString(),
      dedupeKey: `booking-refund-v2-problem-${refund._id.toString()}-shop`,
      meta: { bookingRefundId: refund._id.toString() },
    });
  } catch (error) {
    ok = false;
    console.error('Refund problem notification (salon) failed:', error);
  }
  try {
    await NotificationService.sendNotification({
      receiver: USER_ROLE.admin,
      title: 'Booking refund requires attention',
      message,
      type: ENUM_NOTIFICATION_TYPE.REFUND_FAILED,
      entity: NOTIFICATION_ENTITY.PAYMENT,
      entityId: refund.bookingId,
      bookingId: refund.bookingId,
      dedupeKey: `booking-refund-v2-problem-${refund._id.toString()}-admin`,
      meta: { bookingRefundId: refund._id.toString() },
    });
  } catch (error) {
    ok = false;
    console.error('Refund problem notification (admin) failed:', error);
  }
  return ok;
};

const markRefundForReview = async (refund: RefundDoc, message: string) => {
  const updated = await BookingRefund.findOneAndUpdate(
    { _id: refund._id, status: BOOKING_REFUND_STATUS.PROCESSING },
    {
      $set: { status: BOOKING_REFUND_STATUS.NEEDS_REVIEW, lastError: message },
      $unset: { processingStartedAt: 1 },
    },
    { new: true },
  );
  if (updated && (await notifyRefundProblem(updated as RefundDoc, message))) {
    await BookingRefund.updateOne(
      { _id: refund._id },
      { $set: { failureAlertSentAt: new Date() } },
    );
  }
};

/** Transaction log row + customer notice once a refund went through. */
const afterRefundSucceeded = async (refund: RefundDoc) => {
  const booking = await Booking.findById(refund.bookingId).select('shopId customerId');
  if (!booking) return;
  try {
    await Transaction.findOneAndUpdate(
      { transactionId: refund.stripeRefundId },
      {
        $setOnInsert: {
          senderEntityId: booking.shopId,
          senderEntityType: 'Client',
          receiverEntityId: booking.customerId,
          receiverEntityType: 'Customer',
          amount: centsToEur(refund.amountCents),
          type: 'Refund',
          paymentMethod: ENUM_PAYMENT_METHOD.STRIPE,
          transactionId: refund.stripeRefundId,
          status: 'success',
        },
      },
      { upsert: true, setDefaultsOnInsert: true },
    );
  } catch (error) {
    console.error('Refund transaction log entry failed:', error);
  }
  try {
    await notifyRefundIssued({
      bookingId: refund.bookingId.toString(),
      amount: centsToEur(refund.amountCents),
      refundId: refund._id.toString(),
    });
  } catch (error) {
    console.error('Refund notification failed:', error);
  }
};

/**
 * Platform fee still kept on the charge (cents), with its id. Right after a
 * payment Stripe may not have created the fee object yet (`pending`): then
 * the ledger amount is the whole fee.
 */
const remainingApplicationFee = async (payment: {
  chargeId: string;
  applicationFeeCents: number;
}) => {
  const charge = await stripe.charges.retrieve(payment.chargeId, {
    expand: ['application_fee'],
  });
  const fee = charge.application_fee as Stripe.ApplicationFee | null;
  if (!fee) {
    return {
      feeId: undefined,
      remaining: payment.applicationFeeCents,
      pending: payment.applicationFeeCents > 0,
    };
  }
  return { feeId: fee.id, remaining: fee.amount - fee.amount_refunded, pending: false };
};

/**
 * Executes one queued refund against Stripe. Idempotent: an existing Stripe
 * refund carrying this row's id is adopted instead of creating another one.
 */
export const processRefund = async (refundId: string) => {
  const now = new Date();
  const refund = (await BookingRefund.findOneAndUpdate(
    {
      _id: refundId,
      $or: [
        { status: BOOKING_REFUND_STATUS.PENDING, nextAttemptAt: { $lte: now } },
        {
          status: BOOKING_REFUND_STATUS.PROCESSING,
          processingStartedAt: { $lte: new Date(now.getTime() - PROCESSING_TIMEOUT_MS) },
        },
      ],
    },
    {
      $set: { status: BOOKING_REFUND_STATUS.PROCESSING, processingStartedAt: now },
      $inc: { attemptCount: 1 },
    },
    { new: true },
  )) as RefundDoc | null;
  if (!refund) return;

  try {
    const payment = await BookingPayment.findById(refund.bookingPaymentId);
    if (!payment) throw nonRetryable('Booking payment record is missing');

    let stripeRefund: Stripe.Refund | undefined;
    if (refund.stripeRefundId) {
      stripeRefund = await stripe.refunds.retrieve(refund.stripeRefundId);
    } else {
      const existing = await stripe.refunds.list({
        payment_intent: refund.paymentIntentId,
        limit: 100,
      });
      stripeRefund = existing.data.find(
        (candidate) => candidate.metadata?.bookingRefundId === refund._id.toString(),
      );
    }

    if (!stripeRefund) {
      if (
        refund.firstAttemptAt &&
        now.getTime() - refund.firstAttemptAt.getTime() > IDEMPOTENCY_WINDOW_MS
      ) {
        await markRefundForReview(
          refund,
          'No matching Stripe refund was found after the idempotency window; check Stripe before retrying.',
        );
        return;
      }
      if (!refund.firstAttemptAt) {
        await BookingRefund.updateOne(
          { _id: refund._id, firstAttemptAt: { $exists: false } },
          { $set: { firstAttemptAt: now } },
        );
      }
      // proportional fee refund only while some fee is left (a waived fee
      // would make Stripe reject `refund_application_fee`). When the whole
      // rest of the fee is waived below, skip it: Stripe applies the
      // proportional part asynchronously and the two would overlap.
      const { remaining: feeLeft } = await remainingApplicationFee(payment);
      const proportionalFee = feeLeft > 0 && !refund.waiveRemainingFee;
      stripeRefund = await stripe.refunds.create(
        {
          payment_intent: refund.paymentIntentId,
          amount: refund.amountCents,
          reverse_transfer: true,
          refund_application_fee: proportionalFee,
          metadata: {
            bookingId: refund.bookingId.toString(),
            bookingRefundId: refund._id.toString(),
            reason: refund.reason,
          },
        },
        { idempotencyKey: `booking-refund-v2-${refund._id.toString()}` },
      );
    }

    if (stripeRefund.amount !== refund.amountCents) {
      await markRefundForReview(refund, 'Stripe refund amount does not match the recorded refund.');
      return;
    }
    if (stripeRefund.status === 'failed' || stripeRefund.status === 'canceled') {
      await BookingRefund.updateOne(
        { _id: refund._id },
        { $set: { stripeRefundId: stripeRefund.id } },
      );
      await markRefundForReview(refund, `Stripe refund is ${stripeRefund.status}.`);
      return;
    }
    await BookingRefund.updateOne(
      { _id: refund._id },
      { $set: { stripeRefundId: stripeRefund.id } },
    );

    if (refund.waiveRemainingFee && !refund.feeWaived) {
      const { feeId, remaining, pending } = await remainingApplicationFee(payment);
      if (pending) {
        // the refund itself is done; the fee object appears shortly — retry
        throw Object.assign(new Error('Application fee not created yet'), {
          retryable: true,
        });
      }
      if (feeId && remaining > 0) {
        await stripe.applicationFees.createRefund(
          feeId,
          {
            amount: remaining,
            metadata: {
              bookingId: refund.bookingId.toString(),
              bookingRefundId: refund._id.toString(),
            },
          },
          { idempotencyKey: `booking-fee-waive-${refund._id.toString()}-${remaining}` },
        );
      }
      await BookingRefund.updateOne({ _id: refund._id }, { $set: { feeWaived: true } });
    }

    // `pending` card refunds are committed (the salon share is already
    // reversed); a later failure arrives as a webhook and goes to review.
    const succeeded = (await BookingRefund.findOneAndUpdate(
      { _id: refund._id, status: BOOKING_REFUND_STATUS.PROCESSING },
      {
        $set: { status: BOOKING_REFUND_STATUS.SUCCEEDED, succeededAt: new Date() },
        $unset: { processingStartedAt: 1, lastError: 1 },
      },
      { new: true },
    )) as RefundDoc | null;
    if (succeeded) await afterRefundSucceeded(succeeded);
  } catch (error) {
    const { message, retryable } = stripeErrorDetails(error);
    console.error(`Booking refund ${refund._id} failed:`, error);
    const canRetry = retryable && refund.attemptCount < MAX_REFUND_ATTEMPTS;
    const updated = (await BookingRefund.findOneAndUpdate(
      { _id: refund._id, status: BOOKING_REFUND_STATUS.PROCESSING },
      {
        $set: {
          status: canRetry ? BOOKING_REFUND_STATUS.PENDING : BOOKING_REFUND_STATUS.FAILED,
          nextAttemptAt: new Date(Date.now() + backoffMs(refund.attemptCount)),
          lastError: message,
        },
        $unset: { processingStartedAt: 1 },
      },
      { new: true },
    )) as RefundDoc | null;
    if (updated && !canRetry && (await notifyRefundProblem(updated, message))) {
      await BookingRefund.updateOne(
        { _id: updated._id },
        { $set: { failureAlertSentAt: new Date() } },
      );
    }
  }
};

// ---------------------------------------------------------------- release

/**
 * Amount the salon keeps from a destination charge, in the charge currency
 * (EUR cents): charged − refunded − platform fee still kept. Computed from
 * the charge, not the transfer, so it stays right if the platform settles in
 * another currency.
 */
const salonNetCents = async (chargeId: string) => {
  const charge = await stripe.charges.retrieve(chargeId, {
    expand: ['application_fee'],
  });
  const fee = charge.application_fee as Stripe.ApplicationFee | null;
  const feeKept = fee ? fee.amount - fee.amount_refunded : 0;
  return Math.max(0, charge.amount - charge.amount_refunded - feeKept);
};

/** Fills in when held funds become available (unknown right after payment). */
const backfillFundsAvailability = async () => {
  const missing = await BookingPayment.find({
    status: BOOKING_PAYMENT_STATUS.HELD,
    fundsAvailableOn: { $exists: false },
  })
    .limit(20)
    .select('_id chargeId destinationAccountId');
  for (const payment of missing) {
    try {
      const charge = await stripe.charges.retrieve(payment.chargeId);
      const availableOn = await destinationFundsAvailableOn(
        charge,
        payment.destinationAccountId,
      );
      if (availableOn) {
        await BookingPayment.updateOne(
          { _id: payment._id },
          { $set: { fundsAvailableOn: availableOn } },
        );
      }
    } catch (error) {
      console.error(`Funds availability backfill failed for ${payment._id}:`, error);
    }
  }
};

const releasePayment = async (paymentId: mongoose.Types.ObjectId) => {
  const locked = await acquireLock(paymentId);
  if (!locked) return;
  try {
    if (
      locked.status !== BOOKING_PAYMENT_STATUS.HELD ||
      !locked.releaseAt ||
      locked.releaseAt.getTime() > Date.now() ||
      locked.needsReview ||
      locked.disputeStatus === 'open'
    ) {
      return;
    }
    const unsettled = await BookingRefund.exists({
      bookingId: locked.bookingId,
      status: {
        $in: [
          BOOKING_REFUND_STATUS.PENDING,
          BOOKING_REFUND_STATUS.PROCESSING,
          BOOKING_REFUND_STATUS.NEEDS_REVIEW,
        ],
      },
    });
    if (unsettled) return;
    const netCents = await salonNetCents(locked.chargeId);
    await BookingPayment.updateOne(
      { _id: locked._id, status: BOOKING_PAYMENT_STATUS.HELD },
      {
        $set: {
          status: BOOKING_PAYMENT_STATUS.RELEASED,
          releasedAt: new Date(),
          netCents,
        },
      },
    );
  } catch (error) {
    console.error(`Releasing booking payment ${paymentId} failed:`, error);
  } finally {
    await releaseLock(paymentId);
  }
};

const runDueReleases = async () => {
  const due = await BookingPayment.find({
    status: BOOKING_PAYMENT_STATUS.HELD,
    releaseAt: { $ne: null, $lte: new Date() },
    needsReview: { $ne: true },
    disputeStatus: { $ne: 'open' },
  })
    .sort({ releaseAt: 1 })
    .limit(100)
    .select('_id');
  for (const payment of due) {
    await releasePayment(payment._id);
  }
};

// ---------------------------------------------------------------- payouts

/**
 * Money on the account that still belongs to open refund windows (cents).
 * Conservative: the full not-yet-refunded charge is reserved (the fee part
 * is ignored), so held money can never be paid out. Funds Stripe has not made
 * available yet are not in the available balance and are skipped.
 */
const heldReserveCents = async (accountId: string) => {
  const held = await BookingPayment.find({
    destinationAccountId: accountId,
    status: BOOKING_PAYMENT_STATUS.HELD,
  })
    .select('bookingId amountCents fundsAvailableOn')
    .lean();
  if (!held.length) return 0;
  const refunded = await BookingRefund.aggregate<{ _id: mongoose.Types.ObjectId; total: number }>([
    {
      $match: {
        bookingId: { $in: held.map((p) => p.bookingId) },
        status: BOOKING_REFUND_STATUS.SUCCEEDED,
      },
    },
    { $group: { _id: '$bookingId', total: { $sum: '$amountCents' } } },
  ]);
  const refundedBy = new Map(refunded.map((r) => [String(r._id), r.total]));
  const now = Date.now();
  return held.reduce((sum, payment) => {
    if (payment.fundsAvailableOn && payment.fundsAvailableOn.getTime() > now) {
      return sum;
    }
    const left = payment.amountCents - (refundedBy.get(String(payment.bookingId)) || 0);
    return sum + Math.max(0, left);
  }, 0);
};

const PAYOUT_STATUS_MAP: Record<string, SalonPayoutStatus> = {
  pending: SALON_PAYOUT_STATUS.PENDING,
  in_transit: SALON_PAYOUT_STATUS.IN_TRANSIT,
  paid: SALON_PAYOUT_STATUS.PAID,
  failed: SALON_PAYOUT_STATUS.FAILED,
  canceled: SALON_PAYOUT_STATUS.CANCELED,
};

const notifyPayoutProblem = async (payout: PayoutDoc, message: string) => {
  try {
    await NotificationService.sendNotification({
      receiver: USER_ROLE.admin,
      title: 'Salon payout requires attention',
      message,
      type: ENUM_NOTIFICATION_TYPE.PAYOUT_FAILED,
      entity: NOTIFICATION_ENTITY.PAYMENT,
      entityId: payout.shopId,
      dedupeKey: `salon-payout-problem-${payout._id.toString()}`,
      meta: { salonPayoutId: payout._id.toString() },
    });
  } catch (error) {
    console.error('Payout problem notification failed:', error);
  }
};

const submitPayout = async (payout: PayoutDoc) => {
  const createdAt = payout.createdAt ? payout.createdAt.getTime() : Date.now();
  if (Date.now() - createdAt > IDEMPOTENCY_WINDOW_MS) {
    const message =
      'A payout could not be confirmed within 23 hours; check the Stripe account before retrying.';
    await SalonPayout.updateOne(
      { _id: payout._id, status: SALON_PAYOUT_STATUS.CREATING },
      { $set: { status: SALON_PAYOUT_STATUS.NEEDS_REVIEW, lastError: message } },
    );
    await notifyPayoutProblem(payout, message);
    return;
  }
  try {
    const stripePayout = await stripe.payouts.create(
      {
        amount: payout.amountCents,
        currency: payout.currency,
        metadata: {
          salonPayoutId: payout._id.toString(),
          shopId: payout.shopId.toString(),
        },
      },
      {
        stripeAccount: payout.accountId,
        idempotencyKey: `salon-payout-${payout._id.toString()}`,
      },
    );
    await SalonPayout.updateOne(
      { _id: payout._id, status: SALON_PAYOUT_STATUS.CREATING },
      {
        $set: {
          status: PAYOUT_STATUS_MAP[stripePayout.status] || SALON_PAYOUT_STATUS.PENDING,
          stripePayoutId: stripePayout.id,
          arrivalDate: stripePayout.arrival_date
            ? new Date(stripePayout.arrival_date * 1000)
            : undefined,
        },
        $unset: { lastError: 1 },
      },
    );
    if (payout.bookingIds.length) {
      await BookingPayment.updateMany(
        {
          bookingId: { $in: payout.bookingIds },
          status: BOOKING_PAYMENT_STATUS.RELEASED,
          payoutId: null,
        },
        { $set: { status: BOOKING_PAYMENT_STATUS.PAID_OUT, payoutId: payout._id } },
      );
    }
  } catch (error) {
    const { message, retryable } = stripeErrorDetails(error);
    console.error(`Salon payout ${payout._id} failed:`, error);
    if (retryable) {
      // stays `creating`: the next run retries with the same idempotency key
      await SalonPayout.updateOne({ _id: payout._id }, { $set: { lastError: message } });
      return;
    }
    await SalonPayout.updateOne(
      { _id: payout._id, status: SALON_PAYOUT_STATUS.CREATING },
      { $set: { status: SALON_PAYOUT_STATUS.FAILED, lastError: message } },
    );
    await notifyPayoutProblem(payout, `Salon payout could not be created: ${message}`);
  }
};

/** Pays out what the salon may receive now: available balance − held reserve. */
export const payoutSalon = async (shop: { _id: unknown; stripAccountId?: string }) => {
  const accountId = shop.stripAccountId;
  if (!accountId) return;

  const creating = await SalonPayout.findOne({
    accountId,
    status: SALON_PAYOUT_STATUS.CREATING,
  });
  if (creating) {
    await submitPayout(creating as PayoutDoc);
    return;
  }
  const recentFailure = await SalonPayout.exists({
    accountId,
    status: { $in: [SALON_PAYOUT_STATUS.FAILED, SALON_PAYOUT_STATUS.NEEDS_REVIEW] },
    updatedAt: { $gt: new Date(Date.now() - PAYOUT_FAILURE_COOLDOWN_MS) },
  });
  if (recentFailure) return;

  const account = await stripe.accounts.retrieve(accountId);
  if (!account.payouts_enabled) return;
  if (account.settings?.payouts?.schedule?.interval !== 'manual') return;

  const balance = await stripe.balance.retrieve({ stripeAccount: accountId });
  const available = balance.available.find((b) => b.currency === 'eur')?.amount || 0;
  const amount = available - (await heldReserveCents(accountId));
  if (amount < MIN_PAYOUT_CENTS) return;

  const released = await BookingPayment.find({
    destinationAccountId: accountId,
    status: BOOKING_PAYMENT_STATUS.RELEASED,
    payoutId: null,
  })
    .select('bookingId')
    .lean();

  let payout: PayoutDoc;
  try {
    payout = (await SalonPayout.create({
      shopId: shop._id,
      accountId,
      amountCents: amount,
      currency: 'eur',
      status: SALON_PAYOUT_STATUS.CREATING,
      bookingIds: released.map((p) => p.bookingId),
    })) as PayoutDoc;
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) return; // another run is on it
    throw error;
  }
  await submitPayout(payout);
};

const runSalonPayouts = async () => {
  await backfillFundsAvailability();
  const shops = await Client.find({
    stripeManualPayouts: true,
    stripAccountId: { $exists: true, $nin: [null, ''] },
  })
    .select('_id stripAccountId')
    .lean();
  for (const shop of shops) {
    try {
      await payoutSalon(shop);
    } catch (error) {
      console.error(`Payout run failed for salon ${shop._id}:`, error);
    }
  }
};

/** Connected-account webhook: keep SalonPayout in step with Stripe. */
export const syncPayoutFromStripe = async (stripePayout: Stripe.Payout) => {
  const salonPayoutId = stripePayout.metadata?.salonPayoutId;
  const filter =
    salonPayoutId && mongoose.Types.ObjectId.isValid(salonPayoutId)
      ? { _id: salonPayoutId }
      : { stripePayoutId: stripePayout.id };
  const status = PAYOUT_STATUS_MAP[stripePayout.status];
  if (!status) return;
  const payout = await SalonPayout.findOneAndUpdate(
    filter,
    {
      $set: {
        status,
        stripePayoutId: stripePayout.id,
        failureCode: stripePayout.failure_code || undefined,
        failureMessage: stripePayout.failure_message || undefined,
        arrivalDate: stripePayout.arrival_date
          ? new Date(stripePayout.arrival_date * 1000)
          : undefined,
      },
    },
    { new: true },
  );
  if (
    payout &&
    (status === SALON_PAYOUT_STATUS.FAILED || status === SALON_PAYOUT_STATUS.CANCELED)
  ) {
    // the money went back to the account balance: pay it again next time
    await BookingPayment.updateMany(
      { payoutId: payout._id, status: BOOKING_PAYMENT_STATUS.PAID_OUT },
      { $set: { status: BOOKING_PAYMENT_STATUS.RELEASED, payoutId: null } },
    );
  }
};

// ------------------------------------------------------- webhook helpers

export const markPaymentDispute = async (
  paymentIntentId: string,
  disputeStatus: 'open' | 'won' | 'lost',
) => {
  const payment = await BookingPayment.findOneAndUpdate(
    { paymentIntentId },
    {
      $set: {
        disputeStatus,
        // a lost dispute took the money from the platform: an admin decides
        // what happens with the salon share before anything is paid out
        ...(disputeStatus === 'lost'
          ? { needsReview: true, reviewReason: 'Dispute lost' }
          : {}),
      },
    },
    { new: true },
  );
  return payment?.bookingId;
};

/**
 * A refund was made outside the app (Stripe Dashboard): stop the release and
 * ask an admin to reconcile. Returns the booking id when flagged.
 */
export const flagUnknownRefunds = async (
  paymentIntentId: string,
  refunds: Stripe.Refund[],
) => {
  const payment = await BookingPayment.findOne({ paymentIntentId });
  if (!payment) return undefined;
  const unknown = refunds.filter(
    (refund) => !refund.metadata?.bookingRefundId && refund.status !== 'failed',
  );
  if (!unknown.length) return undefined;
  await BookingPayment.updateOne(
    { _id: payment._id },
    {
      $set: {
        needsReview: true,
        reviewReason: `Refund made outside the app: ${unknown.map((r) => r.id).join(', ')}`,
      },
    },
  );
  return payment.bookingId;
};

/** A Stripe refund failed after it was accepted (rare): send to review. */
export const markRefundFailedFromStripe = async (stripeRefund: Stripe.Refund) => {
  if (stripeRefund.status !== 'failed' && stripeRefund.status !== 'canceled') return;
  const refund = (await BookingRefund.findOneAndUpdate(
    {
      $or: [
        { stripeRefundId: stripeRefund.id },
        ...(stripeRefund.metadata?.bookingRefundId &&
        mongoose.Types.ObjectId.isValid(stripeRefund.metadata.bookingRefundId)
          ? [{ _id: stripeRefund.metadata.bookingRefundId }]
          : []),
      ],
      status: { $ne: BOOKING_REFUND_STATUS.NEEDS_REVIEW },
    },
    {
      $set: {
        status: BOOKING_REFUND_STATUS.NEEDS_REVIEW,
        lastError: `Stripe reported the refund as ${stripeRefund.status} (${stripeRefund.failure_reason || 'no reason'}).`,
      },
    },
    { new: true },
  )) as RefundDoc | null;
  if (refund) {
    await notifyRefundProblem(
      refund,
      'A booking refund failed at the bank after it was accepted. The salon share was already reversed; please reconcile in Stripe.',
    );
  }
};

// ------------------------------------------------------------- salon API

/** Payment block returned with a booking (apps). */
export const paymentSummaryFor = async (booking: {
  _id: unknown;
  paymentType?: string;
  stripeChargeModel?: string;
  status?: string;
  totalPrice?: number;
}) => {
  if (booking.paymentType !== 'online') return null;
  if (booking.stripeChargeModel !== 'destination') {
    return { chargeModel: 'legacy', canRefund: false, refunds: [] };
  }
  const payment = await BookingPayment.findOne({ bookingId: booking._id }).lean();
  if (!payment) {
    return { chargeModel: 'destination', canRefund: false, refunds: [] };
  }
  const refunds = await BookingRefund.find({ bookingId: booking._id })
    .sort({ createdAt: 1 })
    .select('amountCents reason note status initiatedBy.role createdAt succeededAt')
    .lean();
  const activeCents = refunds
    .filter((r) => ACTIVE_REFUND_STATUSES.includes(r.status))
    .reduce((sum, r) => sum + r.amountCents, 0);
  const refundedCents = refunds
    .filter((r) => r.status === BOOKING_REFUND_STATUS.SUCCEEDED)
    .reduce((sum, r) => sum + r.amountCents, 0);
  const windowOpen =
    payment.status === BOOKING_PAYMENT_STATUS.HELD &&
    !!payment.releaseAt &&
    payment.releaseAt.getTime() > Date.now();
  const refundableCents = Math.max(0, payment.amountCents - activeCents);
  return {
    chargeModel: 'destination',
    amount: centsToEur(payment.amountCents),
    refundedAmount: centsToEur(refundedCents),
    pendingRefundAmount: centsToEur(activeCents - refundedCents),
    refundableAmount: centsToEur(refundableCents),
    refundableUntil: payment.releaseAt || null,
    canRefund:
      windowOpen &&
      booking.status === ENUM_BOOKING_STATUS.COMPLETED &&
      payment.disputeStatus !== 'open' &&
      refundableCents > 0,
    payoutStatus: payment.status,
    refunds: refunds.map((r) => ({
      id: r._id,
      amount: centsToEur(r.amountCents),
      reason: r.reason,
      note: r.note,
      status: r.status,
      initiatedBy: r.initiatedBy?.role,
      createdAt: r.createdAt,
    })),
  };
};

/** N-01: salon refunds a completed online booking within the 48h window. */
export const createSalonRefund = async (
  user: { id?: string; profileId?: unknown },
  bookingId: string,
  input: { amount: number; note?: string },
) => {
  if (!mongoose.Types.ObjectId.isValid(bookingId)) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Invalid booking ID', 'BOOKING_NOT_FOUND');
  }
  const booking = await Booking.findOne({ _id: bookingId, shopId: user.profileId });
  if (!booking) {
    throw new AppError(httpStatus.NOT_FOUND, 'Booking not found', 'BOOKING_NOT_FOUND');
  }
  if (booking.paymentType !== 'online') {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Pay-at-salon bookings cannot be refunded in the app.',
      'REFUND_NOT_AVAILABLE',
    );
  }
  if (booking.stripeChargeModel !== 'destination') {
    throw new AppError(
      httpStatus.CONFLICT,
      'This booking was paid before in-app refunds were available. Please contact support.',
      'REFUND_NOT_AVAILABLE',
    );
  }
  if (booking.status !== ENUM_BOOKING_STATUS.COMPLETED) {
    throw new AppError(
      httpStatus.CONFLICT,
      'Refunds are possible after the appointment, once it is marked as done.',
      'REFUND_NOT_COMPLETED',
    );
  }
  const refund = await queueRefund({
    bookingId: booking._id,
    amountCents: eurToCents(input.amount),
    reason: BOOKING_REFUND_REASON.SALON_REFUND,
    waiveRemainingFee: false,
    initiatedBy: {
      role: 'client',
      userId:
        user.id && mongoose.Types.ObjectId.isValid(user.id)
          ? new mongoose.Types.ObjectId(user.id)
          : undefined,
    },
    note: input.note,
    salonWindow: true,
  });
  await processRefund(refund._id.toString());
  return paymentSummaryFor(booking);
};

// ----------------------------------------------------------------- workers

const runPendingRefunds = async () => {
  const now = new Date();
  const due = await BookingRefund.find({
    $or: [
      { status: BOOKING_REFUND_STATUS.PENDING, nextAttemptAt: { $lte: now } },
      {
        status: BOOKING_REFUND_STATUS.PROCESSING,
        processingStartedAt: { $lte: new Date(now.getTime() - PROCESSING_TIMEOUT_MS) },
      },
    ],
  })
    .sort({ nextAttemptAt: 1 })
    .limit(BATCH_SIZE)
    .select('_id');
  for (const refund of due) {
    await processRefund(refund._id.toString());
  }
};

const runningJobs = new Set<string>();
const schedule = (expression: string, name: string, job: () => Promise<void>) =>
  cron.schedule(expression, async () => {
    if (runningJobs.has(name)) return;
    runningJobs.add(name);
    try {
      await job();
    } catch (error) {
      console.error(`${name} worker failed:`, error);
    } finally {
      runningJobs.delete(name);
    }
  });

schedule('*/2 * * * *', 'booking-refund', runPendingRefunds);
schedule('*/5 * * * *', 'booking-payment-release', runDueReleases);
schedule('7,37 * * * *', 'salon-payout', runSalonPayouts);

// exported for tests / admin tooling
export const workers = { runPendingRefunds, runDueReleases, runSalonPayouts };
