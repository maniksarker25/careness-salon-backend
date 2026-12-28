import { model, Schema, Types } from 'mongoose';

/**
 * A payout we triggered from a salon's connected account to its bank account
 * (connected accounts run on a manual payout schedule). `creating` is held by
 * at most one payout per account at a time (partial unique index).
 */
export const SALON_PAYOUT_STATUS = {
  CREATING: 'creating',
  PENDING: 'pending',
  IN_TRANSIT: 'in_transit',
  PAID: 'paid',
  FAILED: 'failed',
  CANCELED: 'canceled',
  NEEDS_REVIEW: 'needs_review',
} as const;

export type SalonPayoutStatus =
  (typeof SALON_PAYOUT_STATUS)[keyof typeof SALON_PAYOUT_STATUS];

export interface ISalonPayout {
  shopId: Types.ObjectId;
  accountId: string;
  amountCents: number;
  currency: string;
  status: SalonPayoutStatus;
  stripePayoutId?: string;
  // bookings released since the previous payout (informational)
  bookingIds: Types.ObjectId[];
  arrivalDate?: Date;
  failureCode?: string;
  failureMessage?: string;
  lastError?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

const salonPayoutSchema = new Schema<ISalonPayout>(
  {
    shopId: { type: Schema.Types.ObjectId, ref: 'Client', required: true },
    accountId: { type: String, required: true },
    amountCents: { type: Number, required: true, min: 1 },
    currency: { type: String, required: true, lowercase: true },
    status: {
      type: String,
      enum: Object.values(SALON_PAYOUT_STATUS),
      default: SALON_PAYOUT_STATUS.CREATING,
      required: true,
    },
    stripePayoutId: String,
    bookingIds: [{ type: Schema.Types.ObjectId, ref: 'Booking' }],
    arrivalDate: Date,
    failureCode: String,
    failureMessage: String,
    lastError: String,
  },
  { timestamps: true },
);

salonPayoutSchema.index(
  { accountId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: SALON_PAYOUT_STATUS.CREATING },
    name: 'one_creating_payout_per_account',
  },
);
salonPayoutSchema.index({ stripePayoutId: 1 }, { sparse: true });
salonPayoutSchema.index({ shopId: 1, createdAt: -1 });

export default model<ISalonPayout>('SalonPayout', salonPayoutSchema);
