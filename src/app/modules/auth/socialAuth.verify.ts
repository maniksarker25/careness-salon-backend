/**
 * Google / Apple identity verification.
 *
 * The app never sends an e-mail we trust: it sends the provider's signed ID
 * token, we verify signature (provider JWKS), issuer, audience and expiry here
 * and read the identity from the verified claims only.
 *
 * Apple also requires that we revoke the user's Apple token when the account
 * is deleted (App Store guideline 5.1.1(v)); for that the authorization code
 * from the first sign-in is exchanged for a refresh token, stored encrypted.
 */
import crypto from 'crypto';
import httpStatus from 'http-status';
import jwt, { JwtPayload } from 'jsonwebtoken';
import config from '../../config';
import AppError from '../../error/appError';

export type TSocialProvider = 'google' | 'apple';

export type TVerifiedIdentity = {
  provider: TSocialProvider;
  providerUserId: string;
  email: string;
  emailVerified: boolean;
  isPrivateEmail: boolean;
  firstName?: string;
  lastName?: string;
  picture?: string;
  issuedAt: number; // seconds
};

const PROVIDERS = {
  google: {
    jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
    issuers: ['https://accounts.google.com', 'accounts.google.com'],
  },
  apple: {
    jwksUrl: 'https://appleid.apple.com/auth/keys',
    issuers: ['https://appleid.apple.com'],
  },
} as const;

const JWKS_DEFAULT_TTL_MS = 60 * 60 * 1000;
const JWKS_MIN_REFRESH_MS = 60 * 1000; // unknown kid: refetch at most once a minute

type TJwksCache = {
  keys: Map<string, crypto.KeyObject>;
  expiresAt: number;
  fetchedAt: number;
};
const jwksCache: Partial<Record<TSocialProvider, TJwksCache>> = {};

const invalidToken = (detail: string) =>
  new AppError(
    httpStatus.UNAUTHORIZED,
    `Social sign-in could not be verified (${detail})`,
    'AUTH_SOCIAL_TOKEN_INVALID',
  );

const fetchJwks = async (provider: TSocialProvider): Promise<TJwksCache> => {
  const res = await fetch(PROVIDERS[provider].jwksUrl);
  if (!res.ok) {
    throw new AppError(
      httpStatus.SERVICE_UNAVAILABLE,
      'Sign-in provider is not reachable, please try again',
      'AUTH_SOCIAL_PROVIDER_UNAVAILABLE',
    );
  }
  const body = (await res.json()) as { keys: (crypto.JsonWebKey & { kid: string })[] };
  const keys = new Map<string, crypto.KeyObject>();
  for (const jwk of body.keys || []) {
    if (jwk.kid) keys.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
  }
  const maxAge = /max-age=(\d+)/.exec(res.headers.get('cache-control') || '');
  const ttl = maxAge ? Number(maxAge[1]) * 1000 : JWKS_DEFAULT_TTL_MS;
  const now = Date.now();
  const entry = { keys, expiresAt: now + ttl, fetchedAt: now };
  jwksCache[provider] = entry;
  return entry;
};

const getSigningKey = async (provider: TSocialProvider, kid: string) => {
  let cache = jwksCache[provider];
  if (!cache || cache.expiresAt < Date.now()) cache = await fetchJwks(provider);
  let key = cache.keys.get(kid);
  // provider rotated its keys: refetch once (rate limited)
  if (!key && Date.now() - cache.fetchedAt > JWKS_MIN_REFRESH_MS) {
    cache = await fetchJwks(provider);
    key = cache.keys.get(kid);
  }
  if (!key) throw invalidToken('unknown key');
  return key;
};

const audiencesFor = (provider: TSocialProvider): string[] => {
  const list =
    provider === 'google' ? config.social.google_client_ids : config.social.apple_client_ids;
  if (!list.length) {
    throw new AppError(
      httpStatus.SERVICE_UNAVAILABLE,
      `${provider === 'google' ? 'Google' : 'Apple'} sign-in is not configured`,
      'AUTH_SOCIAL_NOT_CONFIGURED',
    );
  }
  return list;
};

const verifyIdToken = async (
  provider: TSocialProvider,
  idToken: string,
): Promise<JwtPayload> => {
  const audiences = audiencesFor(provider);
  const decoded = jwt.decode(idToken, { complete: true });
  if (!decoded || typeof decoded.payload === 'string' || !decoded.header.kid) {
    throw invalidToken('malformed');
  }
  if (decoded.header.alg !== 'RS256') throw invalidToken('algorithm');
  const key = await getSigningKey(provider, decoded.header.kid);
  try {
    return jwt.verify(idToken, key, {
      algorithms: ['RS256'],
      issuer: [...PROVIDERS[provider].issuers] as [string, ...string[]],
      audience: audiences as [string, ...string[]],
      clockTolerance: 60,
    }) as JwtPayload;
  } catch (err) {
    throw invalidToken((err as Error).message);
  }
};

const isTrue = (v: unknown) => v === true || v === 'true';

export const sha256Hex = (value: string) =>
  crypto.createHash('sha256').update(value).digest('hex');

export const verifySocialIdentity = async (input: {
  provider: TSocialProvider;
  idToken: string;
  nonce?: string; // raw nonce (Apple); the token carries its SHA-256
  firstName?: string;
  lastName?: string;
}): Promise<TVerifiedIdentity> => {
  const claims = await verifyIdToken(input.provider, input.idToken);
  if (!claims.sub) throw invalidToken('subject');

  if (input.provider === 'apple') {
    // nonce binds the token to this app request (replay protection)
    if (!input.nonce || !claims.nonce || claims.nonce !== sha256Hex(input.nonce)) {
      throw invalidToken('nonce');
    }
  } else if (claims.nonce && (!input.nonce || claims.nonce !== input.nonce)) {
    throw invalidToken('nonce');
  }

  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  if (!email) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Your account did not share an e-mail address. Please allow e-mail access and try again.',
      'AUTH_SOCIAL_EMAIL_MISSING',
    );
  }
  const emailVerified = isTrue(claims.email_verified);
  if (!emailVerified) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      'This e-mail address is not verified by the provider',
      'AUTH_SOCIAL_EMAIL_UNVERIFIED',
    );
  }

  const clean = (v?: string) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : undefined);
  return {
    provider: input.provider,
    providerUserId: String(claims.sub),
    email,
    emailVerified,
    isPrivateEmail: isTrue(claims.is_private_email),
    // name typed in the app wins; Google also has it in the token, Apple
    // hands it to the app only on the very first sign-in
    firstName: clean(input.firstName) ?? clean(claims.given_name),
    lastName: clean(input.lastName) ?? clean(claims.family_name),
    picture: typeof claims.picture === 'string' ? claims.picture : undefined,
    issuedAt: Number(claims.iat) || 0,
  };
};

// ------------------------------------------------------------ Apple tokens

const appleConfigured = () =>
  Boolean(
    config.social.apple_team_id &&
      config.social.apple_key_id &&
      config.social.apple_private_key &&
      config.social.token_secret,
  );

const appleClientSecret = (clientId: string) =>
  jwt.sign({}, config.social.apple_private_key as string, {
    algorithm: 'ES256',
    keyid: config.social.apple_key_id,
    issuer: config.social.apple_team_id,
    audience: 'https://appleid.apple.com',
    subject: clientId,
    expiresIn: '5m',
  });

const encKey = () =>
  crypto.createHash('sha256').update(String(config.social.token_secret)).digest();

export const encryptSecret = (plain: string) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
};

export const decryptSecret = (stored: string) => {
  const [v, iv, tag, data] = stored.split(':');
  if (v !== 'v1') throw new Error('unknown secret format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
};

/**
 * Exchanges Apple's one-time authorization code for a refresh token and
 * returns it encrypted. Best effort: sign-in never fails because of this.
 */
export const exchangeAppleAuthorizationCode = async (
  authorizationCode?: string,
): Promise<string | undefined> => {
  if (!authorizationCode || !appleConfigured()) return undefined;
  const clientId = config.social.apple_client_ids[0];
  try {
    const res = await fetch('https://appleid.apple.com/auth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: appleClientSecret(clientId),
        code: authorizationCode,
        grant_type: 'authorization_code',
      }),
    });
    const body = (await res.json()) as { refresh_token?: string; error?: string };
    if (!res.ok || !body.refresh_token) {
      console.warn('[social] Apple code exchange failed:', body.error || res.status);
      return undefined;
    }
    return encryptSecret(body.refresh_token);
  } catch (err) {
    console.warn('[social] Apple code exchange error:', (err as Error).message);
    return undefined;
  }
};

/** Revokes the user's Apple token (account deletion). Best effort. */
export const revokeAppleToken = async (encryptedRefreshToken?: string) => {
  if (!encryptedRefreshToken || !appleConfigured()) return false;
  const clientId = config.social.apple_client_ids[0];
  try {
    const res = await fetch('https://appleid.apple.com/auth/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: appleClientSecret(clientId),
        token: decryptSecret(encryptedRefreshToken),
        token_type_hint: 'refresh_token',
      }),
    });
    if (!res.ok) console.warn('[social] Apple revoke failed:', res.status);
    return res.ok;
  } catch (err) {
    console.warn('[social] Apple revoke error:', (err as Error).message);
    return false;
  }
};
