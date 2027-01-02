import { Types } from 'mongoose';
import { onBookingConfirmed } from '../modules/notification/booking.notifications';

type NewBookingNotificationInput = {
  _id: Types.ObjectId | string;
  shopId: Types.ObjectId | string;
  // empty for bookings a shop creates itself (e.g. walk-in customers)
  customerId?: Types.ObjectId | string | null;
  startTime: Date;
  paymentType?: string;
  totalPrice?: number;
};

/** Booking became `booked`: notify and schedule reminders. Never throws (booking already saved). */
const emitNewBookingNotification = async (
  booking: NewBookingNotificationInput,
) => {
  if (!booking.customerId) return;
  try {
    await onBookingConfirmed(booking);
  } catch (error) {
    console.error('Failed to send booking notifications:', error);
  }
};

export default emitNewBookingNotification;
