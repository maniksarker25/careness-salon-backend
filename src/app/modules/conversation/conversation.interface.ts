import { Types } from 'mongoose';

// Customer <-> shop owner chat; participants are PROFILE ids, not User ids
export type TChatParticipantModel = 'Customer' | 'Client';

export interface IConversation {
  // [customerOrClientId, customerOrClientId]; same order as participantsModel
  participants: Types.ObjectId[];
  participantsModel: TChatParticipantModel[];
  // sorted ids joined with ':'; unique per pair
  participantKey: string;
  lastMessage?: Types.ObjectId | null;
  // Used to sort the chat list without loading any messages
  lastMessageAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}
