import {IDBFactory} from 'fake-indexeddb';

// The access-hash cache reset (refetch.ts) on a real vault and account database.
let refetch: typeof import('@lib/blah/refetch');
let vault: typeof import('@lib/blah/vault');
let accountStorage: typeof import('@lib/blah/accountStorage');
const logout = vi.hoisted(() => vi.fn());
vi.mock('@config/debug', () => ({default: false, DEBUG: false, MOUNT_CLASS_TO: {}}));
vi.mock('@lib/rootScope', () => ({default: {dispatchEventSingle: logout, dispatchEvent: logout}}));
vi.mock('@lib/passcode/keyHandoff', () => ({saveEncryptionKeyForHandoff: vi.fn()}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: async() => false}}));
vi.mock('@lib/sessionStorage', () => ({default: {
  get: async(key: string) => JSON.parse(localStorage.getItem(key) || 'null'),
  set: async(values: Record<string, unknown>) => {
    for(const [key, value] of Object.entries(values)) localStorage.setItem(key, JSON.stringify(value));
  },
  delete: async(key: string) => { localStorage.removeItem(key); },
  localStorageProxy: async(_type: string, key: string) => { localStorage.removeItem(key); }
}}));

beforeEach(async() => {
  vi.resetModules();
  vi.stubGlobal('__BLAH_CONFIG__', {discovery: true, defaultDcId: 1, dcs: []});
  localStorage.clear();
  vi.stubGlobal('indexedDB', new IDBFactory());
  const queues = new Map<string, Promise<unknown>>();
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {
    request: (name: string, action: () => Promise<void>) => {
      const result = (queues.get(name) || Promise.resolve()).then(action);
      queues.set(name, result.catch(() => {}));
      return result;
    }
  }});
  refetch = await import('@lib/blah/refetch');
  vault = await import('@lib/blah/vault');
  accountStorage = await import('@lib/blah/accountStorage');
});
afterEach(() => vi.unstubAllGlobals());

const stores = ['stickerSets', 'stickerSets__encrypted', 'messages', 'messages__encrypted', 'users', 'session'];
async function account(name: string) {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => { for(const store of stores) request.result.createObjectStore(store); };
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(stores, 'readwrite');
      for(const store of stores) tx.objectStore(store).put({id: 1}, 1);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
    request.onerror = () => reject(request.error);
  });
}
async function counts(name: string) {
  return new Promise<Record<string, number>>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(stores);
      const result: Record<string, number> = {};
      for(const store of stores) {
        const count = tx.objectStore(store).count();
        count.onsuccess = () => { result[store] = count.result; };
      }
      tx.oncomplete = () => { db.close(); resolve(result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
    request.onerror = () => reject(request.error);
  });
}

it('drops a signed-in slot\'s cached sticker sets and messages once, on the first load of this release', async() => {
  await account('tweb-account-1');
  expect(await refetch.consumeRefetch(1, true)).toBe(true);
  // The state reset (writer.reset) drops users, chats and dialogs; the session and its auth key stay.
  expect(await counts('tweb-account-1')).toEqual({stickerSets: 0, stickerSets__encrypted: 0, messages: 0, messages__encrypted: 0, users: 1, session: 1});
  expect(await vault.stored(refetch.refetchDoneKey(1))).toBe(true);
  await account('tweb-account-1');
  expect(await refetch.consumeRefetch(1, true)).toBe(false);
  expect((await counts('tweb-account-1')).stickerSets).toBe(1);
});

it('marks an empty slot done, and resets again only after a succession asks for it', async() => {
  expect(await refetch.consumeRefetch(2, false)).toBe(false);
  expect(await refetch.consumeRefetch(2, true)).toBe(false);
  await refetch.requestRefetch(2);
  // Requested while nobody is signed in: nothing is cached to drop.
  expect(await refetch.consumeRefetch(2, false)).toBe(false);
  expect(await vault.stored(refetch.refetchKey(2))).toBeUndefined();
  await refetch.requestRefetch(2);
  expect(await refetch.consumeRefetch(2, true)).toBe(true);
  expect(await refetch.consumeRefetch(2, true)).toBe(false);
});

it('moves the markers with a relocated account', async() => {
  localStorage.setItem('account1', JSON.stringify({userId: 1}));
  localStorage.setItem('account2', JSON.stringify({userId: 2}));
  await vault.storeEntries([['refetch-done:1', true], ['refetch-slot:2', true], ['slot:2', 'two']]);
  expect(await accountStorage.relocateAccount(1, async() => true)).toBe(1);
  expect(await vault.stored('refetch-slot:1')).toBe(true);
  expect(await vault.stored('refetch-done:1')).toBeUndefined();
  expect(await vault.stored('refetch-slot:2')).toBeUndefined();
  // The moved account still has its succession's reset ahead; this release's reset is ahead of it too.
  expect(await refetch.consumeRefetch(1, true)).toBe(true);
});

it('does nothing outside Blah builds', async() => {
  vi.resetModules();
  vi.stubGlobal('__BLAH_CONFIG__', undefined);
  const plain = await import('@lib/blah/refetch');
  expect(await plain.consumeRefetch(1, true)).toBe(false);
  expect((await indexedDB.databases()).map(({name}) => name)).not.toContain('blah-device-custody-v1');
});
