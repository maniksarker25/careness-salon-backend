import Notification from '../modules/notification/notification.model';

const getAdminNotificationCount = async () => {
  const unseenCount = await Notification.countDocuments({
    seen: false,
    receiver: 'admin',
  });

  const latestNotification = await Notification.findOne({ receiver: 'admin' })
    .sort({ createdAt: -1 })
    .lean();

  return {
    unseenCount,
    latestNotification,
  };
};

export default getAdminNotificationCount;
