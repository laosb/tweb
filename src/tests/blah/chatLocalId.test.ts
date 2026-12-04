import {beforeEach, expect, it, vi} from 'vitest';
import {state} from './identityFixture';
import {chatIdentityForId} from '@lib/blah/identity';
import {forgetLocalChatIds} from '@lib/blah/chatLocalId';

const home = 'ab'.repeat(32) + ':1';
function hold(id: string, domain: string, metadata: object) {
  state.store.set('custody:chat:' + id, {});
  state.store.set('domain:' + id, domain);
  state.store.set('metadata:' + id, {kind: 'channel', ...metadata});
}

beforeEach(() => {
  state.store.clear();
  forgetLocalChatIds();
  // Hosted here: the saved number is this DC's own.
  hold('local', 'local.example.org', {chatId: 25, namespace: 'local-at-home', home});
  // Restored here for a chat homed on another DC: its saved number (also 25) is that home's.
  hold('foreign', 'news.example.org', {chatId: 25, namespace: '', home});
});

it('matches a chat hosted here by its saved number and never trusts a foreign home\'s number', async() => {
  const resolve = vi.fn().mockResolvedValue(77);
  expect((await chatIdentityForId(1, 25, resolve))?.id).toBe('local');
  expect(resolve).not.toHaveBeenCalled();
  state.store.delete('custody:chat:local');
  expect(await chatIdentityForId(1, 25, resolve)).toBeUndefined();
  expect(resolve).toHaveBeenCalledExactlyOnceWith('news.example.org');
});

it('finds a chat homed elsewhere by this DC\'s number for its domain, once per session', async() => {
  const resolve = vi.fn().mockResolvedValue(77);
  expect((await chatIdentityForId(1, 77, resolve))?.id).toBe('foreign');
  expect((await chatIdentityForId(1, 77, resolve))?.id).toBe('foreign');
  expect(resolve).toHaveBeenCalledExactlyOnceWith('news.example.org');
});

it('skips a chat whose domain does not resolve here and retries it next time', async() => {
  const resolve = vi.fn().mockRejectedValueOnce({type: 'USERNAME_NOT_OCCUPIED'}).mockResolvedValue(77);
  expect(await chatIdentityForId(1, 77, resolve)).toBeUndefined();
  expect((await chatIdentityForId(1, 77, resolve))?.id).toBe('foreign');
  expect(resolve).toHaveBeenCalledTimes(2);
});

it('treats custody saved for another DC\'s slot as homed elsewhere', async() => {
  hold('local', 'local.example.org', {chatId: 25, namespace: 'local-at-home', home: 'cd'.repeat(32) + ':1'});
  expect(await chatIdentityForId(1, 25, vi.fn().mockResolvedValue(77))).toBeUndefined();
});
