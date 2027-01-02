// OTP lifetime; e-mails state 10 minutes
export const OTP_EXPIRY_MINUTES = 10;

// grace before cleanup so late verifiers get "code is expired", not "user not found"
export const UNVERIFIED_USER_CLEANUP_GRACE_MINUTES = 60;

export const getOtpExpiryDate = (): Date =>
  new Date(Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000);
