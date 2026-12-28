import { ENUM_BOOKING_STATUS } from '../../utilities/enum';

/**
 * Bookings that count as earned revenue (Q5, Build 13): the service was
 * rendered — status COMPLETED and not a no-show — for both payment methods.
 * Pending, upcoming, cancelled and no-show bookings never count (an online
 * no-show refunds 50 % and the salon's half is a cancellation fee, not
 * revenue). Refunds are subtracted separately in the period they were issued.
 */
export const REVENUE_BOOKING_MATCH = {
  status: ENUM_BOOKING_STATUS.COMPLETED,
  isNoShow: { $ne: true },
};
