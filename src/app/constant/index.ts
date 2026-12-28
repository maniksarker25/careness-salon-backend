export const maxDistanceForShop = 20000; // distance meter
export const customerSpeed = 10; // meter per second

// Commission (percent) on online booking payments.
export const PLATFORM_FEE_PERCENT = 5;
// Transaction id prefix for pay-on-shop bookings: `payonshop-<bookingId>`.
export const PAY_ON_SHOP_TXN_PREFIX = 'payonshop-';
// After an online appointment the salon can refund (fully or partly) for this
// long; afterwards the remaining amount is released for payout.
export const REFUND_WINDOW_MS = 48 * 60 * 60 * 1000;
// Share of the price refunded to the customer for a late cancellation (< 24h)
// or a no-show of an online-paid booking. The salon keeps the rest, fee-free.
export const LATE_CANCEL_REFUND_PERCENT = 50;
// Smallest payout we trigger to a salon bank account (cents).
export const MIN_PAYOUT_CENTS = 100;
