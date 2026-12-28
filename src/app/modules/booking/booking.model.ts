import { model, Schema } from 'mongoose';
import { IBooking } from './booking.interface';
import {
  ENUM_BOOKING_STATUS,
  ENUM_PAYMENT_TYPE,
} from '../../utilities/enum';

const servicesSchema = new Schema({
  serviceId: {
    type: Schema.Types.ObjectId,
    required: true,
    ref: 'Service',
  },
  price: {
    type: Number,
    required: true,
  },
});

// Pending reschedule / cancel request raised by one party and awaiting the other.
const pendingRequestSchema = new Schema(
  {
    type: { type: String, enum: ['reschedule', 'cancel'], required: true },
    requestedBy: { type: String, enum: ['customer', 'client'], required: true },
    requestedStartTime: { type: Date },
    requestedEndTime: { type: Date },
    createdAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },
    notificationId: { type: Schema.Types.ObjectId },
  },
  { _id: false },
);

const BookingSchema = new Schema<IBooking>(
  {
    customerId: {
      type: Schema.Types.ObjectId,
      ref: 'Customer',
      // required: true,
      default: null,
    },
    shopId: { type: Schema.Types.ObjectId, ref: 'Client', required: true },
    staffId: { type: Schema.Types.ObjectId, ref: 'Staff', required: true },
    // serviceIds: [{ type: Schema.Types.ObjectId, ref: 'Service', required: true }],
    services: [servicesSchema],
    // products:[productsSchema],
    startTime: { type: Date, required: true },
    endTime: { type: Date, required: true },
    status: {
      type: String,
      enum: Object.values(ENUM_BOOKING_STATUS),
      default: ENUM_BOOKING_STATUS.BOOKED,
    },
    totalPrice: {
      type: Number,
      required: true,
    },
    totalDuration: {
      type: Number,
      required: true,
    },
    paymentType: {
      type: String,
      enum: Object.values(ENUM_PAYMENT_TYPE),
      required: true,
    },
    shopCategoryId: { type: Schema.Types.ObjectId, required: true },
    note: {
      type: String,
    },
    paymentIntentId: {
      type: String,
    },
    checkoutSessionId: {
      type: String,
    },
    // set when staff marks the customer as a no-show; pay-on-shop no-shows
    // never collect payment, so they must not count as revenue
    isNoShow: { type: Boolean, default: false },
    // customer cancelled a pay-at-salon booking less than 24 hours before start
    isShortNoticeCancellation: { type: Boolean, default: false },
    // True only while this row occupies the staff slot (pending or booked).
    // Cleared on complete/cancel so the partial unique index releases the time.
    slotHeld: { type: Boolean, select: false },
    // Walk-in customer details, only set on bookings the shop creates itself.
    walkInCustomerName: { type: String, trim: true, maxlength: 100 },
    walkInCustomerPhone: { type: String, trim: true, maxlength: 30 },
    walkInCustomerEmail: { type: String, trim: true, lowercase: true, maxlength: 254 },
    // Proof that the customer accepted the terms and privacy policy.
    termsAcceptedAt: { type: Date },
    termsVersion: { type: String, trim: true, maxlength: 50 },
    // § 356 (5) BGB: customer asked the salon to start before the withdrawal
    // period ends and knows the right lapses on full performance (CR-05).
    withdrawalWaiverAt: { type: Date },
    pendingRequest: { type: pendingRequestSchema, default: null },
    // 'destination' = Stripe destination charge: money held on the salon's
    // connected account, released 48h after the appointment (BookingPayment).
    // Absent on older online bookings (separate charge + transfer).
    stripeChargeModel: { type: String, enum: ['destination'] },
    // who cancelled and why (salon "mark as cancelled", accepted requests)
    canceledBy: { type: String, enum: ['customer', 'client', 'system'] },
    cancelReason: { type: String, trim: true, maxlength: 500 },
    canceledAt: { type: Date },
    // user account that cancelled (salon-side log, Q7b)
    canceledByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    // L-06: the customer / salon deleted its account. Free text is removed;
    // bookings with money involved are kept until `retentionUntil` (§ 147 AO)
    // and blocked from further processing.
    personalDataErasedAt: { type: Date },
    retentionUntil: { type: Date },
  },
  {
    timestamps: true,
    // `displayStatus` is computed; `id: false` keeps the JSON shape otherwise unchanged
    id: false,
    toJSON: { virtuals: true },
  },
);

// Status shown to the apps: Booking.status plus an open change request.
BookingSchema.virtual('displayStatus').get(function () {
  if (!this.status) return undefined;
  const request = this.pendingRequest;
  if (
    this.status === 'booked' &&
    request &&
    (!request.expiresAt || new Date(request.expiresAt).getTime() > Date.now())
  ) {
    return request.type === 'cancel'
      ? 'cancellation_requested'
      : 'reschedule_requested';
  }
  return this.status;
});

BookingSchema.index(
  { staffId: 1, startTime: 1 },
  {
    unique: true,
    partialFilterExpression: { slotHeld: true },
    name: 'unique_held_staff_start',
  },
);

const Booking = model('Booking', BookingSchema);

export default Booking;
