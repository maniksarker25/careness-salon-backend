import { EmailLang } from '../utilities/emailLanguage';
import buildCodeEmail, { emailCopy } from './codeEmail';

export const registrationSuccessEmailBodySubject = (lang: EmailLang = 'de') =>
  emailCopy.register[lang].subject;

const registrationSuccessEmailBody = (
  name: string | undefined,
  code: number,
  lang: EmailLang = 'de',
): string => buildCodeEmail('register', name, code, lang);

export default registrationSuccessEmailBody;
