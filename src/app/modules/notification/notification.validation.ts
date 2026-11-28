import { z } from 'zod';

const channel = z
  .object({
    push: z.boolean().optional(),
    email: z.boolean().optional(),
  })
  .strict();

const updatePreferencesSchema = z.object({
  body: z
    .object({
      bookings: channel.optional(),
      reminders: channel.optional(),
      reviews: channel.optional(),
      chat: channel.optional(),
    })
    .strict(),
});

const NotificationValidations = { updatePreferencesSchema };

export default NotificationValidations;
