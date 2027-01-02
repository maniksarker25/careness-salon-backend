import axios from 'axios';

import config from '../config';

interface INotificationPayload {
  playerIds: string[];
  message: string;
  heading?: string;
  url?: string;
  data?: object;
  collapseId?: string; // Same id replaces the previous push instead of stacking
}

const sendNotification = async ({
  playerIds,
  message,
  heading = 'Notification',
  url,
  data,
  collapseId,
}: INotificationPayload) => {
  console.log('Sending notification with payload:', playerIds);
  if (playerIds.length === 0) {
    console.error('No Player IDs provided.');
    return;
  }

  if (!config.onesignal.appId || !config.onesignal.apiKey) {
    console.error('OneSignal credentials are not configured.');
    return;
  }

  try {
    const payload = {
      app_id: config.onesignal.appId,
      include_subscription_ids: playerIds,
      target_channel: 'push',
      contents: { en: message },
      headings: { en: heading },
      url,
      data,
      ...(collapseId ? { collapse_id: collapseId } : {}),
    };

    const response = await axios.post(
      'https://api.onesignal.com/notifications',
      payload,
      {
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Key ${config.onesignal.apiKey}`,
        },
      },
    );

    console.log('Notification sent successfully:', response.data);
    return response.data;
  } catch (error) {
    if (axios.isAxiosError(error)) {
      console.error('Error sending notification:', {
        status: error.response?.status,
        data: error.response?.data,
        message: error.message,
      });
      return;
    }

    console.error('Error sending notification:', error);
  }
};

export default sendNotification;
