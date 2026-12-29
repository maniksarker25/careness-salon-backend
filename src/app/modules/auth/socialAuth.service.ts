/**
 * R-05 Google / Apple sign-in for customers and shop owners.
 *
 * Account resolution (identity comes only from the verified ID token):
 *  1. linked identity (provider + providerUserId)  -> sign in
 *  2. same e-mail, same role                         -> link identity, sign in
 *     (unverified e-mail account: its password is dropped, nobody proved it)
 *  3. same e-mail, other role                        -> AUTH_ROLE_MISMATCH
 *  4. nothing                                        -> create account (verified,
 *     no password, same profile + defaults as the e-mail sign-up)
 * Afterwards everything is identical to the e-mail login (same JWTs, device
 * registration, isShopInfoProvided / isProfileCompleted routing in the app).
 */
import httpStatus from 'http-status';
import config from '../../config';
import AppError from '../../error/appError';
import { EmailLang } from '../../utilities/emailLanguage';
import BusinessHour from '../bussinessHour/businessHour.model';
import Client from '../client/client.model';
import Customer from '../customer/customer.model';
import { upsertDevice } from '../device/device.service';
import Staff from '../staff/staff.model';
import { USER_ROLE } from '../user/user.constant';
import { TAuthProvider, TUser, TUserRole } from '../user/user.interface';
import { User } from '../user/user.model';
import { createDefaultBusinessHours } from '../user/user.services';
import { createToken } from '../user/user.utils';
import {
  exchangeAppleAuthorizationCode,
  revokeAppleToken,
  TSocialProvider,
  TVerifiedIdentity,
  verifySocialIdentity,
} from './socialAuth.verify';

export type TSocialLoginPayload = {
  provider: TSocialProvider;
  idToken: string;
  // optional on the sign-in screen: existing accounts keep their role
  role?: 'customer' | 'client';
  nonce?: string;
  authorizationCode?: string; // Apple, first sign-in
  firstName?: string;
  lastName?: string;
  playerId?: string;
  platform?: string;
};

const escapeRegex = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const emailFilter = (email: string) => ({
  email: { $regex: `^${escapeRegex(email)}$`, $options: 'i' },
});

const issueTokens = (user: { _id: unknown; email: string; role: string }) => {
  const jwtPayload = { id: String(user._id), email: user.email, role: user.role as TUserRole };
  return {
    accessToken: createToken(
      jwtPayload,
      config.jwt_access_secret as string,
      config.jwt_access_expires_in as string,
    ),
    refreshToken: createToken(
      jwtPayload,
      config.jwt_refresh_secret as string,
      config.jwt_refresh_expires_in as string,
    ),
  };
};

const roleMismatch = () =>
  new AppError(
    httpStatus.CONFLICT,
    'This e-mail address is already used by another account type',
    'AUTH_ROLE_MISMATCH',
  );

const assertUsable = (user: TUser) => {
  // admin accounts never sign in with Google / Apple
  if (user.role !== USER_ROLE.customer && user.role !== USER_ROLE.client) {
    throw roleMismatch();
  }
  if (user.isDeleted) {
    throw new AppError(httpStatus.FORBIDDEN, 'This user is already deleted', 'AUTH_ACCOUNT_DELETED');
  }
  if (user.status === 'blocked') {
    throw new AppError(httpStatus.FORBIDDEN, 'This user is blocked', 'AUTH_ACCOUNT_BLOCKED');
  }
};

const providerEntry = (id: TVerifiedIdentity): TAuthProvider => ({
  provider: id.provider,
  providerUserId: id.providerUserId,
  email: id.email,
  isPrivateEmail: id.isPrivateEmail,
  linkedAt: new Date(),
});

const profileIdOf = async (user: { _id: unknown; role: string }) => {
  const Model = user.role === USER_ROLE.customer ? Customer : Client;
  const profile = await (Model as typeof Customer).findOne({ user: user._id }).select('_id');
  if (!profile) {
    throw new AppError(httpStatus.NOT_FOUND, 'Profile not found');
  }
  return profile._id.toString();
};

const createAccount = async (
  id: TVerifiedIdentity,
  role: 'customer' | 'client',
  lang: EmailLang,
  appleRefreshToken?: string,
) => {
  if (!id.firstName || !id.lastName) {
    // app asks for the name and retries with the same ID token
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Please enter your first and last name',
      'AUTH_SOCIAL_NAME_REQUIRED',
    );
  }
  const user = await User.create({
    email: id.email,
    role,
    hasPassword: false,
    isVerified: true,
    // shop owners start inactive exactly like the e-mail sign-up
    isActive: role === USER_ROLE.customer,
    language: lang,
    authProviders: [providerEntry(id)],
    ...(appleRefreshToken ? { appleRefreshToken } : {}),
  });
  // no transaction (works without a replica set): undo the user on failure
  try {
    if (role === USER_ROLE.customer) {
      await Customer.create({
        user: user._id,
        firstName: id.firstName,
        lastName: id.lastName,
        email: id.email,
      });
    } else {
      const client = await Client.create({
        user: user._id,
        firstName: id.firstName,
        lastName: id.lastName,
        email: id.email,
      });
      await createDefaultBusinessHours(client._id);
    }
  } catch (err) {
    await Customer.deleteOne({ user: user._id });
    const client = await Client.findOneAndDelete({ user: user._id });
    if (client) await BusinessHour.deleteMany({ entityId: client._id });
    await User.deleteOne({ _id: user._id });
    throw err;
  }
  return user;
};

const isDuplicateKey = (err: unknown) => (err as { code?: number })?.code === 11000;

const resolveUser = async (
  id: TVerifiedIdentity,
  payload: TSocialLoginPayload,
  lang: EmailLang,
) => {
  // 1. identity already linked
  const linked = await User.findOne({
    authProviders: {
      $elemMatch: { provider: id.provider, providerUserId: id.providerUserId },
    },
  });
  if (linked) {
    if (payload.role && linked.role !== payload.role) throw roleMismatch();
    assertUsable(linked);
    if (payload.provider === 'apple' && payload.authorizationCode) {
      const token = await exchangeAppleAuthorizationCode(payload.authorizationCode);
      if (token) await User.updateOne({ _id: linked._id }, { appleRefreshToken: token });
    }
    return linked;
  }

  // 2./3. account with the same e-mail
  const existing = await User.findOne(emailFilter(id.email));
  if (existing) {
    if (payload.role && existing.role !== payload.role) throw roleMismatch();
    assertUsable(existing);
    if ((existing.authProviders || []).some((p) => p.provider === id.provider)) {
      // another Google / Apple account is already linked to this e-mail
      throw new AppError(
        httpStatus.CONFLICT,
        'A different account of this provider is already linked',
        'AUTH_SOCIAL_ALREADY_LINKED',
      );
    }
    const update: Record<string, unknown> = {
      $push: { authProviders: providerEntry(id) },
      $set: { isVerified: true },
    };
    if (!existing.isVerified) {
      // the password of a never-verified sign-up was not set by the e-mail
      // owner (pre-registration attack): drop it
      update.$set = { isVerified: true, hasPassword: false };
      update.$unset = { password: 1, verifyCode: 1 };
    }
    if (id.provider === 'apple') {
      const token = await exchangeAppleAuthorizationCode(payload.authorizationCode);
      if (token) (update.$set as Record<string, unknown>).appleRefreshToken = token;
    }
    await User.updateOne({ _id: existing._id }, update);
    return (await User.findById(existing._id))!;
  }

  // 4. new account
  if (!payload.role) {
    // app asks "customer or salon?" and retries with the same ID token
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Please choose whether you sign up as a customer or a salon',
      'AUTH_SOCIAL_ROLE_REQUIRED',
    );
  }
  const appleToken =
    id.provider === 'apple'
      ? await exchangeAppleAuthorizationCode(payload.authorizationCode)
      : undefined;
  try {
    return await createAccount(id, payload.role, lang, appleToken);
  } catch (err) {
    // two parallel first sign-ins: the other request created it
    if (isDuplicateKey(err)) {
      const again = await User.findOne({
        authProviders: {
          $elemMatch: { provider: id.provider, providerUserId: id.providerUserId },
        },
      });
      if (again) return again;
    }
    throw err;
  }
};

const socialLogin = async (payload: TSocialLoginPayload, lang: EmailLang = 'de') => {
  const identity = await verifySocialIdentity(payload);
  const user = await resolveUser(identity, payload, lang);

  const profileId = await profileIdOf(user);
  if (payload.playerId) {
    await upsertDevice(profileId, payload.playerId, payload.platform || 'android');
  }
  // the app routes new shop owners to "complete shop profile" with these
  let ownerState = {};
  if (user.role === USER_ROLE.client) {
    const client = await Client.findById(profileId).select('isShopInfoProvided');
    const totalStaff = await Staff.countDocuments({ shop: profileId });
    ownerState = { isShopInfoProvided: Boolean(client?.isShopInfoProvided), totalStaff };
  }
  return {
    ...issueTokens(user),
    isNewUser: user.createdAt > new Date(Date.now() - 60_000),
    ...ownerState,
  };
};

/** What the account screens need: password set? which providers linked? */
const getLoginMethods = async (userId: string) => {
  const user = await User.findById(userId).select('password authProviders');
  if (!user) throw new AppError(httpStatus.NOT_FOUND, 'User not found');
  return {
    hasPassword: Boolean(user.password),
    providers: (user.authProviders || []).map((p) => ({
      provider: p.provider,
      email: p.email,
      isPrivateEmail: Boolean(p.isPrivateEmail),
      linkedAt: p.linkedAt,
    })),
  };
};

const REAUTH_MAX_AGE_S = 10 * 60;

/**
 * Re-authentication for sensitive actions (account deletion) of accounts
 * without a password: a fresh ID token of a provider linked to this user.
 */
export const assertSocialReauth = async (
  user: TUser,
  input: { provider?: TSocialProvider; idToken?: string; nonce?: string },
) => {
  if (!input.provider || !input.idToken) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Please confirm with your Google or Apple account',
      'AUTH_REAUTH_REQUIRED',
    );
  }
  const id = await verifySocialIdentity({
    provider: input.provider,
    idToken: input.idToken,
    nonce: input.nonce,
  });
  const isLinked = (user.authProviders || []).some(
    (p) => p.provider === id.provider && p.providerUserId === id.providerUserId,
  );
  if (!isLinked) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      'This Google / Apple account is not linked to your account',
      'AUTH_REAUTH_MISMATCH',
    );
  }
  if (Date.now() / 1000 - id.issuedAt > REAUTH_MAX_AGE_S) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      'Please confirm again with your Google or Apple account',
      'AUTH_REAUTH_REQUIRED',
    );
  }
};

/** Account deletion: revoke the Apple token (guideline 5.1.1(v)). */
export const revokeSocialTokens = async (userId: unknown) => {
  const user = await User.findById(userId).select('+appleRefreshToken');
  if (user?.appleRefreshToken) await revokeAppleToken(user.appleRefreshToken);
};

const socialAuthServices = { socialLogin, getLoginMethods };
export default socialAuthServices;
