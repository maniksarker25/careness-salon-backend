import express from 'express';
import { z } from 'zod';
import auth from '../../middlewares/auth';
import validateRequest from '../../middlewares/validateRequest';
import { USER_ROLE } from '../user/user.constant';
import { deviceController } from './device.controller';

const router = express.Router();

const logoutSchema = z.object({
  body: z.object({
    playerId: z.string({ required_error: 'playerId is required' }).min(1),
  }),
});

// Called by the app on logout: stops pushes to this device for this account.
router.post(
  '/logout',
  auth(USER_ROLE.client, USER_ROLE.customer),
  validateRequest(logoutSchema),
  deviceController.logout,
);

export const deviceRoutes = router;
