// @vitest-environment jsdom
import {render} from 'solid-js/web';
import {afterEach, expect, it, vi} from 'vitest';
const managers = vi.hoisted(() => ({
  appAccountManager: {blahSuccession: vi.fn()},
  passwordManager: {getState: vi.fn()}
}));
const password = vi.hoisted(() => vi.fn());
const reload = vi.hoisted(() => vi.fn());
vi.mock('@lib/rootScope', () => ({default: {managers: {}}}));
vi.mock('@lib/accounts/bindManagersToAccount', () => ({bindManagersToSession: () => managers}));
vi.mock('@lib/apiManagerProxy', () => ({default: {reloadEveryTab: reload}}));
vi.mock('@components/popups/password', () => ({passwordPopup: password}));
vi.mock('@components/popups/indexTsx', () => ({default: {}, createPopup: vi.fn(), usePopupContext: vi.fn()}));
vi.mock('@lib/langPack', () => ({
  default: {format: (key: string, _plain?: boolean, args?: string[]) => [key, ...(args || [])].join(' '),
    getDateTimeFormat: (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', {...options, timeZone: 'UTC'})},
  i18n: (key: string, args?: unknown[]) => [key, ...(args || [])].join(' ')
}));
vi.mock('@components/sidebarLeft/pendingSuggestionItem', () => ({SimpleSuggestion: (): null => null}));
vi.mock('@lib/blah/RecoveryWords', () => ({enterRecoveryWords: vi.fn()}));
vi.mock('@components/section', () => ({default: (props: any) => <section>{props.children}</section>}));
vi.mock('@components/buttonTsx', () => ({default: (props: any) =>
  <button type="button" disabled={props.disabled} onClick={() => props.onClick?.()}>{props.text}</button>}));
vi.mock('@components/rowTsx', () => {
  const Part = (props: any) => <span>{props.children}</span>;
  const Row = (props: any) => <div onClick={() => props.clickable?.()}>{props.children}</div>;
  return {default: Object.assign(Row, {Icon: (): null => null, Title: Part, Subtitle: Part})};
});
import {SuccessionFlow, successionStep} from '@lib/blah/SuccessionPopup';
import {successionOffer} from '@lib/blah/SuccessionSection';
import {successionBanner} from '@lib/blah/SuccessionSuggestion';
import selectPendingSuggestion from '@components/sidebarLeft/selectPendingSuggestion';
import type {SuccessionStatus} from '@lib/blah/succession';

const cutoff = 1798761600;
const date = '1 January 2027 at 00:00';
const status = (fields: Partial<SuccessionStatus> = {}): SuccessionStatus => ({legacy: true, holder: true, cutoff, chats: [], ...fields});
afterEach(() => document.body.replaceChildren());

it('ranks the banner\'s states and dates them with the runtime\'s cutoff, in the user\'s time zone', () => {
  const before = cutoff - 30 * 86_400;
  expect(successionBanner(status({phase: 'signed'}), before)).toMatchObject({key: 'BlahSuccessionResume', open: 'popup'});
  expect(successionBanner(status(), before)).toEqual({key: 'BlahSuccessionBanner', args: [date], open: 'popup', closable: true});
  expect(successionBanner(status({holder: false}), before)).toMatchObject({key: 'BlahSuccessionBannerSeedless', open: 'words'});
  expect(successionBanner(status({legacy: false, chats: ['a', 'b']}), before)).toEqual(
    {key: 'BlahSuccessionBannerChats', args: [2, date], open: 'identity', closable: true});
  expect(successionBanner(status({legacy: false}), before)).toBeUndefined();
  // Past the cutoff an unmigrated slot is signed out; nothing is offered.
  expect(successionBanner(status(), cutoff)).toBeUndefined();
  expect(selectPendingSuggestion({frozen: true, blahSuccession: true, notifications: true})).toBe('frozen');
  expect(selectPendingSuggestion({blahSuccession: true, notifications: true, passkey: true})).toBe('blahSuccession');
});

it('cannot be closed in the last week before the cutoff', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime((cutoff - 7 * 86_400 - 1) * 1000);
    expect(successionBanner(status())?.closable).toBe(true);
    vi.setSystemTime((cutoff - 7 * 86_400) * 1000);
    expect(successionBanner(status())?.closable).toBe(false);
  } finally { vi.useRealTimers(); }
});

it('offers the same actions in Blah Identity', () => {
  const before = cutoff - 86_400;
  expect(successionOffer(status(), before)).toBe('start');
  expect(successionOffer(status({holder: false}), before)).toBe('words');
  expect(successionOffer(status({phase: 'transferred'}), cutoff)).toBe('resume');
  expect(successionOffer(status(), cutoff)).toBe('retired');
  expect(successionOffer(status({legacy: false}), before)).toBeUndefined();
  expect(['explain', 'publish', 'confirm', 'done'].map((step, index) => successionStep(
    [status(), status({phase: 'signed'}), status({phase: 'transferred'}), status({done: true})][index]) === step)).toEqual([true, true, true, true]);
});

it('walks the popup from confirmation through the DC\'s password check to a reload', async() => {
  const answers: Record<string, SuccessionStatus> = {
    status: status(), start: status({phase: 'signed'}),
    transfer: status({phase: 'transferred', moved: true, publish: []}), commit: status({legacy: false, done: true})
  };
  managers.appAccountManager.blahSuccession.mockReset().mockImplementation(async({action, password}: any) => {
    if(action === 'commit' && !password) throw {type: 'SESSION_PASSWORD_NEEDED'};
    return answers[action];
  });
  managers.passwordManager.getState.mockResolvedValue({pFlags: {}});
  password.mockImplementation(async({callback}: any) => callback({_: 'inputCheckPasswordSRP'}));
  render(() => <SuccessionFlow cutoff={cutoff} />, document.body);
  await vi.waitFor(() => expect(document.body.textContent).toContain('BlahSuccessionExplain'));
  expect(document.body.textContent).toContain('1 / 3');
  document!.querySelector('button')!.click();
  await vi.waitFor(() => expect(document.body.textContent).toContain('BlahSuccessionDone'));
  expect(managers.appAccountManager.blahSuccession.mock.calls.map(([request]) => request.action))
  .toEqual(['status', 'start', 'transfer', 'commit', 'commit']);
  expect(managers.appAccountManager.blahSuccession).toHaveBeenLastCalledWith({action: 'commit', password: {_: 'inputCheckPasswordSRP'}, id: undefined});
  document!.querySelector('button')!.click();
  expect(reload).toHaveBeenCalledOnce();
});

it('shows the own domain to publish at, and the host\'s refusal with the journal kept', async() => {
  managers.appAccountManager.blahSuccession.mockReset().mockImplementation(async({action}: any) => {
    if(action === 'transfer') throw {type: 'successionUnsupported'};
    return status({phase: 'signed', publish: ['alice.example.org'], profile: [1]});
  });
  render(() => <SuccessionFlow cutoff={cutoff} id="chat" />, document.body);
  await vi.waitFor(() => expect(document.body.textContent).toContain('BlahSuccessionPublishOwn alice.example.org'));
  expect(document.body.textContent).toContain('2 / 3');
  [...document.querySelectorAll('button')].find((button) => button.textContent === 'BlahCheckPublication')!.click();
  await vi.waitFor(() => expect(document.body.textContent).toContain('BlahSuccessionHostUnsupported'));
  expect(managers.appAccountManager.blahSuccession).toHaveBeenCalledWith({action: 'transfer', id: 'chat'});
});

it('checks a set password before anything moves, and stops there when it is cancelled', async() => {
  const answers: Record<string, SuccessionStatus> = {
    status: status(), checkPassword: status(), start: status({phase: 'signed'}),
    transfer: status({phase: 'transferred', moved: true, publish: []}), commit: status({legacy: false, done: true})
  };
  managers.appAccountManager.blahSuccession.mockReset().mockImplementation(async({action}: any) => answers[action]);
  managers.passwordManager.getState.mockResolvedValue({pFlags: {has_password: true}});
  password.mockReset().mockRejectedValueOnce(undefined);
  render(() => <SuccessionFlow cutoff={cutoff} />, document.body);
  await vi.waitFor(() => expect(document.body.textContent).toContain('BlahSuccessionExplain'));
  document!.querySelector('button')!.click();
  await vi.waitFor(() => expect(password).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(document!.querySelector('button')!.disabled).toBe(false));
  expect(managers.appAccountManager.blahSuccession.mock.calls.map(([request]) => request.action)).toEqual(['status', 'status']);
  // Entered: checked by the DC first, then the update runs, and the DC's own check asks once more.
  password.mockImplementation(async({callback}: any) => callback({_: 'inputCheckPasswordSRP'}));
  document!.querySelector('button')!.click();
  await vi.waitFor(() => expect(document.body.textContent).toContain('BlahSuccessionDone'));
  expect(managers.appAccountManager.blahSuccession.mock.calls.map(([request]) => request.action).slice(2))
  .toEqual(['checkPassword', 'start', 'transfer', 'commit']);
  expect(managers.appAccountManager.blahSuccession).toHaveBeenCalledWith({action: 'checkPassword', password: {_: 'inputCheckPasswordSRP'}, id: undefined});
});

it('reloads the account when the finished popup is closed instead of confirmed', async() => {
  reload.mockReset();
  managers.appAccountManager.blahSuccession.mockReset().mockResolvedValue(status({phase: 'transferred'}));
  managers.passwordManager.getState.mockResolvedValue({pFlags: {}});
  const dispose = render(() => <SuccessionFlow cutoff={cutoff} />, document.body);
  await vi.waitFor(() => expect(document.body.textContent).toContain('BlahSuccessionConfirming'));
  managers.appAccountManager.blahSuccession.mockResolvedValue(status({legacy: false, done: true}));
  document!.querySelector('button')!.click();
  await vi.waitFor(() => expect(document.body.textContent).toContain('BlahSuccessionDone'));
  dispose();
  expect(reload).toHaveBeenCalledOnce();
});

it('offers to cancel the update while no host was asked to move the names', async() => {
  managers.appAccountManager.blahSuccession.mockReset().mockImplementation(async({action}: any) =>
    action === 'discard' ? status() : status({phase: 'signed', publish: []}));
  render(() => <SuccessionFlow cutoff={cutoff} />, document.body);
  await vi.waitFor(() => expect(document.body.textContent).toContain('BlahSuccessionMovingNames'));
  [...document.querySelectorAll('button')].find((button) => button.textContent === 'Cancel')!.click();
  await vi.waitFor(() => expect(document.body.textContent).toContain('BlahSuccessionExplain'));
  expect(managers.appAccountManager.blahSuccession).toHaveBeenLastCalledWith({action: 'discard', id: undefined});
  document.body.replaceChildren();
  managers.appAccountManager.blahSuccession.mockReset().mockResolvedValue(status({phase: 'signed', transferring: true, publish: []}));
  render(() => <SuccessionFlow cutoff={cutoff} />, document.body);
  await vi.waitFor(() => expect(document.body.textContent).toContain('BlahSuccessionMovingNames'));
  expect([...document.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['BlahSuccessionStart']);
});

it('reloads once a commit still in flight when the popup was closed is accepted', async() => {
  reload.mockReset();
  managers.appAccountManager.blahSuccession.mockReset().mockResolvedValue(status({phase: 'transferred'}));
  managers.passwordManager.getState.mockResolvedValue({pFlags: {}});
  const dispose = render(() => <SuccessionFlow cutoff={cutoff} />, document.body);
  await vi.waitFor(() => expect(document.body.textContent).toContain('BlahSuccessionConfirming'));
  let accept!: (value: SuccessionStatus) => void;
  managers.appAccountManager.blahSuccession.mockReturnValueOnce(new Promise((resolve) => accept = resolve));
  document!.querySelector('button')!.click();
  await vi.waitFor(() => expect(accept).toBeDefined());
  dispose();
  expect(reload).not.toHaveBeenCalled();
  accept(status({legacy: false, done: true}));
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
});
