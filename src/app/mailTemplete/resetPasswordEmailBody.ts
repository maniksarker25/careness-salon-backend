import { EmailLang } from '../utilities/emailLanguage';
import buildCodeEmail, { emailCopy } from './codeEmail';

export const resetPasswordEmailBodySubject = (lang: EmailLang = 'de') =>
  emailCopy.reset[lang].subject;

const resetPasswordEmailBody = (
  name: string | undefined,
  code: number,
  lang: EmailLang = 'de',
): string => buildCodeEmail('reset', name, code, lang);

export default resetPasswordEmailBody;
