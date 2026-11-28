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
 * Push notification (type NEW_MESSAGE) for a new chat message. Deliberately NOT
 * stored in the in-app notification list: chat has its own unread counters
 * (`totalUnseenConversation`) and one entry per message would flood the list.
 *
 * Skipped when the receiver currently has this exact chat open on any of their
 * connected devices (`socket.data.activeChatWith` is set by the `chat:open`
 * socket event). Never throws: a push problem must not affect message sending.
 */
export const sendChatPush = async (io: IOServer, input: ChatPushInput) => {
  try {
    const { sender, senderModel, receiverId, conversationId } = input;

    const receiverSockets = await io.in(receiverId).fetchSockets();
    const isViewingThisChat = receiverSockets.some(
      (receiverSocket) => receiverSocket.data?.activeChatWith === sender._id,
    );
    if (isViewingThisChat) return;

    // chat preference, the receiver's language and quiet hours (21:00-08:00:
    // the push is held back until 08:00, one per conversation)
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
