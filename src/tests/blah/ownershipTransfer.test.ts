import '@helpers/peerIdPolyfill';

const mocks = vi.hoisted(() => ({confirm: vi.fn(), password: vi.fn(), toast: vi.fn(), editCreator: vi.fn()}));
vi.mock('@components/confirmationPopup', () => ({default: mocks.confirm}));
vi.mock('@components/popups/settledPasswordPopup', () => ({default: mocks.password}));
vi.mock('@components/popups/passwordCheckError', () => ({default: vi.fn(), isPasswordCheckError: () => false}));
vi.mock('@components/addChatUsers', () => ({getAddMembersErrorLangKey: () => 'Error.AnError'}));
vi.mock('@components/toast', () => ({toastNew: mocks.toast}));
vi.mock('@components/toastError', () => ({default: vi.fn()}));
vi.mock('@components/wrappers/peerTitle', () => ({default: async() => 'title'}));
vi.mock('@lib/langPack', () => ({i18n: (key: string) => key}));

import showTransferOwnershipPopup from '@components/popups/transferOwnership';

const transfer = () => showTransferOwnershipPopup({chatId: 100 as ChatId, userId: 7 as UserId,
  managers: {appChatsManager: {editCreator: mocks.editCreator, isBroadcast: async() => false}} as any});

beforeEach(() => Object.values(mocks).forEach((mock) => mock.mockReset().mockResolvedValue(undefined)));

const IDENTITY_ERRORS = ['CHAT_IDENTITY_REQUIRED', 'IDENTITY_PROOF_REQUIRED', 'IDENTITY_PROOF_INVALID'];

it.each(IDENTITY_ERRORS)('explains how a chat with an identity is handed over before asking anything (%s)', async(type) => {
  mocks.editCreator.mockRejectedValue({type});
  expect(await transfer()).toBe(false);
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({langPackKey: 'BlahChatHandover'});
  expect(mocks.confirm).not.toHaveBeenCalled();
});

it.each(IDENTITY_ERRORS)('explains it when the chat gets its identity meanwhile (%s)', async(type) => {
  mocks.editCreator.mockRejectedValue({type: 'PASSWORD_HASH_INVALID'});
  mocks.password.mockRejectedValue({type});
  expect(await transfer()).toBe(false);
  expect(mocks.confirm).toHaveBeenCalledOnce();
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({langPackKey: 'BlahChatHandover'});
});
