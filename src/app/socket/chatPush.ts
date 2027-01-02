/* eslint-disable no-console */
import { Server as IOServer } from 'socket.io';
import {
  deliverPush,
  resolveRecipient,
} from '../modules/notification/notification.dispatcher';
import {
  chatAttachmentText,
  NotifLang,
} from '../modules/notification/notification.i18n';
import { ChatProfileSummary } from './helper';

const MAX_PUSH_BODY_LENGTH = 100;

type ChatPushInput = {
  sender: ChatProfileSummary;
  senderModel: 'Customer' | 'Client';
  receiverId: string;
  conversationId: string;
  text: string;
  imageUrl: string[];
  videoUrl: string[];
  pdfUrl: string[];
};

const buildBody = (
  { text, imageUrl, videoUrl, pdfUrl }: ChatPushInput,
  lang: NotifLang,
) => {
  if (text) {
    return text.length > MAX_PUSH_BODY_LENGTH
      ? `${text.slice(0, MAX_PUSH_BODY_LENGTH - 1)}…`
      : text;
  }
  const t = chatAttachmentText[lang];
  if (imageUrl.length) return t.photo;
  if (videoUrl.length) return t.video;
  if (pdfUrl.length) return t.document;
  return t.generic;
};

/**
 * NEW_MESSAGE push, not stored in-app (chat has its own unread counters).
 * Skipped if this chat is open on any device. Never throws.
 */
export const sendChatPush = async (io: IOServer, input: ChatPushInput) => {
  try {
    const { sender, senderModel, receiverId, conversationId } = input;

    const receiverSockets = await io.in(receiverId).fetchSockets();
    const isViewingThisChat = receiverSockets.some(
      (receiverSocket) => receiverSocket.data?.activeChatWith === sender._id,
    );
    if (isViewingThisChat) return;

    // respects chat preference, language and quiet hours
    const recipient = await resolveRecipient({
      profileId: receiverId,
      role: senderModel === 'Client' ? 'customer' : 'client',
    });
    if (!recipient || !recipient.prefs.chat.push) return;

    await deliverPush(
      recipient,
      {
        title: sender.name || (recipient.language === 'de' ? 'Neue Nachricht' : 'New message'),
        body: buildBody(input, recipient.language),
        // a burst of messages in one chat replaces the previous push
        collapseId: `chat-${conversationId}`,
        data: {
          type: 'NEW_MESSAGE',
          conversationId,
          senderId: sender._id,
          senderModel,
        },
      },
      { dedupeKey: `chat_${conversationId}_${receiverId}` },
    );
  } catch (error) {
    console.error('sendChatPush error:', error);
  }
};
