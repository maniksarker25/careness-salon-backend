import config from '../config';
import { OPERATOR } from '../constant/legalText';

const esc = (value: string) =>
  value.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** Inline logo: attached by sendEmail (CID), no external image host. */
export const EMAIL_LOGO_SRC = 'cid:carenes-logo';

/** Support inbox, also used as reply-to of every e-mail (§ 5 DDG). */
export const supportAddress = () => config.support_email || '';

/** Operator footer for every e-mail (Build 13 Q3 / L-07), German verbatim. */
export const buildEmailFooter = () => {
  const support = supportAddress();
  const line = (html: string, bottom = 4) =>
    `<p style="margin: 0 0 ${bottom}px 0; font-size: 12px; color: #64748b; line-height: 1.5;">${html}</p>`;
  const link = (url: string, label: string) =>
    `<a href="${esc(url)}" style="color: #0D9488; text-decoration: underline;">${esc(label)}</a>`;
  return [
    line(`<strong>${esc(OPERATOR.brand)}</strong>`),
    line(esc(OPERATOR.company)),
    line(esc(OPERATOR.address)),
    line(esc(OPERATOR.representativesLabel), 0),
    line(esc(OPERATOR.representatives), 8),
    line(
      [
        support ? `E-Mail: <a href="mailto:${esc(support)}" style="color: #0D9488;">${esc(support)}</a>` : '',
        `Telefon: ${esc(OPERATOR.phone)}`,
      ]
        .filter(Boolean)
        .join('&nbsp;&nbsp;&nbsp;'),
      8,
    ),
    line(
      `Datenschutzerklärung: ${link(OPERATOR.privacyUrl, OPERATOR.privacyUrl)}<br />AGB: ${link(OPERATOR.termsUrl, OPERATOR.termsUrl)}`,
      0,
    ),
  ].join('');
};
