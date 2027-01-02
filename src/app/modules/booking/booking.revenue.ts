import { ENUM_BOOKING_STATUS } from '../../utilities/enum';

/**
 * Earned revenue (Q5): COMPLETED and not a no-show, both payment methods.
 * Refunds are subtracted separately, in the period they were issued.
 */
export const REVENUE_BOOKING_MATCH = {
  status: ENUM_BOOKING_STATUS.COMPLETED,
  isNoShow: { $ne: true },
};
