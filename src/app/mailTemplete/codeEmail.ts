import config from '../config';
import { EmailLang } from '../utilities/emailLanguage';

type Copy = {
  title: string;
  heading: string;
  hello: string;
  helloAnon: string;
  intro: string;
  codeLabel: string;
  expires: string;
  instruction: string;
  ignore: string;
  auto: string;
  rights: string;
};

const common = {
  en: {
    hello: 'Hello',
    helloAnon: 'Hello,',
    expires: 'Expires in <strong>10 minutes</strong>',
    auto: 'This is an automated message from <strong>Carenes</strong>. Please do not reply directly to this email.',
    rights: 'All rights reserved.',
  },
  de: {
    hello: 'Guten Tag',
    helloAnon: 'Guten Tag,',
    expires: 'Läuft in <strong>10 Minuten</strong> ab',
    auto: 'Dies ist eine automatische Nachricht von <strong>Carenes</strong>. Bitte antworten Sie nicht direkt auf diese E-Mail.',
    rights: 'Alle Rechte vorbehalten.',
  },
};

export const emailCopy: Record<
  'register' | 'reset',
  Record<EmailLang, Copy & { subject: string }>
> = {
  register: {
    en: {
      ...common.en,
      subject: 'Activate Your Account',
      title: 'Activate Your Account - Carenes',
      heading: 'Verify Your Account',
      intro:
        'Thank you for registering with <strong>Carenes</strong>. To activate your account and start booking, please enter this verification code in the app:',
      codeLabel: 'Verification Code',
      instruction:
        'Enter this code on the activation screen within 10 minutes to verify your account.',
      ignore:
        "If you didn't create an account with Carenes, please disregard this email.",
    },
    de: {
      ...common.de,
      subject: 'Konto aktivieren',
      title: 'Konto aktivieren - Carenes',
      heading: 'Konto bestätigen',
      intro:
        'vielen Dank für Ihre Registrierung bei <strong>Carenes</strong>. Um Ihr Konto zu aktivieren und Termine zu buchen, geben Sie bitte diesen Bestätigungscode in der App ein:',
      codeLabel: 'Bestätigungscode',
      instruction:
        'Geben Sie diesen Code innerhalb von 10 Minuten auf dem Aktivierungsbildschirm ein, um Ihr Konto zu bestätigen.',
      ignore:
        'Falls Sie kein Konto bei Carenes erstellt haben, können Sie diese E-Mail einfach ignorieren.',
    },
  },
  reset: {
    en: {
      ...common.en,
      subject: 'Reset password code',
      title: 'Reset Your Password - Carenes',
      heading: 'Reset Your Password',
      intro:
        'We received a request to reset the password associated with your <strong>Carenes</strong> account. Enter the verification code below in the app to proceed:',
      codeLabel: 'Password Reset Code',
      instruction:
        'If you requested this change, enter the code on the password reset screen.',
      ignore:
        "If you didn't request a password reset, you can safely ignore this email. Your password will remain unchanged and your account is secure.",
    },
    de: {
      ...common.de,
      subject: 'Code zum Zurücksetzen des Passworts',
      title: 'Passwort zurücksetzen - Carenes',
      heading: 'Passwort zurücksetzen',
      intro:
        'wir haben eine Anfrage zum Zurücksetzen des Passworts für Ihr <strong>Carenes</strong>-Konto erhalten. Geben Sie den folgenden Code in der App ein, um fortzufahren:',
      codeLabel: 'Code zum Zurücksetzen',
      instruction:
        'Wenn Sie diese Änderung angefordert haben, geben Sie den Code auf dem Bildschirm zum Zurücksetzen des Passworts ein.',
      ignore:
        'Falls Sie kein neues Passwort angefordert haben, können Sie diese E-Mail einfach ignorieren. Ihr Passwort bleibt unverändert und Ihr Konto ist sicher.',
    },
  },
};

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const buildCodeEmail = (
  kind: 'register' | 'reset',
  name: string | undefined,
  code: number,
  lang: EmailLang,
): string => {
  const c = emailCopy[kind][lang];
  const firstName = (name || '').trim().split(/\s+/)[0];
  const greeting = firstName
    ? `${c.hello} ${escapeHtml(firstName)},`
    : c.helloAnon;
  return `
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" lang="${lang}">
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
    <meta name="color-scheme" content="light" />
    <meta name="supported-color-schemes" content="light" />
    <title>${c.title}</title>
    <style type="text/css">
      body {
        margin: 0 !important;
        padding: 0 !important;
        background-color: #f8fafc !important;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif !important;
        -webkit-font-smoothing: antialiased;
        -ms-text-size-adjust: 100%;
        -webkit-text-size-adjust: 100%;
      }
      table {
        border-collapse: collapse !important;
      }
      a {
        text-decoration: none;
      }
      @media only screen and (max-width: 620px) {
        .email-container {
          width: 100% !important;
          margin: 0 !important;
          border-radius: 0 !important;
        }
        .content-padding {
          padding: 24px 20px !important;
        }
        .header-padding {
          padding: 32px 20px 16px 20px !important;
        }
        .code-digits {
          font-size: 28px !important;
          letter-spacing: 6px !important;
        }
      }
    </style>
  </head>
  <body style="margin: 0; padding: 0; background-color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
    <!-- Background Canvas -->
    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #f8fafc; table-layout: fixed;">
      <tr>
        <td align="center" style="padding: 40px 15px;">
          <!-- Card Container -->
          <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" class="email-container" style="max-width: 580px; background-color: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
            
            <!-- Brand Header -->
            <tr>
              <td align="center" class="header-padding" style="padding: 36px 40px 20px 40px; background-color: #ffffff; text-align: center;">
                <img
                  src="${config.logo_url}"
                  alt="Carenes"
                  width="160"
                  style="display: block; width: 160px; max-width: 100%; height: auto; margin: 0 auto; border: 0; outline: none; text-decoration: none; border-radius: 8px;"
                />
              </td>
            </tr>

            <!-- Divider Line -->
            <tr>
              <td style="padding: 0 40px;">
                <div style="height: 1px; background-color: #f1f5f9; width: 100%;"></div>
              </td>
            </tr>

            <!-- Main Content Area -->
            <tr>
              <td class="content-padding" style="padding: 32px 40px; background-color: #ffffff;">
                <h1 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 700; color: #0f172a; line-height: 1.3;">
                  ${c.heading}
                </h1>
                <p style="margin: 0 0 16px 0; font-size: 15px; line-height: 1.6; color: #475569;">
                  ${greeting}
                </p>
                <p style="margin: 0 0 24px 0; font-size: 15px; line-height: 1.6; color: #475569;">
                  ${c.intro}
                </p>

                <!-- Code Card -->
                <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #f0fdfa; border: 1.5px dashed #0D9488; border-radius: 12px; margin: 24px 0;">
                  <tr>
                    <td align="center" style="padding: 24px 20px; text-align: center;">
                      <div style="font-size: 11px; font-weight: 700; letter-spacing: 2px; color: #0f766e; text-transform: uppercase; margin-bottom: 8px;">
                        ${c.codeLabel}
                      </div>
                      <div class="code-digits" style="font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, Courier, monospace; font-size: 36px; font-weight: 800; letter-spacing: 10px; color: #0D9488; padding: 6px 0; line-height: 1.1;">
                        ${code ? code : '------'}
                      </div>
                      <div style="font-size: 12px; font-weight: 500; color: #64748B; margin-top: 8px;">
                        ${c.expires}
                      </div>
                    </td>
                  </tr>
                </table>

                <p style="margin: 0 0 12px 0; font-size: 14px; line-height: 1.6; color: #64748B;">
                  ${c.instruction}
                </p>
                <p style="margin: 0; font-size: 13px; line-height: 1.6; color: #94a3b8;">
                  ${c.ignore}
                </p>
              </td>
            </tr>

            <!-- Footer Area -->
            <tr>
              <td align="center" style="padding: 24px 40px; background-color: #f8fafc; border-top: 1px solid #f1f5f9; text-align: center;">
                <p style="margin: 0 0 6px 0; font-size: 12px; color: #94a3b8; line-height: 1.5;">
                  ${c.auto}
                </p>
                <p style="margin: 0; font-size: 12px; color: #94a3b8; line-height: 1.5;">
                  &copy; ${new Date().getFullYear()} Carenes. ${c.rights}
                </p>
              </td>
            </tr>

          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
`;
};

export default buildCodeEmail;
