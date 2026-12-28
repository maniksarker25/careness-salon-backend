import cron from 'node-cron';
import { Device } from './device.model';
export const upsertDevice = async (
  userId: string,
  playerId: string,
  platform?: string,
) => {
  if (!playerId) return;

  // A OneSignal subscription belongs to one account on this app install.
  // Delete its mapping to any previous account (e.g. a logout that never
  // reached the server), so that account's pushes stop here (Q4).
  await Device.deleteMany({ playerId, userId: { $ne: userId } });

  return await Device.findOneAndUpdate(
    { userId, playerId },
    {
      userId,
      playerId,
      platform,
      isActive: true,
      lastActiveAt: new Date(),
    },
    { upsert: true, new: true },
  );
};

export const deactivateDevice = async (userId: string, playerId: string) => {
  if (!playerId) return;

  await Device.findOneAndUpdate({ userId, playerId }, { isActive: false });
};

/** Deletes the push token of one device (logout). */
export const removeDevice = async (
  userId: string | undefined,
  playerId: string,
) => {
  if (!userId || !playerId) return;
  await Device.deleteMany({ userId, playerId });
};

cron.schedule('0 2 * * 0', async () => {
  try {
    console.log('Device cleanup cron started');

    const result = await Device.deleteMany({
      isActive: false,
      lastActiveAt: {
        $lt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      },
    });

    console.log(`Device cleanup done. Deleted: ${result.deletedCount}`);
  } catch (error) {
    console.error('Device cleanup cron failed:', error);
  }
});
