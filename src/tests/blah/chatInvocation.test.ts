import {beforeEach, expect, it, vi} from 'vitest';
import type MTPNetworker from '@lib/mtproto/networker';
const mock = vi.hoisted(() => ({lookup: vi.fn(), resource: vi.fn(), user: vi.fn(), bind: vi.fn(), diem: vi.fn(), kind: vi.fn()}));
vi.mock('@config/blah', () => ({getBlahConfig: () => ({home: {identity: 'home'}})}));
vi.mock('@lib/blah/identity', () => ({chatIdentityForId: mock.lookup, withResourceIdentity: mock.resource, withIdentity: mock.user,
  bindIdentity: mock.bind, identityDiemKind: mock.kind, followingDC: (_slot: number, call: () => unknown) => call()}));
vi.mock('@lib/blah/wasm', () => ({diem: mock.diem}));
import {invokeBlah, provenCall} from '@lib/blah/invoke';

const ownProfile = [7, 7, 7];

beforeEach(() => {
  mock.lookup.mockReset();
  mock.resource.mockReset().mockImplementation((_slot, _id, action) => action({domain: 'news.example.org'}));
  mock.user.mockReset().mockImplementation((_slot, action) => action({domain: 'alice.example.org'}, {profile: ownProfile}));
  mock.bind.mockReset().mockResolvedValue('alice.example.org');
  mock.diem.mockReset().mockResolvedValue({proof: [8, 9]});
  mock.kind.mockReset().mockImplementation(async(id?: string) => id ? 'community' : 'user');
});

const requests = [
  ['channels.deleteChannel', {channel: {_: 'inputChannel', channel_id: 25, access_hash: '1'}}],
  ['channels.deleteChannel', {channel: {_: 'inputChannelFromMessage', channel_id: 25, peer: {_: 'inputPeerSelf'}, msg_id: 2}}],
  ['messages.editChatCreator', {peer: {_: 'inputPeerChannel', channel_id: 25, access_hash: '1'},
    user_id: {_: 'inputUserSelf'}, password: {_: 'inputCheckPasswordEmpty'}}]
] as const;

it.each(requests)('automatically routes %s by its chat identity automatically from stored custody', async(method, params) => {
  const wrapApiCall = vi.fn().mockResolvedValue({data: [1], expires_at: 100});
  const networker = {dcId: 1, wrapApiCall, getIdentityBinding: () => ({keyID: '1', sessionID: '2'}), isStopped: () => false} as unknown as MTPNetworker;
  const identity = {id: 'chat-identity', domain: 'news.example.org'};
  mock.lookup.mockResolvedValue(identity);
  await invokeBlah(1, networker, method, params, {});
  expect(mock.lookup).toHaveBeenCalledWith(1, 25, expect.any(Function));
  expect(wrapApiCall.mock.calls.map(([method]) => method)).toEqual(['blah.requestIdentityChallenge', 'blah.invokeWithIdentityProof']);
  expect(wrapApiCall).toHaveBeenLastCalledWith('blah.invokeWithIdentityProof', expect.anything(), expect.objectContaining({blahResourceIdentity: identity.id}));
  expect(mock.resource).toHaveBeenCalledWith(1, identity.id, expect.any(Function), false);
  // The proof is signed as the kind the chat identity's custody holds, e.g. a community's.
  expect(mock.kind).toHaveBeenCalledWith(identity.id);
  expect(mock.diem).toHaveBeenCalledWith('prove', expect.anything(), expect.objectContaining({challengeKind: 'invocation'}), 1, 'community');
  // Relayed to a chat homed elsewhere, the runtime signs v2 naming the slot's own user as the actor.
  expect(mock.user).toHaveBeenCalledWith(1, expect.any(Function), false);
  expect(mock.diem.mock.calls[0][2].actorProfile).toBe(ownProfile);
  wrapApiCall.mockClear();
  mock.user.mockClear();
  mock.lookup.mockResolvedValue(undefined);
  const options = {ignoreErrors: true} as const;
  await invokeBlah(1, networker, method, params, options);
  expect(wrapApiCall).toHaveBeenCalledExactlyOnceWith(method, params, options);
  expect(mock.user).not.toHaveBeenCalled();
});

function connection() {
  const wrapApiCall = vi.fn().mockResolvedValue({data: [1], expires_at: 100});
  return {wrapApiCall, networker: {dcId: 1, wrapApiCall, getIdentityBinding: () => ({keyID: '1', sessionID: '2'}), isStopped: () => false} as unknown as MTPNetworker};
}

it('names no actor in the account\'s own proofs', async() => {
  const {networker} = connection();
  await provenCall(1, networker, 'account.getAuthorizations', {});
  expect(mock.bind).toHaveBeenCalledWith(1);
  // The account signs with its own identity once; no separate profile read.
  expect(mock.user).toHaveBeenCalledExactlyOnceWith(1, expect.any(Function));
  expect(mock.diem).toHaveBeenCalledExactlyOnceWith('prove', expect.anything(), expect.objectContaining({challengeKind: 'invocation', actorProfile: null}), 1, 'user');
});

it('fails before requesting a challenge when the slot\'s own profile cannot be read', async() => {
  const {networker, wrapApiCall} = connection();
  mock.lookup.mockResolvedValue({id: 'chat-identity', domain: 'news.example.org'});
  mock.user.mockRejectedValue(new Error('This account slot belongs to another identity.'));
  await expect(invokeBlah(1, networker, 'messages.editChatCreator', requests[2][1], {})).rejects.toThrow('another identity');
  expect(wrapApiCall).not.toHaveBeenCalled();
  expect(mock.diem).not.toHaveBeenCalled();
});

it('resolves a chat homed elsewhere to this DC\'s number through its domain', async() => {
  const {networker, wrapApiCall} = connection();
  wrapApiCall.mockResolvedValueOnce({_: 'contacts.resolvedPeer', peer: {_: 'peerChannel', channel_id: 77}, chats: [], users: []});
  mock.lookup.mockImplementation(async(_slot, _chatId, resolve) => {
    expect(await resolve('news.example.org')).toBe(77);
    return undefined;
  });
  await invokeBlah(1, networker, ...requests[0], {});
  expect(wrapApiCall).toHaveBeenNthCalledWith(1, 'contacts.resolveUsername', {username: 'news.example.org'}, {ignoreErrors: true});
  // No chat identity matched: the call goes out unproven, for the server to refuse.
  expect(wrapApiCall).toHaveBeenLastCalledWith(...requests[0], {});
});

it('signs with a named chat identity without looking one up', async() => {
  const {networker, wrapApiCall} = connection();
  await invokeBlah(1, networker, ...requests[2], {blahResourceIdentity: 'chat-identity'});
  expect(mock.lookup).not.toHaveBeenCalled();
  expect(mock.resource).toHaveBeenCalledWith(1, 'chat-identity', expect.any(Function), false);
  expect(wrapApiCall).toHaveBeenLastCalledWith('blah.invokeWithIdentityProof', expect.anything(), expect.objectContaining({blahResourceIdentity: 'chat-identity'}));
});
