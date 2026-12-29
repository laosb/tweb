import type {Chat} from '@layer';

/**
 * A chat identity's BlahDiem profile kind follows the band of the chat id it names: Telegram's
 * regular channel ids sign `channel`, the non-regular band above them (shared with monoforums,
 * where communities are numbered) signs `community`. A community numbered in the regular band
 * before that move keeps `channel`.
 */
export type ChatProfileKind = 'channel' | 'community';

/** First and one past the last id of the band; BlahDiem bounds `community` accounts by it. */
export const COMMUNITY_BAND_START = 1_002_147_483_649;
export const COMMUNITY_BAND_END = 3_000_000_000_000;

export function chatProfileKind(chatId: ChatId | string): ChatProfileKind {
  const id = Math.abs(Number(chatId));
  return id >= COMMUNITY_BAND_START && id < COMMUNITY_BAND_END ? 'community' : 'channel';
}

export function isChatProfileKind(kind: string): kind is ChatProfileKind {
  return kind === 'channel' || kind === 'community';
}

/** The kind a new identity proposes for this target: `communities.create` takes only `community`. */
export function changeProfileKind(change: {action: string, chatId?: ChatId}): ChatProfileKind {
  if(change.action === 'createCommunity') return 'community';
  return change.action === 'edit' ? chatProfileKind(change.chatId!) : 'channel';
}

/** Only a creator binds an identity; a monoforum wears its broadcast's. */
export function canBindChatIdentity(chat: Chat) {
  if(chat?._ === 'community') return !!chat.pFlags.creator;
  return chat?._ === 'channel' && !!chat.pFlags.creator && !chat.pFlags.monoforum;
}
