// The cache reset's hook in state loading: a slot whose cached access hashes are dropped (refetch.ts) loads as a
// changed authorization does, its auth state kept.
import {AUTH_KEY, storage, states, load, resetLoadState, resetOf, ALL_RESET, SIGNED_IN} from '@/tests/helpers/loadStateHarness';

const refetch = vi.hoisted(() => ({consume: vi.fn()}));
vi.mock('@lib/blah/refetch', () => ({consumeRefetch: refetch.consume}));
// A Blah build; a Telegram build (no configuration) never loads the hook.
vi.mock('@lib/blah/accountStorage', () => ({prepareAccountStorage: async() => {}}));
vi.mock('@lib/blah/homeStorage', () => ({requireHomeStorage: async() => {}}));
// The harness's module reset lets the slots loaded first reach the real refetch.ts: its vault finds nothing to do.
vi.mock('@lib/blah/vault', () => ({stored: async(key: string) => key.startsWith('refetch-done:') || undefined, storeEntries: async() => {}}));

beforeEach(() => {
  vi.stubGlobal('__BLAH_CONFIG__', {discovery: true, defaultDcId: 1, dcs: []});
  resetLoadState();
  refetch.consume.mockReset().mockImplementation(async(slot: number) => slot === 2);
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
  expect(refetch.consume).toHaveBeenCalledWith(2, true);
  expect(refetch.consume).toHaveBeenCalledWith(3, false);
});
