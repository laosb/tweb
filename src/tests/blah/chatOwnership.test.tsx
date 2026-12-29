// @vitest-environment jsdom
import {render} from 'solid-js/web';
import {afterEach, expect, it, vi} from 'vitest';
const managers = vi.hoisted(() => ({
  appChatsManager: {getChat: vi.fn(), isInChat: vi.fn()},
  appUsersManager: {resolveUsername: vi.fn()},
  appAccountManager: {blahChatIdentity: vi.fn()}
}));
vi.mock('@lib/rootScope', () => ({default: {managers: {}}}));
vi.mock('@lib/accounts/bindManagersToAccount', () => ({bindManagersToSession: () => managers}));
vi.mock('@lib/langPack', () => ({default: {format: (key: string) => key}, i18n: (key: string) => key}));
vi.mock('@components/section', () => ({default: (props: any) => <section>{props.children}</section>}));
vi.mock('@components/rowTsx', () => {
  const Part = (props: any) => <span>{props.children}</span>;
  const Row = (props: any) => <button type="button" onClick={() => props.clickable?.()}>{props.children}</button>;
  return {default: Object.assign(Row, {Icon: (): null => null, Title: Part, Subtitle: Part})};
});
import ChatIdentityOwnership from '@lib/blah/ChatIdentityOwnership';
import {chatIdentityError} from '@lib/blah/chatIdentityError';
import type {IdentityView} from '@lib/blah/identity';

afterEach(() => document.body.replaceChildren());

function show(identity: Partial<IdentityView>) {
  const {getChat, isInChat} = managers.appChatsManager;
  // This DC's chat 25 is another chat, which the account created; it is a member of 77 only.
  getChat.mockReset().mockImplementation(async(id: number) => ({_: 'channel', id, pFlags: id === 25 ? {creator: true} : {}}));
  isInChat.mockReset().mockImplementation(async(id: number) => id === 77);
  managers.appUsersManager.resolveUsername.mockReset().mockResolvedValue({_: 'channel', id: 77});
  render(() => <ChatIdentityOwnership identity={{id: 'resource', kind: 'channel', domain: 'news.example.org', account: '25', ...identity} as IdentityView}
    onClaimed={() => {}} />, document.body);
}

it('checks membership of this DC\'s number for a chat homed elsewhere, not its home\'s number', async() => {
  show({namespace: ''});
  await vi.waitFor(() => expect(document.body.textContent).toContain('BlahClaimChatOwnership'));
  expect(managers.appUsersManager.resolveUsername).toHaveBeenCalledWith('news.example.org');
  expect(managers.appChatsManager.getChat).not.toHaveBeenCalledWith(25);
  expect(managers.appChatsManager.isInChat).toHaveBeenCalledExactlyOnceWith(77);
});

it('uses the saved number of a chat hosted here', async() => {
  show({namespace: 'news-at-home'});
  await vi.waitFor(() => expect(managers.appChatsManager.isInChat).toHaveBeenCalledExactlyOnceWith(25));
  expect(managers.appUsersManager.resolveUsername).not.toHaveBeenCalled();
  // Already its creator: nothing to claim.
  expect(document.body.textContent).not.toContain('BlahClaimChatOwnership');
});

it('explains the runtime refusing the account\'s profile as a claim\'s actor', () => {
  expect(chatIdentityError(new Error('wrongHome'), true)).toBe('BlahChatActorWrongHome');
  expect(chatIdentityError(new Error('invalidProfile'), true)).toBe('BlahChatActorProfileInvalid');
  expect(chatIdentityError(new Error('wrongHome'))).toBe('wrongHome');
});
