/**
 * Legal wording supplied by the client (Build 13 spec, Q1-Q3). These are
 * legal texts: keep them verbatim, German only (also in English e-mails).
 */

/** Q2: "Rechtliche Hinweise" section of the booking confirmation e-mail. */
export const LEGAL_NOTICE_HEADING = 'Rechtliche Hinweise';

export const LEGAL_CONTRACT_PARTNER = {
  heading: 'Vertragspartner',
  text: 'Ihr Vertrag über die gebuchte Dienstleistung kommt ausschließlich mit dem genannten Salon zustande. Carenes vermittelt die Buchung als Handelsvertreter des Salons und wird nicht selbst Vertragspartner.',
};

/** L-04: the only withdrawal text; e-mail only, nothing in the checkout. */
export const LEGAL_WITHDRAWAL = {
  heading: 'Widerrufsrecht',
  text: 'Ein gesetzliches Widerrufsrecht besteht nicht, da es sich um einen Vertrag über Dienstleistungen im Zusammenhang mit Freizeitbetätigungen handelt, für den ein spezifischer Termin vorgesehen ist (§ 312g Abs. 2 Nr. 9 BGB).',
};

export const LEGAL_CANCELLATION = {
  heading: 'Stornierung',
  text: 'Sie können diesen Termin bis 24 Stunden vor Beginn kostenfrei stornieren oder verschieben. Danach bleibt der volle Betrag gegenüber dem Salon geschuldet.',
};

/**
 * Online-paid bookings (client e-mail 28 Dec 2026: 50/50 for late
 * cancellations and no-shows). Wording to be confirmed by the client.
 */
export const LEGAL_CANCELLATION_ONLINE = {
  heading: 'Stornierung',
  text: 'Sie können diesen Termin bis 24 Stunden vor Beginn kostenfrei stornieren oder verschieben; der Betrag wird vollständig erstattet. Bei einer späteren Stornierung oder wenn Sie nicht erscheinen, werden Ihnen 50 % des Betrags erstattet. Sagt der Salon den Termin ab, erhalten Sie den vollen Betrag zurück.',
};

/** Q1 / R-01: no VAT anywhere; this sentence instead. */
export const LEGAL_VAT = {
  heading: 'Umsatzsteuer',
  text: 'Die Dienstleistung wird nicht von Carenes, sondern von dem jeweiligen Salon erbracht. Carenes berechnet Ihnen keine Umsatzsteuer und kann Ihnen keine Rechnung mit ausgewiesener Umsatzsteuer erteilen. Benötigen Sie eine solche Rechnung, wenden Sie sich bitte unmittelbar an den Salon.',
};

export const LEGAL_TERMS_HEADING = 'Allgemeine Geschäftsbedingungen';
export const legalTermsText = (versionDate: string) =>
  `Es gelten die beigefügten Allgemeinen Geschäftsbedingungen in der Fassung vom ${versionDate}.`;

/** Q3 / L-07: operator details for the footer of every e-mail (§ 5 DDG). */
export const OPERATOR = {
  brand: 'Carenes',
  company: 'Muhammet Samet Karnas & Mehmet Mustafa Karnas GbR',
  address: 'Erbachstraße 18, 71336 Waiblingen, Deutschland',
  representativesLabel: 'Vertretungsberechtigte Gesellschafter:',
  representatives: 'Muhammet Samet Karnas, Mehmet Mustafa Karnas',
  phone: '+49 152 59754290',
  privacyUrl: 'https://admin.carenes.de/privacy-policy',
  termsUrl: 'https://admin.carenes.de/terms-conditions',
};
