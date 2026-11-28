import { appEventEmitter } from '../../events/eventEmitter';
import { errorLogger } from '../../shared/logger';
import {
  ENUM_NOTIFICATION_TYPE,
  NOTIFICATION_ACTION,
  NOTIFICATION_ENTITY,
} from './notification.enum';
import NotificationService from './notification.services';

type NotificationPayload = {
  receiver: string;
  title: string;
  message: string;
  image?: string;
  bookingId?: string;
  rescheduleDateTime?: Date;
  meta?: Record<string, unknown>;
};

const sendFromEvent = async (
  type: string,
  entity: string,
  payload: NotificationPayload,
) => {
  console.log(`Sending ${type} notification to ${payload.receiver}`);
  try {
    await NotificationService.sendNotification({
      receiver: payload.receiver,
      title: payload.title,
      message: payload.message,
      image: payload.image,
      type,
      entity,
      action: NOTIFICATION_ACTION.VIEW,
      entityId: payload.bookingId,
      bookingId: payload.bookingId,
      rescheduleDateTime: payload.rescheduleDateTime,
      meta: payload.meta || {},
    });
  } catch (err) {
    errorLogger.error(`${type} notification failed`, err);
  }
};

// booking events (created, confirmed, reschedule / cancel requests ...) are sent by
// booking.notifications.ts through the dispatcher, not through this emitter.

appEventEmitter.on('shop.registered', (payload: NotificationPayload) =>
  sendFromEvent(
    ENUM_NOTIFICATION_TYPE.SHOP_REGISTERED,
    NOTIFICATION_ENTITY.SHOP,
    payload,
  ),
);

appEventEmitter.on('shop.status.changed', (payload: NotificationPayload) =>
  sendFromEvent(
    ENUM_NOTIFICATION_TYPE.SHOP_STATUS_CHANGED,
    NOTIFICATION_ENTITY.SHOP,
    payload,
  ),
);

appEventEmitter.on('admin-fee.alert', (payload: NotificationPayload) =>
  sendFromEvent(
    ENUM_NOTIFICATION_TYPE.ADMIN_FEE_ALERT,
    NOTIFICATION_ENTITY.ADMIN_FEE,
    payload,
  ),
);

appEventEmitter.on('profile.fetched', (payload: NotificationPayload) =>
  sendFromEvent(
    ENUM_NOTIFICATION_TYPE.PROFILE_FETCHED,
    NOTIFICATION_ENTITY.USER,
    payload,
  ),
);
