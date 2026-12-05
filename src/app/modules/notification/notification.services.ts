/* eslint-disable @typescript-eslint/ban-ts-comment */
/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { JwtPayload } from 'jsonwebtoken';
import QueryBuilder from '../../builder/QueryBuilder';
import sendPushNotification from '../../helper/sendPushNotification';
import { USER_ROLE } from '../user/user.constant';
import Notification from './notification.model';

import mongoose from 'mongoose';
import { Device } from '../device/device.model';
import { User } from '../user/user.model';
import {
  PREFERENCE_CATEGORIES,
  preferencesForRole,
} from './notification.dispatcher';
import AppError from '../../error/appError';
import Booking from '../booking/booking.model';
import { ENUM_BOOKING_STATUS } from '../../utilities/enum';

const REQUEST_NOTIFICATION_TYPES = new Set([
  'BOOKING_RESCHEDULE_REQUESTED',
  'BOOKING_CANCEL_REQUESTED',
  'RESCHEDULE_REQUESTED',
  'CANCEL_REQUESTED',
  'cancel-booking',
  'reschedule-booking',
]);

/**
 * Adds `actionable` to every notification of the page: true only for
 * reschedule/cancel request notifications whose booking is still `booked`,
 * starts in the future and whose request is still open. One Booking query.
 */
const withActionable = async (notifications: any[]) => {
  const items = notifications.map((n) => (n?.toObject ? n.toObject() : n));
  const isRequest = (n: any) =>
    REQUEST_NOTIFICATION_TYPES.has(n.type) ||
    REQUEST_NOTIFICATION_TYPES.has(n.data?.meta?.eventType);
  const bookingIds = [
    ...new Set(
      items
        .filter((n) => isRequest(n) && n.bookingId)
        .map((n) => n.bookingId.toString()),
    ),
  ];
  const bookings = bookingIds.length
    ? await Booking.find({ _id: { $in: bookingIds } })
        .select('status startTime pendingRequest')
        .lean()
    : [];
  const byId = new Map<string, any>(bookings.map((b: any) => [String(b._id), b]));
  const now = Date.now();
  return items.map((n) => {
    let actionable = false;
    if (isRequest(n) && n.bookingId && !n.requestStatus) {
      const b = byId.get(n.bookingId.toString());
      if (
        b &&
        b.status === ENUM_BOOKING_STATUS.BOOKED &&
        new Date(b.startTime).getTime() > now
      ) {
        const req = b.pendingRequest;
        const open =
          req && (!req.expiresAt || new Date(req.expiresAt).getTime() > now);
        const linked =
          open &&
          (!req.notificationId ||
            !n._id ||
            req.notificationId.toString() === n._id.toString());
        // new-style requests must still be open on the booking; legacy ones
        // (no eventType, created before pendingRequest) are answered by deletion
        actionable = n.data?.meta?.eventType ? Boolean(linked) : !open || Boolean(linked);
      }
    }
    return { ...n, actionable };
  });
};
const getAllNotificationFromDB = async (
  query: Record<string, any>,
  user: JwtPayload,
) => {
  const receiver =
    user?.role === USER_ROLE.superAdmin || user?.role === USER_ROLE.admin
      ? USER_ROLE.admin
      : user?.profileId;

  const notificationQuery = new QueryBuilder(
    Notification.find({ receiver }),
    query,
  )
    .search(['title'])
    .filter()
    .sort()
    .paginate()
    .fields();

  const result = await withActionable(await notificationQuery.modelQuery);
  const meta = await notificationQuery.countTotal();

  const unreadCount = await Notification.countDocuments({
    receiver,
    isRead: false,
  });

  return {
    meta: {
      ...meta,
      unreadCount,
    },
    result,
  };
};

const seeNotification = async (user: JwtPayload) => {
  let result;

  console.log('User Info:', user); // Debug log
  if (user?.role === USER_ROLE.superAdmin || user?.role === USER_ROLE.admin) {
    result = await Notification.updateMany(
      { receiver: USER_ROLE.admin },
      { isRead: true },
      { runValidators: true },
    );
    // const adminUnseenNotificationCount = await getAdminNotificationCount();
    //@ts-ignore
    // global.io.emit('admin-notifications', adminUnseenNotificationCount);
  }
  if (user?.role !== USER_ROLE.superAdmin && user?.role !== USER_ROLE.admin) {
    result = await Notification.updateMany(
      { receiver: user?.profileId },
      { isRead: true },
      { runValidators: true },
    );
  }
  //   const updatedNotificationCount = await getUnseenNotificationCount(
  //     user?.userId,
  //   );
  //@ts-ignore
  //   global.io.to(user?.userId).emit('notifications', updatedNotificationCount);
  return result;
};
const seeSingleNotification = async (
  notificationId: string,
  user: JwtPayload,
) => {
  if (!mongoose.Types.ObjectId.isValid(notificationId)) {
    throw new Error('Invalid Notification ID');
  }

  const filter: any = {
    _id: new mongoose.Types.ObjectId(notificationId),
  };

  // Security: ensure user can only update their own notification
  if (user?.role === USER_ROLE.superAdmin || user?.role === USER_ROLE.admin) {
    filter.receiver = USER_ROLE.admin;
  } else {
    filter.receiver = user?.profileId;
  }

  const result = await Notification.findOneAndUpdate(
    filter,
    { isRead: true },
    { new: true, runValidators: true },
  );

  return result;
};
const sendNotification = async ({
  receiver,
  title,
  message,
  type,
  entity,
  action = 'VIEW',
  entityId,
  meta = {},
  image,
  bookingId,
  dedupeKey,
  rescheduleDateTime,
}: any) => {
  const notificationData = {
    receiver,
    title,
    message,
    type,
    image,
    bookingId: bookingId || meta?.bookingId,
    rescheduleDateTime,
    data: {
      entity,
      action,
      entityId,
      meta,
    },
    ...(dedupeKey ? { dedupeKey } : {}),
  };
  const notification = dedupeKey
    ? await Notification.findOneAndUpdate(
        { dedupeKey },
        { $setOnInsert: notificationData },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      )
    : await Notification.create(notificationData);

  console.log(`Notification created for ${receiver}: ${title} - ${message}`);

  const userId = receiver.toString();

  // const io = getIO();
  // const online = isUserOnline(userId);

  // 1. REALTIME (socket)
  // if (online) {
  //   console.log(`User ${userId} is online. Sending real-time notification.`);
  //   io.to(userId).emit('notification', notification);
  //   io.to(userId).emit('notifications', {
  //     unseenCount: await Notification.countDocuments({
  //       receiver: userId,
  //       isSeen: false,
  //     }),
  //     latestNotification: notification,
  //   });
  //   return notification;
  // }

  console.log(`User ${userId} is offline. Sending push notification.`);

  // 2. OFFLINE PUSH (NEW SYSTEM)
  const devices = await Device.find({
    userId: receiver,
    isActive: true,
  }).select('playerId');

  const playerIds = devices.map((d) => d.playerId).filter(Boolean);

  console.log(
    `Sending push notification to ${playerIds.length} devices for user ${userId}`,
  );

  if (playerIds.length > 0) {
    await sendPushNotification({
      playerIds,
      message,
      heading: title,
      data: {
        entity,
        action,
        entityId,
        ...meta,
      },
    });
  }

  return notification;
};

const deleteSingleNotification = async (
  notificationId: string,
  user: JwtPayload,
) => {
  if (!mongoose.Types.ObjectId.isValid(notificationId)) {
    throw new Error('Invalid Notification ID');
  }

  const filter: any = {
    _id: new mongoose.Types.ObjectId(notificationId),
  };

  // ensure user can only delete their own notifications
  if (user?.role === USER_ROLE.superAdmin || user?.role === USER_ROLE.admin) {
    filter.receiver = USER_ROLE.admin;
  } else {
    filter.receiver = user?.profileId;
  }

  const result = await Notification.findOneAndDelete(filter);

  if (!result) {
    throw new Error('Notification not found or already deleted');
  }

  return result;
};

const notificationReceiver = (user: JwtPayload) =>
  user?.role === USER_ROLE.superAdmin || user?.role === USER_ROLE.admin
    ? USER_ROLE.admin
    : user?.profileId;

const getUnreadCount = async (user: JwtPayload) => ({
  count: await Notification.countDocuments({
    receiver: notificationReceiver(user),
    isRead: false,
  }),
});

const preferenceRole = (user: JwtPayload) =>
  user?.role === USER_ROLE.client ? 'client' : 'customer';

const getPreferences = async (user: JwtPayload) => {
  const account: any = await User.findById(user.id)
    .select('notificationPreferences')
    .lean();
  return preferencesForRole(
    account?.notificationPreferences,
    preferenceRole(user),
  );
};

const updatePreferences = async (
  user: JwtPayload,
  changes: Record<string, { push?: boolean; email?: boolean }>,
) => {
  const allowed: string[] = PREFERENCE_CATEGORIES[preferenceRole(user)];
  const unknown = Object.keys(changes).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new AppError(
      400,
      `Unknown notification categories: ${unknown.join(', ')}`,
      'NOTIFICATION_UNKNOWN_CATEGORY',
    );
  }
  const set: Record<string, boolean> = {};
  for (const [category, channels] of Object.entries(changes)) {
    for (const [channel, value] of Object.entries(channels || {})) {
      if (typeof value === 'boolean') {
        set[`notificationPreferences.${category}.${channel}`] = value;
      }
    }
  }
  if (Object.keys(set).length > 0) {
    await User.updateOne({ _id: user.id }, { $set: set });
  }
  return getPreferences(user);
};

const NotificationService = {
  getUnreadCount,
  getPreferences,
  updatePreferences,
  getAllNotificationFromDB,
  seeNotification,
  sendNotification,
  seeSingleNotification,
  deleteSingleNotification,
};

export default NotificationService;
