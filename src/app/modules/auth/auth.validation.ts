import { z } from 'zod';

const loginValidationSchema = z.object({
  body: z.object({
    email: z.string({ required_error: 'Email is required' }).email(),
    // phoneNumber: z.string({ required_error: 'Phone number is required' }),
    // no length rule on login: older accounts may have shorter passwords
    password: z.string({ required_error: 'Password is required' }).min(1),
  }),
});

const changePasswordValidationSchema = z.object({
  body: z.object({
    // empty for accounts without a password (Google / Apple sign-in)
    oldPassword: z.string().optional().default(''),
    newPassword: z.string({ required_error: 'New Password is required' }).min(8),
    confirmNewPassword: z
      .string({ required_error: 'Confirm new password is required' })
      .min(8),
  }),
});

// R-05 Google / Apple sign-in
const socialLoginValidationSchema = z.object({
  body: z
    .object({
      provider: z.enum(['google', 'apple']),
      idToken: z.string().min(20).max(8000),
      role: z.enum(['customer', 'client']).optional(),
      nonce: z.string().min(16).max(200).optional(),
      authorizationCode: z.string().max(2000).optional(),
      firstName: z.string().trim().max(60).optional(),
      lastName: z.string().trim().max(60).optional(),
      playerId: z.string().max(200).optional(),
      platform: z.string().max(20).optional(),
    })
    .strict(),
});

// refresh token validation schema -----------
const refreshTokenValidationSchema = z.object({
  cookies: z.object({
    refreshToken: z.string({ required_error: 'Refresh token is required' }),
  }),
});

// forget password validation schema
const forgetPasswordValidationSchema = z.object({
  body: z.object({
    email: z.string({ required_error: 'Email is required' }).email(),
  }),
});
// reset password validation schema
const resetPasswordValidationSchema = z.object({
  body: z.object({
    email: z.string({ required_error: 'Email is required' }).email(),
    password: z.string({ required_error: 'Password is required' }).min(8),
    confirmPassword: z.string({
      required_error: 'Confirm password is required',
    }).min(8),
  }),
});

const verifyResetOtpValidationSchema = z.object({
  body: z.object({
    email: z.string({ required_error: 'Email is required' }).email(),
    resetCode: z.number({
      required_error: 'Reset code is required',
      invalid_type_error: 'Reset code must be number',
    }),
  }),
});

const resendResetCodeValidationSchema = z.object({
  body: z.object({
    email: z.string({ required_error: 'Email is required' }).email(),
  }),
});

const authValidations = {
  socialLoginValidationSchema,
  loginValidationSchema,
  changePasswordValidationSchema,
  refreshTokenValidationSchema,
  forgetPasswordValidationSchema,
  resetPasswordValidationSchema,
  verifyResetOtpValidationSchema,
  resendResetCodeValidationSchema,
};

export default authValidations;
