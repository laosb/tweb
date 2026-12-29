// @vitest-environment jsdom
// The cache reset's hook in state loading: a slot whose cached access hashes are dropped (refetch.ts) loads as a
// changed authorization does, its auth state kept.
import {AUTH_KEY, storage, states, load, resetLoadState, resetOf, ALL_RESET, SIGNED_IN} from '@/tests/helpers/loadStateHarness';

const vault = vi.hoisted(() => ({storeEntries: vi.fn()}));
// A Blah build; a Telegram build (no configuration) never loads the hook.
vi.mock('@lib/blah/accountStorage', () => ({prepareAccountStorage: async() => {}}));
vi.mock('@lib/blah/homeStorage', () => ({requireHomeStorage: async() => {}}));
// A succession asked slot 2 for it; slot 3, signed out, has not seen this release yet.
vi.mock('@lib/blah/vault', () => ({
  stored: async(key: string) => key === 'refetch-slot:2' || (key.startsWith('refetch-done:') && key !== 'refetch-done:3') || undefined,
  storeEntries: vault.storeEntries
}));

beforeEach(() => {
  vi.stubGlobal('__BLAH_CONFIG__', {discovery: true, defaultDcId: 1, dcs: []});
  resetLoadState();
  vault.storeEntries.mockReset().mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllGlobals());

test('only the slot that asks for it is reset, keeping its sign-in', async() => {
  storage.values.account1 = {dcId: 2, dc2_auth_key: AUTH_KEY, userId: '1'};
  storage.values.account2 = {dcId: 2, dc2_auth_key: AUTH_KEY, userId: '2'};
  states[1] = {userId: 1, authState: SIGNED_IN, updates: {pts: 100}};
  states[2] = {userId: 2, authState: SIGNED_IN, updates: {pts: 200}};
  const loaded = await load();
  expect(resetOf(loaded[1])).toEqual([]);
  expect(loaded[1].state.updates).toEqual({pts: 100});
  expect(resetOf(loaded[2])).toEqual(ALL_RESET);
  expect(loaded[2].state.updates).toEqual({});
  expect(loaded[2].state.authState).toEqual(SIGNED_IN);
  expect(loaded[2].state.userId).toBe(2);
  expect(vault.storeEntries.mock.calls.map(([entries]) => entries).sort()).toEqual([2, 3].map((slot) => [['refetch-done:' + slot, true], ['refetch-slot:' + slot, null]]));
});
