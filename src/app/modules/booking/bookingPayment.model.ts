import { model, Schema, Types } from 'mongoose';

/**
 * Ledger row for an online booking paid as a Stripe destination charge: the
 * money sits on the salon's connected account (manual payout schedule) and
 * is released for payout once the refund window has passed.
 *
 * Refund amounts are never stored here: they are summed from BookingRefund
 * rows, so there is one source of truth. `lockUntil` is a short mutex held
 * while a refund is reserved or the payment is released, so two refunds can
 * never exceed the paid amount and no refund can slip in during release.
 */
export const BOOKING_PAYMENT_STATUS = {
  HELD: 'held',
  RELEASED: 'released',
  PAID_OUT: 'paid_out',
} as const;

export type BookingPaymentStatus =
  (typeof BOOKING_PAYMENT_STATUS)[keyof typeof BOOKING_PAYMENT_STATUS];

export interface IBookingPayment {
  bookingId: Types.ObjectId;
  shopId: Types.ObjectId;
  customerId?: Types.ObjectId | null;
  destinationAccountId: string;
  paymentIntentId: string;
  chargeId: string;
  currency: string;
  amountCents: number;
  applicationFeeCents: number;
  // when the funds become available on the connected account (Stripe)
  fundsAvailableOn?: Date;
  status: BookingPaymentStatus;
  // end of the refund window; null while the appointment is still upcoming
  releaseAt?: Date | null;
  releasedAt?: Date;
  // exact amount the salon keeps, computed from Stripe at release
  netCents?: number;
  payoutId?: Types.ObjectId;
  lockUntil?: Date | null;
  disputeStatus?: 'open' | 'won' | 'lost';
  needsReview?: boolean;
  reviewReason?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

const bookingPaymentSchema = new Schema<IBookingPayment>(
  {
    bookingId: {
      type: Schema.Types.ObjectId,
      ref: 'Booking',
      required: true,
      unique: true,
    },
    shopId: { type: Schema.Types.ObjectId, ref: 'Client', required: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', default: null },
    destinationAccountId: { type: String, required: true },
    paymentIntentId: { type: String, required: true, unique: true },
    chargeId: { type: String, required: true },
    currency: { type: String, required: true, lowercase: true },
    amountCents: { type: Number, required: true, min: 1 },
    applicationFeeCents: { type: Number, required: true, min: 0 },
    fundsAvailableOn: Date,
    status: {
      type: String,
      enum: Object.values(BOOKING_PAYMENT_STATUS),
      default: BOOKING_PAYMENT_STATUS.HELD,
      required: true,
    },
    releaseAt: { type: Date, default: null },
    releasedAt: Date,
    netCents: { type: Number, min: 0 },
    payoutId: { type: Schema.Types.ObjectId, ref: 'SalonPayout' },
    lockUntil: { type: Date, default: null },
    disputeStatus: { type: String, enum: ['open', 'won', 'lost'] },
    needsReview: { type: Boolean, default: false },
    reviewReason: String,
  },
  { timestamps: true },
);

bookingPaymentSchema.index({ status: 1, releaseAt: 1 });
bookingPaymentSchema.index({ destinationAccountId: 1, status: 1 });

export default model<IBookingPayment>('BookingPayment', bookingPaymentSchema);
