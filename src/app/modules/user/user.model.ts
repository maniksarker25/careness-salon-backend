import { Schema, model } from 'mongoose';
import { TUser, UserModel } from './user.interface';
import config from '../../config';
import bcrypt from 'bcrypt';
import formatPhoneNumber from '../../utilities/formatPhoneNumber';

const channelPref = (push: boolean, email: boolean) => ({
  _id: false,
  push: { type: Boolean, default: push },
  email: { type: Boolean, default: email },
});

const userSchema = new Schema<TUser>(
  {
    email: {
      type: String,
      // required: true,
      match: [
        // permissive: long TLDs (.info, .berlin) and "+" are valid addresses
        /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/,
        'Please provide a valid email address',
      ],
    },
    phoneNumber: {
      type: String,
      set: formatPhoneNumber,
    },
    // absent for accounts created with Google / Apple sign-in
    password: {
      type: String,
    },
    hasPassword: { type: Boolean, default: true },
    // R-05: linked Google / Apple identities
    authProviders: {
      type: [
        {
          _id: false,
          provider: { type: String, enum: ['google', 'apple'], required: true },
          providerUserId: { type: String, required: true },
          email: { type: String },
          isPrivateEmail: { type: Boolean, default: false },
          linkedAt: { type: Date, default: Date.now },
        },
      ],
      default: undefined,
    },
    // encrypted Apple refresh token, revoked on account deletion
    appleRefreshToken: { type: String, select: false },

    passwordChangedAt: {
      type: Date,
    },
    role: {
      type: String,
      enum: ['customer', 'client', 'admin', 'superAdmin'],
      required: true,
    },
    status: {
      type: String,
      enum: ['in-progress', 'blocked'],
      default: 'in-progress',
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    verifyCode: {
      type: Number,
    },
    resetCode: {
      type: Number,
    },
    isVerified: {
      type: Boolean,
      default: false,
    },
    isResetVerified: {
      type: Boolean,
      default: false,
    },
    codeExpireIn: {
      type: Date,
    },
    isDeleted: {
      type: Boolean,
      default: false,
    },
    // L-06: last GDPR data export (simple rate limit)
    lastDataExportAt: { type: Date },
    // captured from the app's Accept-Language / X-Timezone-Offset headers
    language: { type: String, enum: ['de', 'en'], default: 'de' },
    // minutes east of UTC; unset = Europe/Berlin
    timezoneOffset: { type: Number },
    notificationPreferences: {
      _id: false,
      bookings: channelPref(true, true),
      reminders: channelPref(true, false),
      reviews: channelPref(true, false),
      chat: channelPref(true, false),
      newBookings: channelPref(true, true),
      requests: channelPref(true, true),
      dailyAgenda: channelPref(true, false),
      payouts: channelPref(true, true),
      marketing: channelPref(false, false),
    },
  },
  {
    timestamps: true,
  },
);

userSchema.pre('save', async function (next) {
  // eslint-disable-next-line @typescript-eslint/no-this-alias
  const user = this;
  if (user.isModified('password') && user.password) {
    user.password = await bcrypt.hash(
      user.password,
      Number(config.bcrypt_salt_rounds),
    );
  }
  next();
});

// one account per Google / Apple identity
userSchema.index(
  { 'authProviders.provider': 1, 'authProviders.providerUserId': 1 },
  {
    unique: true,
    partialFilterExpression: { 'authProviders.providerUserId': { $exists: true } },
  },
);

userSchema.post('save', function (doc, next) {
  doc.password = '';
  next();
});
// statics method for check is user exists
userSchema.statics.isUserExists = async function (email: string) {
  return await User.findOne({ email }).select('+password');
};
// statics method for check password match  ----
userSchema.statics.isPasswordMatched = async function (
  plainPasswords: string,
  hashPassword: string,
) {
  if (!plainPasswords || !hashPassword) return false;
  return await bcrypt.compare(plainPasswords, hashPassword);
};
userSchema.statics.isJWTIssuedBeforePasswordChange = async function (
  passwordChangeTimeStamp,
  jwtIssuedTimeStamp,
) {
  const passwordChangeTime = new Date(passwordChangeTimeStamp).getTime() / 1000;

  return passwordChangeTime > jwtIssuedTimeStamp;
};
export const User = model<TUser, UserModel>('User', userSchema);
