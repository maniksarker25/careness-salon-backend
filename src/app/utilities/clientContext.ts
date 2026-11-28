import { Request } from 'express';
import { User } from '../modules/user/user.model';
import { getEmailLang } from './emailLanguage';

const parseTimezoneOffset = (req: Request): number | undefined => {
  const raw = req.headers['x-timezone-offset'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined || value === '') return undefined;
  const minutes = Number(value);
  // valid UTC offsets range from -12:00 to +14:00
  return Number.isInteger(minutes) && minutes >= -720 && minutes <= 840
    ? minutes
    : undefined;
};

/**
 * Stores the app's language (Accept-Language) and timezone offset
 * (X-Timezone-Offset, minutes east of UTC) on the user when they changed.
 * Best effort: never fails the request.
 */
export const captureClientContext = async (
  req: Request,
  user: { _id: unknown; language?: string; timezoneOffset?: number },
) => {
  try {
    const set: Record<string, unknown> = {};
    if (req.headers['accept-language']) {
      const language = getEmailLang(req);
      if (language !== user.language) set.language = language;
    }
    const offset = parseTimezoneOffset(req);
    if (offset !== undefined && offset !== user.timezoneOffset) {
      set.timezoneOffset = offset;
    }
    if (Object.keys(set).length > 0) {
      // updateOne: the user schema re-hashes the password on save()
      await User.updateOne({ _id: user._id }, { $set: set });
    }
  } catch (error) {
    console.error('Failed to store client language/timezone:', error);
  }
};
