import { getEmailLang } from '../../utilities/emailLanguage';
import httpStatus from 'http-status';
import catchAsync from '../../utilities/catchasync';
import sendResponse from '../../utilities/sendResponse';
import userServices from './user.services';
import { deleteAccountData, sendAccountExport } from './accountData.service';

const registerCustomer = catchAsync(async (req, res) => {
  const result = await userServices.registerCustomer(
    req?.body?.password,
    req?.body?.confirmPassword,
    req?.body?.customer,
    req?.body?.platform,
    req?.body?.playerId,
    getEmailLang(req),
  );
  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message:
      'Register successfull , please check your email for verification code',
    data: result,
  });
});

// register Client
const registerClient = catchAsync(async (req, res) => {
  const result = await userServices.registerClient(
    req?.body?.password,
    req.body.confirmPassword,
    req?.body?.client,
    getEmailLang(req),
  );
  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: 'Client register successfully',
    data: result,
  });
});

// register Admin
const registerAdmin = catchAsync(async (req, res) => {
  const result = await userServices.registerAdmin(
    req?.body?.password,
    req?.body?.admin,
  );
  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: 'Admin created successfully',
    data: result,
  });
});

// get me
const getMyProfile = catchAsync(async (req, res) => {
  const { email, role } = req.user;
  const result = await userServices.getMyProfile(email, role);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Successfully retrieved your data',
    data: result,
  });
});

const verifyCode = catchAsync(async (req, res) => {
  const result = await userServices.verifyCode(
    req?.body?.email,
    req?.body?.verifyCode,
  );
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Successfully verified your account with email',
    data: result,
  });
});
const resendVerifyCode = catchAsync(async (req, res) => {
  const result = await userServices.resendVerifyCode(
    req?.body?.email,
    getEmailLang(req),
  );
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Verify code send to your message inbox ',
    data: result,
  });
});

const blockUnblockUser = catchAsync(async (req, res) => {
  const result = await userServices.blockUnblockUser(
    req.params.id,
    req.body.status,
  );
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: `User successfully ${
      result?.status === 'blocked' ? 'blocked' : 'unblocked'
    }`,
    data: result,
  });
});
// L-06 (Art. 17 GDPR): personal data erased, statutory records blocked
const deleteAccount = catchAsync(async (req, res) => {
  const result = await deleteAccountData(
    { id: req.user.id, role: req.user.role },
    {
      password: req.body.password,
      provider: req.body.provider,
      idToken: req.body.idToken,
      nonce: req.body.nonce,
    },
  );
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: result.message,
    data: result,
  });
});

const exportAccountData = catchAsync(async (req, res) => {
  const result = await sendAccountExport({ id: req.user.id, role: req.user.role });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Your data export has been sent to your e-mail address.',
    data: result,
  });
});

const userController = {
  registerCustomer,
  registerClient,
  registerAdmin,
  getMyProfile,
  verifyCode,
  resendVerifyCode,
  blockUnblockUser,
  deleteAccount,
  exportAccountData,
};
export default userController;
