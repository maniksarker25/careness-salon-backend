import { model, Schema } from 'mongoose';
import { TermsConditions } from './manage.model';

/**
 * Customer T&C exactly as accepted at booking time (L-03 / Q2). The live
 * terms document is edited in place, so every version a customer accepts is
 * frozen here; bookings store `termsVersion` and the confirmation e-mail
 * attaches the text of that version.
 */
const termsSnapshotSchema = new Schema(
  {
    version: { type: String, required: true, unique: true },
    html: { type: String, required: true },
  },
  { timestamps: true },
);

export const TermsSnapshot = model('TermsSnapshot', termsSnapshotSchema);

/** Version id = last update of the customer terms (ISO, UTC). */
export const currentCustomerTermsVersion = async (): Promise<string | null> => {
  const doc = (await TermsConditions.findOne()
    .select('descriptionForCustomerApp updatedAt')
    .lean()) as { descriptionForCustomerApp?: string; updatedAt?: Date } | null;
  const html = (doc?.descriptionForCustomerApp || '').trim();
  if (!html || !doc?.updatedAt) return null;
  const version = new Date(doc.updatedAt).toISOString();
  await TermsSnapshot.updateOne(
    { version },
    { $setOnInsert: { version, html } },
    { upsert: true },
  );
  return version;
};

export const getTermsSnapshot = async (version?: string | null) =>
  version
    ? ((await TermsSnapshot.findOne({ version }).lean()) as {
        version: string;
        html: string;
      } | null)
    : null;

/** Plain text of the (admin authored) terms HTML for e-mails. */
export const termsHtmlToText = (html: string) =>
  html
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '• ')
    .replace(/<\s*\/\s*(p|div|h[1-6]|li|tr|ul|ol)\s*>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
