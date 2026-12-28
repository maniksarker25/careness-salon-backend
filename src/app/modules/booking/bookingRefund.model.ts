import { model, Schema, Types } from 'mongoose';

/**
 * One refund of a destination-charge booking payment: queue entry and audit
 * log (who refunded, when, how much, why). Refunds always go back against the
 * original payment; the salon's share is reversed and the platform fee is
 * refunded proportionally (Stripe `reverse_transfer` + `refund_application_fee`).
 */
export const BOOKING_REFUND_STATUS = {
  PENDING: 'pending',
  PROCESSING: 'processing',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  NEEDS_REVIEW: 'needs_review',
} as const;

export const BOOKING_REFUND_REASON = {
  SALON_REFUND: 'salon_refund',
  CUSTOMER_CANCELLATION: 'customer_cancellation',
  SALON_CANCELLATION: 'salon_cancellation',
  LATE_CANCELLATION: 'late_cancellation',
  NO_SHOW: 'no_show',
  UNCLAIMED_PAYMENT: 'unclaimed_payment',
} as const;

export type BookingRefundStatus =
  (typeof BOOKING_REFUND_STATUS)[keyof typeof BOOKING_REFUND_STATUS];
export type BookingRefundReason =
  (typeof BOOKING_REFUND_REASON)[keyof typeof BOOKING_REFUND_REASON];

// statuses whose amount counts against the refundable amount
export const ACTIVE_REFUND_STATUSES: BookingRefundStatus[] = [
  BOOKING_REFUND_STATUS.PENDING,
  BOOKING_REFUND_STATUS.PROCESSING,
  BOOKING_REFUND_STATUS.SUCCEEDED,
  BOOKING_REFUND_STATUS.NEEDS_REVIEW,
];

export interface IBookingRefund {
  bookingId: Types.ObjectId;
  bookingPaymentId: Types.ObjectId;
  paymentIntentId: string;
  amountCents: number;
  currency: string;
  reason: BookingRefundReason;
  note?: string;
  // the salon keeps its share fee-free (cancellation / no-show): after the
  // refund the rest of the platform fee is refunded to the salon as well
  waiveRemainingFee: boolean;
  initiatedBy: {
    role: 'client' | 'customer' | 'admin' | 'system';
    userId?: Types.ObjectId;
  };
  status: BookingRefundStatus;
  stripeRefundId?: string;
  feeWaived?: boolean;
  attemptCount: number;
  firstAttemptAt?: Date;
  nextAttemptAt: Date;
  processingStartedAt?: Date;
  lastError?: string;
  succeededAt?: Date;
  failureAlertSentAt?: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

const bookingRefundSchema = new Schema<IBookingRefund>(
  {
    bookingId: { type: Schema.Types.ObjectId, ref: 'Booking', required: true },
    bookingPaymentId: {
      type: Schema.Types.ObjectId,
      ref: 'BookingPayment',
      required: true,
    },
    paymentIntentId: { type: String, required: true },
    amountCents: { type: Number, required: true, min: 1 },
    currency: { type: String, required: true, lowercase: true },
    reason: {
      type: String,
      enum: Object.values(BOOKING_REFUND_REASON),
      required: true,
    },
    note: { type: String, trim: true, maxlength: 500 },
    waiveRemainingFee: { type: Boolean, default: false, required: true },
    initiatedBy: {
      role: {
        type: String,
        enum: ['client', 'customer', 'admin', 'system'],
        required: true,
      },
      userId: { type: Schema.Types.ObjectId, ref: 'User' },
    },
    status: {
      type: String,
      enum: Object.values(BOOKING_REFUND_STATUS),
      default: BOOKING_REFUND_STATUS.PENDING,
      required: true,
    },
    stripeRefundId: String,
    feeWaived: { type: Boolean, default: false },
    attemptCount: { type: Number, default: 0, required: true },
    firstAttemptAt: Date,
    nextAttemptAt: { type: Date, default: Date.now, required: true },
    processingStartedAt: Date,
    lastError: String,
    succeededAt: Date,
    failureAlertSentAt: Date,
  },
  { timestamps: true },
);

bookingRefundSchema.index({ bookingId: 1, createdAt: 1 });
bookingRefundSchema.index({ status: 1, nextAttemptAt: 1 });
bookingRefundSchema.index({ stripeRefundId: 1 }, { sparse: true });

export default model<IBookingRefund>('BookingRefund', bookingRefundSchema);
