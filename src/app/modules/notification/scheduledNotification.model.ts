import mongoose, { Schema } from 'mongoose';

export type ScheduledStatus = 'pending' | 'sent' | 'canceled';

// Outbox for notifications that must go out later (reminders, review requests,
// daily agenda, pushes held back by quiet hours). `key` makes scheduling and
// sending idempotent: inserting an existing key is a no-op.
const scheduledNotificationSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    type: { type: String, required: true },
    recipientUserId: { type: String, required: true }, // recipient profile id
    bookingId: { type: Schema.Types.ObjectId, ref: 'Booking', index: true },
    sendAt: { type: Date, required: true },
    payload: { type: Schema.Types.Mixed, default: {} },
    status: {
      type: String,
      enum: ['pending', 'sent', 'canceled'],
      default: 'pending',
    },
    attempts: { type: Number, default: 0 },
    lastError: { type: String },
    sentAt: { type: Date },
  },
  { timestamps: true },
);

scheduledNotificationSchema.index({ status: 1, sendAt: 1 });
// housekeeping: finished rows disappear after 60 days (keys of live rows are kept)
scheduledNotificationSchema.index(
  { updatedAt: 1 },
  {
    expireAfterSeconds: 60 * 24 * 3600,
    partialFilterExpression: { status: { $in: ['sent', 'canceled'] } },
  },
);

const ScheduledNotification = mongoose.model(
  'ScheduledNotification',
  scheduledNotificationSchema,
);

export default ScheduledNotification;
