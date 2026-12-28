import { Types } from 'mongoose';
import {
  ENUM_BOOKING_STATUS,
  ENUM_PAYMENT_TYPE,
} from '../../utilities/enum';

interface IServices {
  serviceId: Types.ObjectId;
  price: number;
}
interface IProducts {
  productId: Types.ObjectId;
  price: number;
}

export interface IPendingRequest {
  type: 'reschedule' | 'cancel';
  requestedBy: 'customer' | 'client';
  requestedStartTime?: Date;
  requestedEndTime?: Date;
  createdAt: Date;
  expiresAt: Date;
  notificationId?: Types.ObjectId;
}

export interface IBooking {
  customerId: Types.ObjectId;
  shopId: Types.ObjectId;
  staffId: Types.ObjectId;
  // serviceIds: string[];
  services: IServices[];
  products: IProducts;
  startTime: Date;
  endTime: Date;
  status: (typeof ENUM_BOOKING_STATUS)[keyof typeof ENUM_BOOKING_STATUS];
  totalPrice: number;
  totalDuration: number;
  paymentType: (typeof ENUM_PAYMENT_TYPE)[keyof typeof ENUM_PAYMENT_TYPE];
  shopCategoryId: Types.ObjectId;
  paymentIntentId: string;
  checkoutSessionId?: string;
  isNoShow?: boolean;
  isShortNoticeCancellation?: boolean;
  slotHeld?: boolean;
  // walk-in customer entered by the shop (self-booking, no customer account)
  walkInCustomerName?: string;
  walkInCustomerPhone?: string;
  walkInCustomerEmail?: string;
  // when the customer accepted the terms/privacy policy for this booking
  termsAcceptedAt?: Date;
  termsVersion?: string;
  withdrawalWaiverAt?: Date;
  note?: string;
  pendingRequest?: IPendingRequest | null;
  // 'destination': paid as a Stripe destination charge (BookingPayment
  // ledger, 48h refund window). Absent: legacy separate charge + transfer.
  stripeChargeModel?: 'destination';
  canceledBy?: 'customer' | 'client' | 'system';
  cancelReason?: string;
  canceledAt?: Date;
  canceledByUserId?: Types.ObjectId;
  personalDataErasedAt?: Date;
  retentionUntil?: Date;
}
