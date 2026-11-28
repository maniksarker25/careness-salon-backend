import { Request } from 'express';

export type EmailLang = 'de' | 'en';

/** Picks the e-mail language from Accept-Language ("en*" -> en, otherwise de). */
export const getEmailLang = (req: Request): EmailLang => {
  const header = req.headers['accept-language'];
  const value = (Array.isArray(header) ? header[0] : header || '')
    .trim()
    .toLowerCase();
  return value.startsWith('en') ? 'en' : 'de';
};
