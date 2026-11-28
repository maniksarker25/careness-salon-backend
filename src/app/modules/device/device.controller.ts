import httpStatus from 'http-status';
import catchAsync from '../../utilities/catchasync';
import sendResponse from '../../utilities/sendResponse';
import { removeDevice } from './device.service';

const logout = catchAsync(async (req, res) => {
  await removeDevice(req.user.profileId?.toString(), req.body.playerId);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Device removed successfully',
    data: null,
  });
});

export const deviceController = { logout };
