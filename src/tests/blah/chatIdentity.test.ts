import '@helpers/peerIdPolyfill';
import type {Updates} from '@layer';
import {beforeEach, expect, it, vi} from 'vitest';
const mock = vi.hoisted(() => ({store: new Map<string, any>(), account: '', save: vi.fn(), diem: vi.fn(), publication: vi.fn(), verify: vi.fn(), identity: vi.fn()}));
vi.mock('@config/blah', () => ({getBlahConfig: () => ({home: {identity: 'home'}})}));
vi.mock('@lib/blah/identity', () => ({
  identityAction: mock.identity,
  numberIdentity: async(slot: number, account: string) => {
    if(mock.account && mock.account !== account) throw new Error('This identity belongs to another chat.');
    if(!mock.account) await mock.save(await mock.diem('account', {}, {account}, slot, 'channel'));
  },
  publicationPending: mock.publication,
  identityHome: () => 'home:1',
  chatHomedAtSlot: (_slot: number, entry: {namespace?: string, home?: string}) => !!entry.namespace && entry.home === 'home:1',
  withResourceIdentity: async(_slot: number, _id: string, action: (...args: any[]) => unknown) =>
    action({}, {account: mock.account, domains: ['news.example.org'], profile: [1]}, mock.save)
}));
vi.mock('@lib/blah/runtime', () => ({diemClient: async() => ({verifyProfile: mock.verify}), verifySignature: vi.fn()}));
vi.mock('@lib/blah/wasm', () => ({diem: mock.diem}));
vi.mock('@lib/blah/vault', () => ({stored: async(key: string, value?: unknown) => {
  if(value !== undefined) mock.store.set(key, value);
  return mock.store.get(key);
}}));
import {chatIdentityAction, ChatIdentityChange} from '@lib/blah/chatIdentity';
import {forgetLocalChatIds} from '@lib/blah/chatLocalId';

const chat = {_: 'channel', id: 25, title: 'News', pFlags: {creator: true}};
const updates = {_: 'updates', chats: [chat], users: [], updates: []} as unknown as Updates.updates;
const community = {_: 'community', id: 1_002_147_483_650, title: 'Hub', pFlags: {creator: true}};
function managers() {
  return {
    apiManager: {invokeApi: vi.fn().mockResolvedValue(updates)},
    apiUpdatesManager: {processUpdateMessage: vi.fn()},
    appChatsManager: {getChat: () => chat, getChannelInput: (id: number) => ({_: 'inputChannel', channel_id: id, access_hash: '1'}),
      getChannelInputPeer: (id: number) => ({_: 'inputPeerChannel', channel_id: id, access_hash: '1'}),
      onChatUpdated: vi.fn(), editTitle: vi.fn(), editAbout: vi.fn(), editPhoto: vi.fn()},
    appUsersManager: {getUserInput: (id: number) => ({_: 'inputUser', user_id: id})},
    appPeersManager: {getInputPeerById: (id: number) => ({_: 'inputPeerChannel', channel_id: -id})},
    appProfileManager: {modifyCachedFullChat: vi.fn()}
  };
}
function bind(manager: ReturnType<typeof managers>, change: ChatIdentityChange) {
  return chatIdentityAction(1, manager as any, {action: 'bind', id: 'resource', change});
}
beforeEach(() => {
  forgetLocalChatIds();
  mock.identity.mockReset().mockImplementation(async() => ({identity: {id: 'resource', account: mock.account}}));
  mock.store.clear(); mock.store.set('metadata:resource', {kind: 'channel'}); mock.account = '';
  mock.publication.mockReset().mockResolvedValue(false);
  mock.save.mockReset().mockImplementation(async(info) => { mock.account = info.account; });
  mock.diem.mockReset().mockImplementation(async(_op, _secret, extra) => extra);
  mock.verify.mockReset().mockResolvedValue({kind: 'channel', id: 'resource', home: {dc: 'home'}});
});

it('claims a bound chat for self with an empty password, its own proof and processed updates', async() => {
  const manager = managers();
  mock.store.set('metadata:resource', {kind: 'channel', chatId: 25, namespace: 'news-at-home', home: 'home:1'});
  await chatIdentityAction(1, manager as any, {action: 'claim', id: 'resource'});
  expect(manager.apiManager.invokeApi).toHaveBeenCalledWith('messages.editChatCreator', {
    peer: {_: 'inputPeerChannel', channel_id: 25, access_hash: '1'},
    user_id: {_: 'inputUserSelf'}, password: {_: 'inputCheckPasswordEmpty'}
  }, {blahResourceIdentity: 'resource', ignoreErrors: true, rawError: true});
  expect(manager.apiUpdatesManager.processUpdateMessage).toHaveBeenCalledWith(updates);
  expect(mock.diem).not.toHaveBeenCalled();
});

it('claims a chat homed on another DC by this DC\'s own number for it, resolved from its domain', async() => {
  const manager = managers();
  const resolveUsername = vi.fn().mockResolvedValue({_: 'channel', id: 77});
  Object.assign(manager.appUsersManager, {resolveUsername});
  // Restored here, the chat's saved number (25) is its home's; this DC knows it as 77.
  mock.store.set('metadata:resource', {kind: 'channel', chatId: 25, namespace: '', home: 'home:1'});
  mock.store.set('domain:resource', 'news.example.org');
  await chatIdentityAction(1, manager as any, {action: 'claim', id: 'resource'});
  await chatIdentityAction(1, manager as any, {action: 'claim', id: 'resource'});
  expect(manager.apiManager.invokeApi).toHaveBeenCalledWith('messages.editChatCreator', expect.objectContaining({
    peer: {_: 'inputPeerChannel', channel_id: 77, access_hash: '1'}}), expect.objectContaining({blahResourceIdentity: 'resource'}));
  expect(manager.apiManager.invokeApi.mock.calls.every(([, params]) => params.peer.channel_id === 77)).toBe(true);
  // One lookup per session.
  expect(resolveUsername).toHaveBeenCalledExactlyOnceWith('news.example.org');
  // Saved for another DC's slot, even a namespace does not make the saved number this DC's.
  forgetLocalChatIds(); manager.apiManager.invokeApi.mockClear();
  mock.store.set('metadata:resource', {kind: 'channel', chatId: 25, namespace: 'news-at-other', home: 'other:1'});
  await chatIdentityAction(1, manager as any, {action: 'claim', id: 'resource'});
  expect(manager.apiManager.invokeApi.mock.calls[0][1].peer.channel_id).toBe(77);
});

it('refuses to claim a chat homed elsewhere that does not resolve to a channel here', async() => {
  const manager = managers();
  Object.assign(manager.appUsersManager, {resolveUsername: vi.fn().mockResolvedValue({_: 'user', id: 77})});
  mock.store.set('metadata:resource', {kind: 'channel', chatId: 25, namespace: ''});
  mock.store.set('domain:resource', 'news.example.org');
  await expect(chatIdentityAction(1, manager as any, {action: 'claim', id: 'resource'})).rejects.toEqual({type: 'CHANNEL_INVALID'});
  expect(manager.apiManager.invokeApi).not.toHaveBeenCalled();
});

it('rejects an unattached identity before attempting a claim', async() => {
  const manager = managers();
  await expect(chatIdentityAction(1, manager as any, {action: 'claim', id: 'resource'})).rejects.toThrow('bound chat');
  expect(manager.apiManager.invokeApi).not.toHaveBeenCalled();
});

it('routes all channel creation flags through resource proof and processes updates', async() => {
  const manager = managers();
  const options = {title: 'News', about: 'Description', megagroup: true, address: 'Somewhere', geo_point: {_: 'inputGeoPoint', lat: 1, long: 2}} as const;
  const result = await bind(manager, {action: 'createChannel', options});
  expect(manager.apiManager.invokeApi).toHaveBeenCalledWith('channels.createChannel', options, {blahResourceIdentity: 'resource', ignoreErrors: true, rawError: true});
  expect(manager.apiUpdatesManager.processUpdateMessage).toHaveBeenCalledWith(updates);
  expect(result.result).toEqual({chatId: 25, missingInvitees: []});
  expect(mock.diem).toHaveBeenCalledWith('account', {}, {account: '25'}, 1, 'channel');
});

it('numbers a createChat migration with the supergroup id, preserving missing invitees', async() => {
  const manager = managers();
  const migrated = {...updates, chats: [{...chat, id: 99}, {_: 'chat', id: 8, pFlags: {deactivated: true}, migrated_to: {_: 'inputChannel', channel_id: 25}}, chat]};
  manager.apiManager.invokeApi.mockResolvedValue({updates: migrated, missing_invitees: [{user_id: 7}]} as any);
  const result = await bind(manager, {action: 'createChat', title: 'Group', userIds: [7]});
  expect(result.result).toEqual({chatId: 25, missingInvitees: [{user_id: 7}]});
  expect(mock.diem).toHaveBeenCalledWith('account', {}, {account: '25'}, 1, 'channel');
  expect(manager.apiManager.invokeApi).toHaveBeenCalledOnce();
});

it.each(['title', 'about', 'photo', 'toggle'] as const)('wraps the first %s edit and sends remaining fields normally', async(field) => {
  const manager = managers();
  const photo = {_: 'inputFile', id: '1', parts: 1, name: 'photo', md5_checksum: ''} as const;
  const change: ChatIdentityChange = {action: 'edit', chatId: 25, title: 'News',
    ...(field === 'title' ? {changedTitle: 'New', about: 'Text', photo} : field === 'about' ? {about: 'Text', photo} : field === 'photo' ? {photo} : {})};
  await bind(manager, change);
  const method = field === 'about' ? 'messages.editChatAbout' : field === 'photo' ? 'channels.editPhoto' : 'channels.editTitle';
  expect(manager.apiManager.invokeApi).toHaveBeenCalledWith(method, expect.anything(), expect.objectContaining({blahResourceIdentity: 'resource'}));
  expect(manager.apiManager.invokeApi).toHaveBeenCalledOnce();
  expect(manager.appChatsManager.editAbout).toHaveBeenCalledTimes(field === 'title' ? 1 : 0);
  expect(manager.appChatsManager.editPhoto).toHaveBeenCalledTimes(field === 'title' || field === 'about' ? 1 : 0);
});

it('accepts CHAT_NOT_MODIFIED only after confirming the same channel identity', async() => {
  const manager = managers();
  manager.apiManager.invokeApi.mockRejectedValueOnce({type: 'CHAT_NOT_MODIFIED'}).mockResolvedValueOnce([{id: '25', profile: [1]}] as any);
  expect((await bind(manager, {action: 'edit', chatId: 25, title: 'News'})).result!.chatId).toBe(25);
  expect(mock.verify).toHaveBeenCalled();
});

it('rejects a no-op without its own identity binding', async() => {
  const manager = managers();
  manager.apiManager.invokeApi.mockRejectedValueOnce({type: 'CHAT_NOT_MODIFIED'}).mockResolvedValueOnce([{id: '25', profile: [1]}] as any);
  mock.verify.mockResolvedValue({kind: 'channel', id: 'other', home: {dc: 'home'}});
  await expect(bind(manager, {action: 'edit', chatId: 25, title: 'News'})).rejects.toMatchObject({type: 'CHAT_NOT_MODIFIED'});
  expect(mock.diem).not.toHaveBeenCalled();
});

it.each([true, 'network'])('does not send an RPC when publication is %s', async(failure) => {
  const manager = managers();
  if(failure === true) mock.publication.mockResolvedValue(true);
  else mock.publication.mockRejectedValue(new Error('CORS'));
  await expect(bind(manager, {action: 'createChannel', options: {title: 'News', about: ''}})).rejects.toThrow(failure === true ? 'BLAH_PROFILE_NOT_PUBLISHED' : 'BLAH_PUBLICATION_CHECK_FAILED');
  expect(manager.apiManager.invokeApi).not.toHaveBeenCalled();
});

it('resumes after numbering failure without creating a second chat', async() => {
  const manager = managers();
  const change: ChatIdentityChange = {action: 'createChannel', options: {title: 'News', about: ''}};
  mock.diem.mockRejectedValueOnce(new Error('Could not save'));
  await expect(bind(manager, change)).rejects.toThrow('Could not save');
  expect(mock.store.get('metadata:resource')).toMatchObject({chatId: 25, title: 'News'});
  expect((await bind(manager, change)).result!.chatId).toBe(25);
  expect(manager.apiManager.invokeApi).toHaveBeenCalledOnce();
});


it('resumes pending numbering and applies newly edited fields without another proof', async() => {
  const manager = managers();
  mock.diem.mockRejectedValueOnce(new Error('Could not save'));
  await expect(bind(manager, {action: 'edit', chatId: 25, title: 'News', changedTitle: 'First title'})).rejects.toThrow('Could not save');
  await bind(manager, {action: 'edit', chatId: 25, title: 'News', changedTitle: 'Second title'});
  expect(manager.apiManager.invokeApi).toHaveBeenCalledOnce();
  expect(manager.appChatsManager.editTitle).toHaveBeenCalledWith(25, 'Second title');
  expect(mock.store.get('metadata:resource').title).toBe('Second title');
});

it('prepares hosted channel custody without a bot or user creation path', async() => {
  const request = {action: 'prepare', domain: 'news.id.example', phrase: 'recovery words', attempt: 'hosted',
    hosted: {domain: 'id.example', label: 'news'}} as const;
  await chatIdentityAction(2, managers() as any, request);
  expect(mock.identity).toHaveBeenCalledWith(2, {...request, action: 'create', kind: 'channel'});
});

it('creates a community with the proof, signed as a community identity', async() => {
  const manager = managers();
  mock.store.set('metadata:resource', {kind: 'channel', profileKind: 'community'});
  const created = {...updates, chats: [chat, community]};
  manager.apiManager.invokeApi.mockResolvedValue(created);
  const options = {title: 'Hub', hidden: true, peer: {_: 'inputPeerChannel', channel_id: 25, access_hash: '1'}} as const;
  const result = await bind(manager, {action: 'createCommunity', options});
  expect(manager.apiManager.invokeApi).toHaveBeenCalledExactlyOnceWith('communities.create', options,
    {blahResourceIdentity: 'resource', ignoreErrors: true, rawError: true});
  expect(manager.apiUpdatesManager.processUpdateMessage).toHaveBeenCalledWith(created);
  expect(result.result).toEqual({chatId: community.id, missingInvitees: []});
  expect(mock.store.get('metadata:resource')).toMatchObject({chatId: community.id, title: 'Hub'});
});

it.each([
  ['a channel identity for a new community', {}, {action: 'createCommunity', options: {title: 'Hub', peer: {_: 'inputPeerEmpty'}}}],
  ['a community identity for a new channel', {profileKind: 'community'}, {action: 'createChannel', options: {title: 'News', about: ''}}],
  ['a channel identity for a community-band id', {}, {action: 'edit', chatId: community.id, title: 'Hub'}],
  ['a community identity for a regular-band id', {profileKind: 'community'}, {action: 'edit', chatId: 25, title: 'News'}]
] as const)('refuses %s before any RPC', async(_name, metadata, change) => {
  const manager = managers();
  mock.store.set('metadata:resource', {kind: 'channel', ...metadata});
  await expect(bind(manager, change as ChatIdentityChange)).rejects.toThrow('another kind of chat');
  expect(manager.apiManager.invokeApi).not.toHaveBeenCalled();
});

it('binds an existing community by a no-op edit only after confirming its community identity', async() => {
  const manager = managers();
  manager.appChatsManager.getChat = () => community as any;
  mock.store.set('metadata:resource', {kind: 'channel', profileKind: 'community'});
  manager.apiManager.invokeApi.mockRejectedValueOnce({type: 'CHAT_NOT_MODIFIED'}).mockResolvedValueOnce([{id: String(community.id), profile: [1]}] as any);
  mock.verify.mockResolvedValue({kind: 'community', id: 'resource', home: {dc: 'home'}});
  expect((await bind(manager, {action: 'edit', chatId: community.id, title: 'Hub'})).result!.chatId).toBe(community.id);
  expect(manager.apiManager.invokeApi).toHaveBeenNthCalledWith(1, 'channels.editTitle', expect.anything(), expect.objectContaining({blahResourceIdentity: 'resource'}));
  // A `channel` profile at a community-band id is not this binding.
  manager.apiManager.invokeApi.mockRejectedValueOnce({type: 'CHAT_NOT_MODIFIED'}).mockResolvedValueOnce([{id: String(community.id), profile: [1]}] as any);
  mock.verify.mockResolvedValue({kind: 'channel', id: 'resource', home: {dc: 'home'}});
  mock.store.set('metadata:resource', {kind: 'channel', profileKind: 'community'});
  await expect(bind(manager, {action: 'edit', chatId: community.id, title: 'Hub'})).rejects.toMatchObject({type: 'CHAT_NOT_MODIFIED'});
});

it('refuses to bind a community the account did not create', async() => {
  const manager = managers();
  manager.appChatsManager.getChat = () => ({...community, pFlags: {}}) as any;
  mock.store.set('metadata:resource', {kind: 'channel', profileKind: 'community'});
  await expect(bind(manager, {action: 'edit', chatId: community.id, title: 'Hub'})).rejects.toThrow('CHAT_ADMIN_REQUIRED');
});

it('passes the proposed community kind through to custody creation', async() => {
  const request = {action: 'prepare', domain: 'hub.example.org', phrase: 'recovery words', attempt: 'community', profileKind: 'community'} as const;
  await chatIdentityAction(1, managers() as any, request);
  expect(mock.identity).toHaveBeenCalledWith(1, {...request, action: 'create', kind: 'channel'});
});
