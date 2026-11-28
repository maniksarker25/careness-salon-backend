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

/**
 * A booking became `booked`: notify the salon (BOOKING_CREATED), confirm to the
 * customer (BOOKING_CONFIRMED + email) and schedule reminders / review request.
 * Never throws: the booking is already saved, so a notification problem must
 * not turn a successful booking into an error response.
 */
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
