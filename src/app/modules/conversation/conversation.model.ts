import { model, Schema } from 'mongoose';
import { IConversation } from './conversation.interface';

const conversationSchema = new Schema<IConversation>(
  {
    participants: [
      {
        type: Schema.Types.ObjectId,
        required: true,
        refPath: 'participantsModel',
      },
    ],
    participantsModel: [
      {
        type: String,
        required: true,
        enum: ['Customer', 'Client'],
      },
    ],
    participantKey: {
      type: String,
      required: true,
    },
    lastMessage: {
      type: Schema.Types.ObjectId,
      ref: 'Message',
      default: null,
    },
    lastMessageAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true },
);

// One conversation per pair; partial filter skips legacy docs (see scripts/migrateChat.ts)
conversationSchema.index(
  { participantKey: 1 },
  {
    unique: true,
    partialFilterExpression: { participantKey: { $type: 'string' } },
  },
);
// Chat list of a user, newest first
conversationSchema.index({ participants: 1, lastMessageAt: -1, updatedAt: -1 });

const Conversation = model<IConversation>('Conversation', conversationSchema);

export default Conversation;
