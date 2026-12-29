// @vitest-environment jsdom
import {render} from 'solid-js/web';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

// A logout in the middle of an identity succession: Settings → Log Out is refused and offers to finish the
// update; the passcode screen's forced logout can't be refused and says what it loses.
const hoisted = vi.hoisted(() => ({
  managers: {appAccountManager: {blahSuccession: vi.fn()}, apiManager: {logOut: vi.fn()}, appWalletManager: {}},
  confirm: vi.fn(), succession: vi.fn(), held: vi.fn(), journal: vi.fn()
}));
vi.mock('@config/blah', () => ({default: {discovery: true}}));
vi.mock('@lib/rootScope', () => ({default: {managers: {}, myId: {toUserId: () => 1}}}));
vi.mock('@lib/accounts/bindManagersToAccount', () => ({bindManagersToSession: () => hoisted.managers}));
vi.mock('@lib/accounts/getCurrentAccount', () => ({getManagersSession: vi.fn(), isSessionLeaving: () => false, getCurrentAccount: () => 1}));
vi.mock('@lib/wallet/logoutLoss', () => ({readWalletLoss: async(): Promise<undefined> => undefined, describeWalletLoss: (): undefined => undefined}));
vi.mock('@components/confirmationPopup', () => ({default: hoisted.confirm}));
vi.mock('@lib/blah/SuccessionPopup', () => ({default: hoisted.succession}));
vi.mock('@lib/blah/successionHold', async(importOriginal) => ({...await importOriginal<object>(), successionHeldSlots: hoisted.held, heldJournal: hoisted.journal}));
vi.mock('@lib/langPack', () => ({i18n: (key: string) => key}));
import showLogOutPopup from '@components/popups/logOut';
import ForgotPasscodeDescription from '@lib/blah/ForgotPasscodeDescription';
import type {SuccessionStatus} from '@lib/blah/succession';

const cutoff = 1798761600;
const status = (fields: Partial<SuccessionStatus> = {}): SuccessionStatus => ({legacy: true, holder: true, cutoff, chats: [], ...fields});
const settle = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  hoisted.confirm.mockReset().mockResolvedValue(undefined);
  hoisted.succession.mockReset();
  hoisted.managers.apiManager.logOut.mockReset();
});
afterEach(() => document.body.replaceChildren());

it('logs out as upstream does while nothing has moved yet', async() => {
  hoisted.journal.mockResolvedValue(undefined);
  await showLogOutPopup();
  await settle();
  expect(hoisted.journal).toHaveBeenCalledWith(1);
  expect(hoisted.confirm).toHaveBeenCalledWith(expect.objectContaining({titleLangKey: 'LogOut'}));
  expect(hoisted.managers.apiManager.logOut).toHaveBeenCalledOnce();
  expect(hoisted.succession).not.toHaveBeenCalled();
});

it('refuses a logout once the names may serve the successor, says how far it got, and opens the update', async() => {
  hoisted.managers.appAccountManager.blahSuccession.mockResolvedValue(status({phase: 'signed'}));
  for(const [journal, text] of [
    [{phase: 'signed', moved: true}, 'BlahSuccessionLogoutHeld'], [{phase: 'transferred'}, 'BlahSuccessionLogoutHeld'],
    [{phase: 'signed', transferring: true}, 'BlahSuccessionLogoutPending'],
    [{phase: 'signed', publish: ['alice.example.org']}, 'BlahSuccessionLogoutPending']] as const) {
    hoisted.journal.mockResolvedValueOnce(journal);
    hoisted.confirm.mockClear();
    hoisted.succession.mockClear();
    await showLogOutPopup();
    await settle();
    expect(hoisted.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({titleLangKey: 'BlahSuccessionTitle',
      descriptionLangKey: text, button: {langKey: 'BlahSuccessionStart'}}));
    expect(hoisted.succession).toHaveBeenCalledWith({cutoff});
  }
  // A vault that can't be read holds it too.
  hoisted.journal.mockRejectedValueOnce(new Error('blocked'));
  hoisted.confirm.mockClear();
  await showLogOutPopup();
  await settle();
  expect(hoisted.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({descriptionLangKey: 'BlahSuccessionLogoutPending'}));
  expect(hoisted.managers.apiManager.logOut).not.toHaveBeenCalled();
});

it('warns on the passcode screen\'s forced logout while an account is held', async() => {
  hoisted.held.mockResolvedValueOnce([2]);
  const held = document.createElement('div');
  document.body.append(held);
  render(() => <ForgotPasscodeDescription />, held);
  await settle();
  expect(held.textContent).toBe('BlahSuccessionForgotPasscode' + 'PasscodeLock.LogoutPopup.Description');
  hoisted.held.mockResolvedValueOnce([]);
  const free = document.createElement('div');
  document.body.append(free);
  render(() => <ForgotPasscodeDescription />, free);
  await settle();
  expect(free.textContent).toBe('PasscodeLock.LogoutPopup.Description');
});
