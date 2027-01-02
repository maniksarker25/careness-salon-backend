export const maxDistanceForShop = 20000; // metres
export const customerSpeed = 10; // metres per second

// Commission (percent) on online booking payments.
export const PLATFORM_FEE_PERCENT = 5;
// Transaction id prefix for pay-on-shop bookings: `payonshop-<bookingId>`.
export const PAY_ON_SHOP_TXN_PREFIX = 'payonshop-';
// Salon refund window after an online appointment; the rest is then released for payout.
export const REFUND_WINDOW_MS = 48 * 60 * 60 * 1000;
// Refunded share for a late (< 24h) cancellation or no-show, online payment; salon keeps the rest fee-free.
export const LATE_CANCEL_REFUND_PERCENT = 50;
// Smallest payout we trigger to a salon bank account (cents).
export const MIN_PAYOUT_CENTS = 100;
