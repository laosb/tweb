import {describe, expect, it} from 'vitest';
import type {Chat} from '@layer';
import {canBindChatIdentity, changeProfileKind, chatProfileKind, COMMUNITY_BAND_END, COMMUNITY_BAND_START,
  isChatProfileKind} from '@lib/blah/chatProfileKind';

describe('chat identity kind by id band', () => {
  it.each([
    [1, 'channel'], [997_852_516_351, 'channel'], [1_002_147_483_648, 'channel'],
    [COMMUNITY_BAND_START, 'community'], ['1002147483649', 'community'], [2_999_999_999_999, 'community'],
    [COMMUNITY_BAND_END, 'channel'], [-COMMUNITY_BAND_START, 'community']
  ] as const)('signs %s as %s', (id, kind) => {
    expect(chatProfileKind(id as ChatId)).toBe(kind);
  });

  it('matches the band BlahDiem bounds community accounts by', () => {
    expect([COMMUNITY_BAND_START, COMMUNITY_BAND_END]).toEqual([1_002_147_483_649, 3_000_000_000_000]);
    expect(Number.isSafeInteger(COMMUNITY_BAND_END)).toBe(true);
  });

  it('accepts either chat kind and nothing else', () => {
    expect(['channel', 'community', 'user', 'bot', 'dc', 'stickerSet'].map(isChatProfileKind))
    .toEqual([true, true, false, false, false, false]);
  });

  it('proposes community for every new community and follows the id for an existing chat', () => {
    expect(changeProfileKind({action: 'createCommunity'})).toBe('community');
    expect(changeProfileKind({action: 'createChannel'})).toBe('channel');
    expect(changeProfileKind({action: 'createChat'})).toBe('channel');
    expect(changeProfileKind({action: 'edit', chatId: 2_000_000_000_000})).toBe('community');
    // A community numbered before the move keeps its regular-band id and its `channel` identity.
    expect(changeProfileKind({action: 'edit', chatId: 25})).toBe('channel');
  });

  it('lets only a creator bind, never a monoforum', () => {
    const channel = (pFlags: Chat.channel['pFlags']) => ({_: 'channel', id: 25, pFlags}) as Chat;
    expect(canBindChatIdentity(channel({creator: true}))).toBe(true);
    expect(canBindChatIdentity(channel({}))).toBe(false);
    expect(canBindChatIdentity(channel({creator: true, monoforum: true}))).toBe(false);
    expect(canBindChatIdentity({_: 'community', id: COMMUNITY_BAND_START, pFlags: {creator: true}} as Chat)).toBe(true);
    expect(canBindChatIdentity({_: 'community', id: COMMUNITY_BAND_START, pFlags: {}} as Chat)).toBe(false);
    expect(canBindChatIdentity({_: 'chat', id: 8, pFlags: {creator: true}} as Chat)).toBe(false);
    expect(canBindChatIdentity(undefined!)).toBe(false);
  });
});
