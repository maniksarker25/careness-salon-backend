import twilio from 'twilio';
import config from '../config';
import AppError from '../error/appError';
import httpStatus from 'http-status';

/** SMS is optional: only available when all Twilio settings are present. */
export const isSmsConfigured = () =>
  Boolean(
    config.twilio.accountSid && config.twilio.authToken && config.twilio.phoneNumber,
  );

let client: ReturnType<typeof twilio> | undefined;
const twilioClient = () => {
  if (!client) {
    client = twilio(config.twilio.accountSid, config.twilio.authToken);
  }
  return client;
};

/**
 * Phone number in E.164 for Twilio. German numbers entered at the counter
 * ("0151 …", "+49 151 …", "0049 …") are normalised; anything else → null.
 */
export const toE164 = (raw?: string | null) => {
  if (!raw) return null;
  let digits = raw.replace(/[^\d+]/g, '');
  if (digits.startsWith('00')) digits = `+${digits.slice(2)}`;
  else if (digits.startsWith('0')) digits = `+49${digits.slice(1)}`;
  return /^\+[1-9]\d{7,14}$/.test(digits) ? digits : null;
};

const sendSMS = async (to: string, message: string) => {
  if (!isSmsConfigured()) {
    throw new AppError(httpStatus.SERVICE_UNAVAILABLE, 'SMS is not configured');
  }
  try {
    await twilioClient().messages.create({
      body: message,
      from: config.twilio.phoneNumber,
      to: to,
    });
    return {
      invalid: false,
      message: `Message sent successfully to ${to}`,
    };
  } catch (error) {
    throw new AppError(httpStatus.INTERNAL_SERVER_ERROR, 'Failed to send sms');
  }
};

export default sendSMS;
