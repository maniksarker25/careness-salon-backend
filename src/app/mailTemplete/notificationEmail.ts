import config from '../config';
import { EmailLang } from '../utilities/emailLanguage';

export const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const footer = {
  en: {
    auto: 'This is an automated message from <strong>Carenes</strong>. Please do not reply directly to this email.',
    rights: 'All rights reserved.',
    hello: 'Hello',
    helloAnon: 'Hello,',
  },
  de: {
    auto: 'Dies ist eine automatische Nachricht von <strong>Carenes</strong>. Bitte antworte nicht direkt auf diese E-Mail.',
    rights: 'Alle Rechte vorbehalten.',
    hello: 'Hallo',
    helloAnon: 'Hallo,',
    // formal address (salon owners)
    autoFormal: 'Dies ist eine automatische Nachricht von <strong>Carenes</strong>. Bitte antworten Sie nicht direkt auf diese E-Mail.',
    helloFormal: 'Guten Tag',
    helloAnonFormal: 'Guten Tag,',
  },
};

export type EmailSection = { heading?: string; text: string };

/** Shared transactional layout (same look as the verification code emails). */
const buildNotificationEmail = (opts: {
  lang: EmailLang;
  title: string;
  firstName?: string;
  formal?: boolean; // German "Sie" address and "Guten Tag" salutation
  paragraphs: string[]; // plain text, escaped here
  details?: Array<[string, string]>; // label / value rows, escaped here
  sections?: EmailSection[]; // separated blocks (policy, legal text), escaped here
}): string => {
  const f = footer[opts.lang] as typeof footer.de;
  const formal = Boolean(opts.formal) && opts.lang === 'de';
  const rawFirst = (opts.firstName || '').trim().split(/\s+/)[0];
  const first = rawFirst.charAt(0).toUpperCase() + rawFirst.slice(1);
  const hello = formal ? f.helloFormal : f.hello;
  const greeting = first
    ? `${hello} ${first},`
    : formal
      ? f.helloAnonFormal
      : f.helloAnon;
  const autoText = formal ? f.autoFormal : f.auto;
  const p = (text: string) =>
    `<p style="margin: 0 0 16px 0; font-size: 15px; line-height: 1.6; color: #475569;">${escapeHtml(text)}</p>`;
  const details = opts.details?.length
    ? `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #f0fdfa; border-radius: 12px; margin: 8px 0 20px 0;">${opts.details
        .map(
          ([label, value]) =>
            `<tr><td style="padding: 8px 16px; font-size: 13px; color: #64748B; vertical-align: top; width: 38%;">${escapeHtml(label)}</td><td style="padding: 8px 16px; font-size: 14px; font-weight: 600; color: #0f172a;">${escapeHtml(value)}</td></tr>`,
        )
        .join('')}</table>`
    : '';
  const sections = (opts.sections || [])
    .map(
      (s) =>
        `<div style="margin: 20px 0 0 0; padding-top: 16px; border-top: 1px solid #e2e8f0;">${
          s.heading
            ? `<p style="margin: 0 0 8px 0; font-size: 14px; font-weight: 700; color: #0f172a;">${escapeHtml(s.heading)}</p>`
            : ''
        }<p style="margin: 0; font-size: 13px; line-height: 1.6; color: #64748B; white-space: pre-line;">${escapeHtml(s.text)}</p></div>`,
    )
    .join('');

  return `<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" lang="${opts.lang}">
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
    <title>${escapeHtml(opts.title)}</title>
  </head>
  <body style="margin: 0; padding: 0; background-color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #f8fafc;">
      <tr>
        <td align="center" style="padding: 40px 15px;">
          <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 580px; background-color: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; overflow: hidden;">
            <tr>
              <td align="center" style="padding: 36px 40px 20px 40px; text-align: center;">
                <img src="${config.logo_url}" alt="Carenes" width="160" style="display: block; width: 160px; max-width: 100%; height: auto; margin: 0 auto; border: 0; border-radius: 8px;" />
              </td>
            </tr>
            <tr>
              <td style="padding: 12px 40px 32px 40px;">
                <h1 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 700; color: #0f172a; line-height: 1.3;">${escapeHtml(opts.title)}</h1>
                ${p(greeting)}
                ${opts.paragraphs.map(p).join('')}
                ${details}
                ${sections}
              </td>
            </tr>
            <tr>
              <td align="center" style="padding: 24px 40px; background-color: #f8fafc; border-top: 1px solid #f1f5f9; text-align: center;">
                <p style="margin: 0 0 6px 0; font-size: 12px; color: #94a3b8; line-height: 1.5;">${autoText}</p>
                <p style="margin: 0; font-size: 12px; color: #94a3b8; line-height: 1.5;">&copy; ${new Date().getFullYear()} Carenes. ${f.rights}</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
};

export default buildNotificationEmail;
