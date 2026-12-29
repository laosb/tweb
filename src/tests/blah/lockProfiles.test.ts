import type {BlahConfig} from '@config/blah';

const saved = vi.hoisted(() => {
  vi.stubGlobal('__BLAH_CONFIG__', {discovery: true});
  return new Map<string, {version: {digest: string}}>();
});
vi.mock('@lib/blah/homeStorage', () => ({bindHomeStorage: vi.fn(), migrateHomeStorage: async() => {}}));
vi.mock('@lib/blah/vault', () => ({stored: async(key: string) => saved.get(key)}));
vi.mock('@lib/blah/runtime', () => ({}));

import {setBlahConfig} from '@config/blah';
import {holdsSavedDCs} from '@lib/blah/discovery';

afterAll(() => vi.unstubAllGlobals());

const inDays = (days: number) => String(Math.floor(Date.now() / 1000) + days * 86400);
const hold = (slot: number, profileDigest: string, expiresAt: string) =>
  setBlahConfig(slot, {discovery: true, defaultDcId: 1, dcs: [], profileDigest, expiresAt} satisfies BlahConfig);

it('lets a tab stay in its page for a lock only with the profiles the site\'s other tabs start from', async() => {
  expect(await holdsSavedDCs()).toBe(true); // nobody signed in anywhere

  saved.set('dc-profile:1', {version: {digest: 'first'}});
  expect(await holdsSavedDCs()).toBe(false); // its profile could not be taken at the start
  hold(1, 'first', inDays(30));
  expect(await holdsSavedDCs()).toBe(true);

  saved.set('dc-profile:2', {version: {digest: 'other'}}); // connected in another tab
  expect(await holdsSavedDCs()).toBe(false);
  hold(2, 'other', inDays(30));
  expect(await holdsSavedDCs()).toBe(true);

  saved.set('dc-profile:1', {version: {digest: 'rotated'}}); // a tab opened since has fetched it
  expect(await holdsSavedDCs()).toBe(false);
  hold(1, 'rotated', inDays(0.5)); // expires behind the lock screen
  expect(await holdsSavedDCs()).toBe(false);
});
