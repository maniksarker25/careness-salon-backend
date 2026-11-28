import express from 'express';
import auth from '../../middlewares/auth';
import { USER_ROLE } from '../user/user.constant';
import validateRequest from '../../middlewares/validateRequest';
import notificationController from './notification.controller';
import NotificationValidations from './notification.validation';
const router = express.Router();

router.get(
  '/get-all-notification',
  auth(
    USER_ROLE.superAdmin,
    USER_ROLE.admin,
    USER_ROLE.client,
    USER_ROLE.customer,
  ),
  notificationController.getAllNotification,
);
router.patch(
  '/see-notifications',
  auth(
    USER_ROLE.customer,
    USER_ROLE.superAdmin,
    USER_ROLE.admin,
    USER_ROLE.client,
  ),
  notificationController.seeNotification,
);
router.patch(
  '/see-single/:id',
  auth(
    USER_ROLE.customer,
    USER_ROLE.client,
    USER_ROLE.admin,
    USER_ROLE.superAdmin,
  ),
  notificationController.seeSingleNotification,
);
router.delete(
  '/delete/:id',
  auth(
    USER_ROLE.customer,
    USER_ROLE.client,
    USER_ROLE.admin,
    USER_ROLE.superAdmin,
  ),
  notificationController.deleteNotification,
);
router.get(
  '/unread-count',
  auth(
    USER_ROLE.superAdmin,
    USER_ROLE.admin,
    USER_ROLE.client,
    USER_ROLE.customer,
  ),
  notificationController.getUnreadCount,
);
router.get(
  '/preferences',
  auth(USER_ROLE.client, USER_ROLE.customer),
  notificationController.getPreferences,
);
router.patch(
  '/preferences',
  auth(USER_ROLE.client, USER_ROLE.customer),
  validateRequest(NotificationValidations.updatePreferencesSchema),
  notificationController.updatePreferences,
);
export const notificationRoutes = router;
