/* eslint-disable no-unused-vars */
import { Model } from 'mongoose';
import { USER_ROLE } from './user.constant';

export type TChannelPref = { push: boolean; email: boolean };
// customer categories: bookings, reminders, reviews, chat
// shop owner (client) categories: newBookings, requests, dailyAgenda, reviews, payouts, chat
export type TNotificationPreferences = {
  bookings: TChannelPref;
  reminders: TChannelPref;
  reviews: TChannelPref;
  chat: TChannelPref;
  newBookings: TChannelPref;
  requests: TChannelPref;
  dailyAgenda: TChannelPref;
  payouts: TChannelPref;
  marketing: TChannelPref;
};

export type TAuthProvider = {
  provider: 'google' | 'apple';
  providerUserId: string;
  email?: string;
  isPrivateEmail?: boolean;
  linkedAt?: Date;
};

export interface TUser {
  // profileId: string;
  // id: string;
  _id: string;
  email: string;
  phoneNumber: string;
  password?: string;
  hasPassword?: boolean;
  authProviders?: TAuthProvider[];
  appleRefreshToken?: string;
  passwordChangedAt?: Date;
  role: 'customer' | 'client' | 'admin' | 'superAdmin';
  status: 'in-progress' | 'blocked';
  verifyCode: number;
  resetCode: number;
  isVerified: boolean;
  isResetVerified: boolean;
  codeExpireIn: Date;
  isActive: boolean;
  isDeleted: boolean;
  lastDataExportAt?: Date;
  language?: 'de' | 'en';
  timezoneOffset?: number;
  notificationPreferences?: TNotificationPreferences;
  updatedAt: Date;
  createdAt: Date;
}
export interface TLoginUser {
  email: string;
  password: string;
}

export interface UserModel extends Model<TUser> {
  // myStaticMethod(): number;
  isUserExists(email: string): Promise<TUser>;
  //   isUserDeleted(email: string): Promise<boolean>;
  //   isUserBlocked(email: string): Promise<boolean>;
  isPasswordMatched(
    plainPassword: string,
    hashPassword: string,
  ): Promise<TUser>;
  isJWTIssuedBeforePasswordChange(
    passwordChangeTimeStamp: Date,
    jwtIssuedTimeStamp: number,
  ): Promise<boolean>;
}

export type TUserRole = keyof typeof USER_ROLE;
