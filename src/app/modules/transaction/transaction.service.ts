/* eslint-disable @typescript-eslint/no-explicit-any */
import QueryBuilder from '../../builder/QueryBuilder';
import { Types } from 'mongoose';
import {
  PAY_ON_SHOP_TXN_PREFIX,
  PLATFORM_FEE_PERCENT,
} from '../../constant';
import Booking from '../booking/booking.model';
import BookingTransfer, {
  BOOKING_TRANSFER_STATUS,
} from '../booking/bookingTransfer.model';
import BookingPayment, {
  BOOKING_PAYMENT_STATUS,
} from '../booking/bookingPayment.model';
import BookingRefund from '../booking/bookingRefund.model';
import Client from '../client/client.model';
import Customer from '../customer/customer.model';
import Transaction from './transaction.model';

// same share the platform keeps from online bookings (booking.service.ts)

const TYPE_KEYS: Record<string, string> = {
  Booking: 'BOOKING_PAYMENT',
  'Shop Charge': 'ADMIN_FEE_PAYMENT',
  Refund: 'REFUND',
};

const payoutStatusOf = (status?: string) => {
  if (!status) return null;
  if (status === BOOKING_TRANSFER_STATUS.SUCCEEDED) return 'paid';
  if (
    status === BOOKING_TRANSFER_STATUS.FAILED ||
    status === BOOKING_TRANSFER_STATUS.NEEDS_REVIEW
  ) {
    return 'failed';
  }
  if (
    status === BOOKING_TRANSFER_STATUS.REVERSED ||
    status === BOOKING_TRANSFER_STATUS.PARTIALLY_REVERSED
  ) {
    return 'failed';
  }
  return 'pending';
};

/** Destination charges: held (48h refund window) / released / paid out. */
const payoutStatusOfPayment = (status?: string) => {
  if (!status) return null;
  if (status === BOOKING_PAYMENT_STATUS.PAID_OUT) return 'paid';
  if (status === BOOKING_PAYMENT_STATUS.RELEASED) return 'released';
  return 'held';
};

/** Adds typeKey, direction, customerName, paymentMethod, platformFee, payoutStatus and bookingDate. */
const enrichShopTransactions = async (shopId: string, items: any[]) => {
  const rows = items.map((t) => (t?.toObject ? t.toObject() : t));
  // A booking payment row references its booking exactly: pay-on-shop rows use
  // `payonshop-<bookingId>`, online rows the booking's Stripe payment intent
  // (older rows: checkout session id).
  const bookingRows = rows.filter((t) => t.type === 'Booking');
  // refund rows reference the Stripe refund; map them to their booking
  const refundIds = rows
    .filter((t) => t.type === 'Refund' && typeof t.transactionId === 'string')
    .map((t) => t.transactionId);
  const refundRecords: any[] = refundIds.length
    ? await BookingRefund.find({ stripeRefundId: { $in: refundIds } })
        .select('stripeRefundId bookingId reason')
        .lean()
    : [];
  const refundByStripeId = new Map<string, any>(
    refundRecords.map((r) => [r.stripeRefundId, r]),
  );
  const payOnShopBookingId = (t: any): string | null =>
    typeof t.transactionId === 'string' && t.transactionId.startsWith(PAY_ON_SHOP_TXN_PREFIX)
      ? t.transactionId.slice(PAY_ON_SHOP_TXN_PREFIX.length)
      : null;
  const payOnShopIds = bookingRows
    .map(payOnShopBookingId)
    .filter((id): id is string => !!id && Types.ObjectId.isValid(id));
  const stripeIds = bookingRows
    .filter((t) => !payOnShopBookingId(t))
    .map((t) => t.transactionId)
    .filter(Boolean);
  const bookingFields =
    'paymentIntentId checkoutSessionId customerId shopId walkInCustomerName startTime totalPrice paymentType';
  const orFilters: any[] = [];
  if (payOnShopIds.length) orFilters.push({ _id: { $in: payOnShopIds } });
  if (refundRecords.length) {
    orFilters.push({ _id: { $in: refundRecords.map((r) => r.bookingId) } });
  }
  if (stripeIds.length) {
    orFilters.push({ paymentIntentId: { $in: stripeIds } });
    orFilters.push({ checkoutSessionId: { $in: stripeIds } });
  }
  const bookings: any[] = orFilters.length
    ? await Booking.find({ shopId, $or: orFilters }).select(bookingFields).lean()
    : [];
  const bookingById = new Map<string, any>();
  const bookingByStripeId = new Map<string, any>();
  bookings.forEach((b) => {
    bookingById.set(String(b._id), b);
    if (b.paymentIntentId) bookingByStripeId.set(b.paymentIntentId, b);
    if (b.checkoutSessionId) bookingByStripeId.set(b.checkoutSessionId, b);
  });
  const bookingOf = (t: any) => {
    const id = payOnShopBookingId(t);
    return id ? bookingById.get(id) : bookingByStripeId.get(t.transactionId);
  };

  const [customers, transfers, payments] = await Promise.all([
    Customer.find({ _id: { $in: bookings.map((b: any) => b.customerId).filter(Boolean) } })
      .select('firstName lastName')
      .lean(),
    BookingTransfer.find({ bookingId: { $in: bookings.map((b: any) => b._id) } })
      .select('bookingId status amountInCents')
      .lean(),
    BookingPayment.find({ bookingId: { $in: bookings.map((b: any) => b._id) } })
      .select('bookingId status applicationFeeCents releaseAt')
      .lean(),
  ]);
  const paymentByBooking = new Map<string, any>(
    payments.map((p: any) => [String(p.bookingId), p]),
  );
  const customerNameOf = (booking: any) => {
    const customer = customerById.get(String(booking.customerId));
    return (
      [customer?.firstName, customer?.lastName].filter(Boolean).join(' ') ||
      booking.walkInCustomerName ||
      undefined
    );
  };
  const customerById = new Map<string, any>(customers.map((c: any) => [String(c._id), c]));
  const transferByBooking = new Map<string, any>(
    transfers.map((t: any) => [String(t.bookingId), t]),
  );

  return rows.map((t) => {
    const typeKey = TYPE_KEYS[t.type] || 'OTHER';
    const isShopSender = String(t.senderEntityId?._id || t.senderEntityId) === String(shopId);
    const extra: Record<string, unknown> = {
      typeKey,
      direction: typeKey === 'BOOKING_PAYMENT' ? 'in' : isShopSender ? 'out' : 'in',
      paymentMethod: t.paymentMethod === 'stripe' ? 'online' : t.paymentMethod,
    };
    if (typeKey === 'BOOKING_PAYMENT') {
      const booking = bookingOf(t);
      if (booking) {
        const customer = customerById.get(String(booking.customerId));
        extra.customerName =
          [customer?.firstName, customer?.lastName].filter(Boolean).join(' ') ||
          booking.walkInCustomerName ||
          undefined;
        extra.bookingDate = booking.startTime;
        const payment = paymentByBooking.get(String(booking._id));
        if (payOnShopBookingId(t)) {
          // collected on site: free for the salon (B-18), no payout through the platform
          extra.platformFee = 0;
          extra.payoutStatus = null;
        } else if (payment) {
          // destination charge: fee taken at payment, payout after the 48h window
          extra.platformFee = payment.applicationFeeCents / 100;
          extra.payoutStatus = payoutStatusOfPayment(payment.status);
          extra.refundableUntil = payment.releaseAt || null;
        } else {
          const transfer = transferByBooking.get(String(booking._id));
          extra.platformFee = transfer
            ? Math.round(booking.totalPrice * 100 - transfer.amountInCents) / 100
            : Math.round(booking.totalPrice * PLATFORM_FEE_PERCENT) / 100;
          extra.payoutStatus = payoutStatusOf(transfer?.status);
        }
      } else {
        extra.payoutStatus = null;
      }
    } else if (typeKey === 'REFUND') {
      const refund = refundByStripeId.get(t.transactionId);
      const booking = refund ? bookingById.get(String(refund.bookingId)) : undefined;
      if (booking) {
        extra.customerName = customerNameOf(booking);
        extra.bookingDate = booking.startTime;
        extra.refundReason = refund.reason;
      }
      extra.payoutStatus = null;
    } else if (typeKey === 'ADMIN_FEE_PAYMENT') {
      extra.platformFee = t.amount;
      extra.payoutStatus = null;
    }
    return { ...t, ...extra };
  });
};

const getAllTransaction = async (query: Record<string, unknown>) => {
  const transactionQuery = new QueryBuilder(
    Transaction.find()
      .populate({
        path: 'senderEntityId',
        select: 'firstName lastName profile_image shopName shopImages',
      })
      .populate({
        path: 'receiverEntityId',
        select: 'firstName lastName profile_image shopName shopImages',
      }),
    query,
  )
    .search(['name'])
    .filter()
    .sort()
    .paginate()
    .fields();

  const meta = await transactionQuery.countTotal();

  const result = await transactionQuery.modelQuery;

  return {
    meta,
    result,
  };
};

const getClientTransaction = async (
  shopId: string,
  query: Record<string, unknown>,
) => {
  // B-12: completed pay-at-salon bookings are listed only if the salon
  // turned that on in its settings.
  const shop = await Client.findById(shopId)
    .select('showPayOnShopInTransactions')
    .lean<{ showPayOnShopInTransactions?: boolean }>();
  const hidePayOnShop = !shop?.showPayOnShopInTransactions;
  const transactionQuery = new QueryBuilder(
    Transaction.find({
      $or: [{ senderEntityId: shopId }, { receiverEntityId: shopId }],
      ...(hidePayOnShop
        ? { transactionId: { $not: new RegExp(`^${PAY_ON_SHOP_TXN_PREFIX}`) } }
        : {}),
    })
      .populate({
        path: 'senderEntityId',
        select: 'firstName lastName profile_image shopName shopImages',
      })
      .populate({
        path: 'receiverEntityId',
        select: 'firstName lastName profile_image shopName shopImages',
      }),
    query,
  )
    .search(['name'])
    .filter()
    .sort()
    .paginate()
    .fields();

  const meta = await transactionQuery.countTotal();

  const result = await enrichShopTransactions(
    shopId,
    await transactionQuery.modelQuery,
  );

  return {
    meta,
    result,
  };
};

const TransactionService = {
  getAllTransaction,
  getClientTransaction,
};

export default TransactionService;
