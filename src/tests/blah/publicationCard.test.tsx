// @vitest-environment jsdom
import {render} from 'solid-js/web';
import {afterEach, expect, it, vi} from 'vitest';
vi.mock('@lib/langPack', () => ({default: {format: (key: string) => key}, i18n: (key: string) => key}));
vi.mock('@components/buttonTsx', () => ({default: (props: any) =>
  <button type="button" disabled={props.disabled} onClick={() => props.onClick?.()}>{props.text}</button>}));
vi.mock('@/pages/AuthCard', () => ({default: (props: any) => <div>{props.children}</div>}));
vi.mock('@components/mediaHeader', () => ({default: Object.assign((): null => null, {Title: (): null => null})}));
vi.mock('@lib/blah/IdentityInput', () => ({default: (): null => null}));
vi.mock('@lib/blah/RecoveryWords', () => ({splitWords: vi.fn()}));
vi.mock('@lib/blah/profileFiles', () => ({exportProfile: vi.fn()}));
vi.mock('@lib/blah/HostedNameChooser', () => ({HostedNameChooser: () => <p>chooser</p>}));
import {BlahPublicationCard} from '@/pages/cards/BlahIdentityCards';
import type {IdentityView} from '@lib/blah/identity';

const hostedNames = {domain: 'dc.example.org', held: ['@'], proofs: {}};
const action = vi.fn();
const onReady = vi.fn(async() => {});
let dispose: () => void;
function show(fields: Partial<IdentityView>) {
  dispose = render(() => <BlahPublicationCard identity={{domain: 'dc.example.org', ...fields} as IdentityView}
    action={action} onReady={onReady} />, document.body);
}
async function signIn() {
  [...document.querySelectorAll('button')].find((button) => button.textContent === 'BlahSignIn')!.click();
  await vi.waitFor(() => expect(document.querySelector('button:disabled')).toBeNull());
}
afterEach(() => { dispose(); document.body.replaceChildren(); vi.clearAllMocks(); });

it('asks for no file once a hosted profile was published', async() => {
  action.mockResolvedValue({publication: {profile: [], pending: false}});
  show({hostedNames, publicationPending: false});
  expect(document.body.textContent).toContain('BlahHostingPublished');
  expect(document.body.textContent).not.toContain('BlahProfileHosting');
  expect(document.body.textContent).not.toContain('BlahExportProfile');
  await signIn();
  expect(onReady).toHaveBeenCalledOnce();
});

it('offers the file again when the published profile is not served', async() => {
  action.mockResolvedValue({publication: {profile: [], pending: true}});
  show({hostedNames, publicationPending: false});
  await signIn();
  expect(onReady).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('BlahProfileNeedsPublication');
  expect(document.body.textContent).toContain('BlahExportProfile');
  expect(document.body.textContent).not.toContain('BlahHostingPublished');
});

it('keeps the manual instructions and the name chooser for a pending profile', () => {
  show({publicationPending: true});
  expect(document.body.textContent).toContain('BlahProfileHosting');
  expect(document.body.textContent).toContain('BlahExportProfile');
  dispose(); document.body.replaceChildren();
  show({hostedNames, publicationPending: true});
  expect(document.body.textContent).toContain('chooser');
});
