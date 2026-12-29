// @vitest-environment jsdom
import {IDBFactory} from 'fake-indexeddb';

let homeStorage: typeof import('@lib/blah/homeStorage');
let vault: typeof import('@lib/blah/vault');
let accountStorage: typeof import('@lib/blah/accountStorage');
let accounts: typeof import('@lib/accounts/accountController')['default'];
const session = vi.hoisted(() => ({encrypted: new Map<string, unknown>(), passcode: false, flush: vi.fn()}));
const logout = vi.hoisted(() => vi.fn(() => { throw new Error('Reloading after logout'); }));
vi.mock('@config/debug', () => ({default: false, DEBUG: false, MOUNT_CLASS_TO: {}}));
vi.mock('@lib/rootScope', () => ({default: {dispatchEventSingle: logout, dispatchEvent: logout}}));
vi.mock('@lib/passcode/keyHandoff', () => ({saveEncryptionKeyForHandoff: vi.fn()}));
vi.mock('@lib/crypto/cryptoMessagePort', () => ({default: {
  invokeCryptoNew: async({method, args}: {method: string, args: [any]}) => {
    const {encryptLocalData, decryptLocalData} = await import('@lib/crypto/utils/aesLocal');
    return (await (method === 'aes-local-encrypt' ? encryptLocalData : decryptLocalData)(args[0])).value;
  }
}}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: async() => session.passcode}}));
vi.mock('@lib/sessionStorage', () => ({default: {
  get: async(key: string) => session.passcode && /^(account\d|user_auth|dc|auth_key_fingerprint)$/.test(key) ?
    session.encrypted.get(key) : JSON.parse(localStorage.getItem(key) || 'null'),
  set: async(values: Record<string, unknown>) => {
    for(const [key, value] of Object.entries(values)) {
      if(session.passcode && /^(account\d|user_auth|dc|auth_key_fingerprint)$/.test(key)) session.encrypted.set(key, value);
      else localStorage.setItem(key, JSON.stringify(value));
    }
  },
  delete: async(key: string) => { session.encrypted.delete(key); localStorage.removeItem(key); },
  localStorageProxy: async(_type: string, key: string) => { localStorage.removeItem(key); },
  encryptedStorageProxy: session.flush,
  setIfEqual: async(key: string, value: unknown, expected: unknown) => {
    const {default: storage} = await import('@lib/sessionStorage');
    const {default: compareAndWrite} = await import('@/tests/helpers/compareAndWrite');
    return compareAndWrite(await storage.get(key as any), value, expected, () => {
      void (value === undefined ? storage.delete(key as any) : storage.set({[key]: value} as any));
    });
  },
  clearsOf: async(): Promise<number | undefined> => undefined
}}));
const first = {domain: 'one.example.org', identity: 'ab'.repeat(32), generation: '1'};
const second = {domain: 'two.example.org', identity: 'cd'.repeat(32), generation: '1'};

beforeEach(async() => {
  vi.resetModules();
  vi.stubGlobal('__BLAH_CONFIG__', {discovery: true, defaultDcId: 1, dcs: []});
  session.passcode = false;
  session.encrypted.clear();
  session.flush.mockReset();
  logout.mockClear();
  localStorage.clear();
  vi.stubGlobal('indexedDB', new IDBFactory());
  // IndexedDB clones typed arrays in Node's realm; use that realm for the encryption layer's check.
  vi.stubGlobal('Uint8Array', new TextEncoder().encode('').constructor);
  const queues = new Map<string, Promise<unknown>>();
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {
    request: (name: string, action: () => Promise<void>) => {
      const result = (queues.get(name) || Promise.resolve()).then(action);
      queues.set(name, result.catch(() => {}));
      return result;
    }
  }});
  homeStorage = await import('@lib/blah/homeStorage');
  vault = await import('@lib/blah/vault');
  accountStorage = await import('@lib/blah/accountStorage');
  accounts = (await import('@lib/accounts/accountController')).default;
});
afterEach(() => vi.unstubAllGlobals());

async function cache(name: string, store = 'users') {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put({id: 1}, 1);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
    request.onerror = () => reject(request.error);
  });
}

async function cacheCount(name: string, store = 'users') {
  return new Promise<number>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(store);
      const count = tx.objectStore(store).count();
      tx.oncomplete = () => { db.close(); resolve(count.result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
    request.onerror = () => reject(request.error);
  });
}

async function resetAccount() {
  await expect(accountStorage.prepareAccountStorage()).rejects.toThrow('Reloading after logout');
}
async function reloadStorage() {
  vi.resetModules();
  homeStorage = await import('@lib/blah/homeStorage');
  vault = await import('@lib/blah/vault');
  accountStorage = await import('@lib/blah/accountStorage');
  accounts = (await import('@lib/accounts/accountController')).default;
}

it('removes an incompatible home using normal account moves, preserving caches and identity custody', async() => {
  await homeStorage.bindHomeStorage(first, 1);
  await cache('tweb-account-1');
  localStorage.setItem('account1', JSON.stringify({userId: 1, dc1_auth_key: 'a'.repeat(512)}));
  await homeStorage.bindHomeStorage(second, 2);
  localStorage.setItem('account2', JSON.stringify({userId: 2, dc1_auth_key: 'b'.repeat(512)}));
  await cache('tweb-account-2');
  await vault.storeEntries([
    ['slot:1', 'identity-one'], ['slot:2', 'identity-two'],
    ['custody:slot:2', {encryptedSeed: 'preserved'}], ['dc-profile:1', {domain: first.domain}]
  ]);
  expect(await homeStorage.accountsShareHome(1, 2)).toBe(false);
  await homeStorage.bindHomeStorage(second, 1);
  await resetAccount();
  expect(await accounts.get(1, true)).toMatchObject({userId: 2, dc1_auth_key: 'b'.repeat(512)});
  expect(await accounts.get(2, true)).toEqual({});
  expect(await cacheCount('tweb-account-1')).toBe(1);
  expect(await cacheCount('tweb-account-2')).toBe(0);
  expect(await vault.stored('home:1')).toBe(JSON.stringify(second));
  expect(await vault.stored('dc-profile:1')).toBeUndefined();
  expect(await vault.stored('slot:1')).toBe('identity-two');
  expect(await vault.stored('slot:2')).toBeUndefined();
  expect(await vault.stored('custody:slot:1')).toEqual({encryptedSeed: 'preserved'});
  expect(await vault.stored('custody:slot:2')).toBeUndefined();
  expect(localStorage.getItem('number_of_accounts')).toBe('1');
  expect(logout).toHaveBeenCalledWith('logging_out', {accountNumber: 1});
  await expect(accountStorage.requireAccountBinding(1)).rejects.toThrow('Reload Blah');
});

it('keeps the slot bound across a DC re-key: the binding names the authority, and a fresh slot shares it', async() => {
  await homeStorage.bindHomeStorage(first, 1);
  await cache('tweb-account-1');
  await accounts.update(1, {userId: 1, dc1_auth_key: 'a'.repeat(512)});
  await vault.stored('slot:1', 'identity-one');
  const before = await vault.stored<string>('home:1');
  expect(before).toBe(JSON.stringify(first));
  // The pin moves to the successor; the authority stays the DC's first ID.
  const followed = {...first, identity: 'ef'.repeat(32), authority: first.identity, predecessor: first.identity};
  await homeStorage.bindHomeStorage(followed, 1);
  await accountStorage.prepareAccountStorage();
  expect(await vault.stored('home:1')).toBe(before);
  expect(await vault.stored('reset-slot:1')).toBeUndefined();
  expect(await vault.stored('slot:1')).toBe('identity-one');
  expect(await cacheCount('tweb-account-1')).toBe(1);
  expect(await accounts.get(1, true)).toMatchObject({userId: 1});
  expect(logout).not.toHaveBeenCalled();
  // A slot that first saw the successor names the same authority, so numeric IDs are shared.
  await homeStorage.bindHomeStorage({...followed}, 2);
  expect(await vault.stored('home:2')).toBe(before);
  expect(await homeStorage.accountsShareHome(1, 2)).toBe(true);
  // Another DC that merely names the old one is not that DC.
  await homeStorage.bindHomeStorage({...first, identity: 'ef'.repeat(32)}, 3);
  expect(await homeStorage.accountsShareHome(1, 3)).toBe(false);
});

it('clears unbound legacy and encrypted account caches, even beside a valid account', async() => {
  await cache('tweb-account-2', 'users__encrypted');
  await homeStorage.bindHomeStorage(first, 1);
  await homeStorage.bindHomeStorage(second, 2);
  localStorage.setItem('account3', JSON.stringify({userId: 1}));
  await homeStorage.bindHomeStorage(second, 3);
  await resetAccount();
  await reloadStorage();
  await resetAccount();
  expect(await cacheCount('tweb-account-2', 'users__encrypted')).toBe(0);
  expect(await accounts.get(3, true)).toEqual({});
  expect(await vault.stored('home:1')).toBe(JSON.stringify(first));
});

it('clears origin-wide legacy keys and old caches so migration cannot restore the session', async() => {
  localStorage.setItem('dc1_auth_key', JSON.stringify('a'.repeat(512)));
  localStorage.setItem('dc255_auth_key', JSON.stringify('b'.repeat(512)));
  localStorage.setItem('dc255_server_salt', JSON.stringify('c'.repeat(16)));
  localStorage.setItem('user_auth', JSON.stringify({id: 1}));
  localStorage.setItem('auth_key_fingerprint', JSON.stringify('aaaaaaaa'));
  await cache('tweb', 'session');
  await cache('telegram', 'users');
  await resetAccount();
  for(const key of ['dc1_auth_key', 'dc255_auth_key', 'dc255_server_salt', 'user_auth', 'auth_key_fingerprint']) {
    expect(localStorage.getItem(key)).toBeNull();
  }
  expect(await cacheCount('tweb', 'session')).toBe(0);
  expect(await cacheCount('telegram', 'users')).toBe(0);
});

it('removes sessions without a Diem binding and preserves compatible sessions', async() => {
  for(const slot of [1, 2, 3] as const) await homeStorage.bindHomeStorage(first, slot);
  await accounts.update(1, {userId: 1, dc1_auth_key: 'a'.repeat(512)});
  await accounts.update(2, {userId: 2, dc1_auth_key: 'b'.repeat(512)});
  await accounts.update(3, {userId: 3, dc1_auth_key: 'c'.repeat(512)});
  await vault.stored('slot:2', 'identity-two');
  await vault.stored('slot:3', 'identity-three');
  await cache('tweb-account-1', 'session');
  await resetAccount();
  expect(await accounts.get(1, true)).toMatchObject({userId: 2, dc1_auth_key: 'b'.repeat(512)});
  expect(await cacheCount('tweb-account-1', 'session')).toBe(0);
  expect(await accounts.get(2, true)).toMatchObject({userId: 3, dc1_auth_key: 'c'.repeat(512)});
  expect(await accounts.get(3, true)).toEqual({});
});

it('keeps compatible sessions and signed-out transport keys without reloading', async() => {
  await homeStorage.bindHomeStorage(first, 1);
  await homeStorage.bindHomeStorage(second, 2);
  await accounts.update(1, {userId: 1, dc1_auth_key: 'a'.repeat(512)});
  await accounts.update(2, {dc1_auth_key: 'b'.repeat(512)});
  await vault.stored('slot:1', 'identity-one');
  await accountStorage.prepareAccountStorage();
  expect(await accounts.get(1, true)).toMatchObject({userId: 1});
  expect(await accounts.get(2, true)).toMatchObject({dc1_auth_key: 'b'.repeat(512)});
  expect(logout).not.toHaveBeenCalled();
});

it('keeps a managed account session, which has no identity, across reloads', async() => {
  await homeStorage.bindHomeStorage(first, 1);
  await accountStorage.bindManagedAccount(1);
  await accounts.update(1, {userId: 1, dc1_auth_key: 'a'.repeat(512)});
  await accountStorage.prepareAccountStorage();
  expect(await accounts.get(1, true)).toMatchObject({userId: 1});
  expect(logout).not.toHaveBeenCalled();
});

it('removes only the incompatible credentials from shared passcode storage after unlocking', async() => {
  const {getDatabaseState} = await import('@config/databases/state');
  const {default: AppStorage} = await import('@lib/storage');
  const {default: EncryptionKeyStore} = await import('@lib/passcode/keyStore');
  const {decryptLocalData} = await import('@lib/crypto/utils/aesLocal');
  await homeStorage.bindHomeStorage(first, 1);
  await homeStorage.bindHomeStorage(second, 2);
  await vault.stored('slot:2', 'identity-two');
  session.passcode = true;
  const key = await crypto.subtle.generateKey({name: 'AES-GCM', length: 256}, true, ['encrypt', 'decrypt']);
  EncryptionKeyStore.save(key);
  session.encrypted.set('account1', {userId: 1, dc1_auth_key: 'a'.repeat(512)});
  localStorage.setItem('account1', JSON.stringify({userId: 1, dc1_auth_key: 'old-plaintext'}));
  const preserved = {userId: 2, dc1_auth_key: 'b'.repeat(512), auth_key_fingerprint: 'bbbbbbbb', push_key: 'push'};
  session.encrypted.set('account2', preserved);
  await cache('tweb-account-1', 'session__encrypted');
  await new AppStorage(getDatabaseState(2), 'users').set({'2': {id: 2}});
  await AppStorage.reEncryptEncrypted();
  await cache('tweb-common', 'session');
  await resetAccount();
  expect(session.encrypted.get('account1')).toEqual(preserved);
  expect(localStorage.getItem('account1')).toBeNull();
  expect(session.encrypted.has('account2')).toBe(false);
  expect(await cacheCount('tweb-account-1', 'session__encrypted')).toBe(0);
  expect(await cacheCount('tweb-account-2', 'users__encrypted')).toBe(0);
  // Logout closes existing handles; reload the storage module to verify the persisted ciphertext.
  vi.resetModules();
  const {default: IDBStorage} = await import('@lib/files/idb');
  const moved = await new IDBStorage(getDatabaseState(1), 'users__encrypted').get<Uint8Array>('data');
  const decrypted = await decryptLocalData({key, encryptedData: moved});
  expect(JSON.parse(new TextDecoder().decode(decrypted.value))).toEqual({'2': {id: 2}});
  expect(await cacheCount('tweb-common', 'session')).toBe(1);
  expect(session.flush).toHaveBeenCalledWith('reEncrypt');
});

it('retries an interrupted reset before allowing the slot to be restored', async() => {
  await homeStorage.bindHomeStorage(first, 1);
  await accounts.update(1, {userId: 1});
  const update = vi.spyOn((await import('@lib/sessionStorage')).default, 'delete').mockRejectedValueOnce(new Error('Storage unavailable'));
  await expect(accountStorage.prepareAccountStorage()).rejects.toThrow('Storage unavailable');
  expect(await vault.stored('account-relocation')).toMatchObject({removed: 1, destination: 1, phase: 'credentials'});
  update.mockRestore();
  await resetAccount();
  expect(await accounts.get(1, true)).toEqual({});
  expect(await vault.stored('reset-slot:1')).toBeUndefined();
});

it('preserves test-mode sessions and unrelated databases when clearing a production slot', async() => {
  localStorage.setItem('account1', JSON.stringify({userId: 1}));
  localStorage.setItem('t_account1', JSON.stringify({userId: 2}));
  await cache('tweb-account-1');
  await cache('tweb-account-1_test');
  await cache('tweb-unrelated');
  await resetAccount();
  expect(await cacheCount('tweb-account-1')).toBe(0);
  expect(await cacheCount('tweb-account-1_test')).toBe(1);
  expect(await cacheCount('tweb-unrelated')).toBe(1);
  expect(localStorage.getItem('t_account1')).toBe(JSON.stringify({userId: 2}));
});

it('migrates old origin pins only to occupied identity slots and the original sign-in slot', async() => {
  await vault.stored('home', JSON.stringify(first));
  await vault.stored('dc-profile', {domain: first.domain});
  await vault.stored('slot:2', 'identity-two');
  await homeStorage.migrateHomeStorage();
  expect(await vault.stored('home:1')).toBe(JSON.stringify(first));
  expect(await vault.stored('home:2')).toBe(JSON.stringify(first));
  expect(await vault.stored('home:3')).toBeUndefined();
  expect(await vault.stored('dc-profile:2')).toEqual({domain: first.domain});
  await homeStorage.bindHomeStorage(second, 3);
  await homeStorage.migrateHomeStorage();
  expect(await vault.stored('home:3')).toBe(JSON.stringify(second));
});

it('replays after credentials moved, before custody completion, without erasing the moved managed account', async() => {
  await homeStorage.bindHomeStorage(first, 1);
  await homeStorage.bindHomeStorage(second, 2);
  await accounts.update(1, {userId: 1, dc1_auth_key: 'a'.repeat(512)});
  await accounts.update(2, {userId: 2, dc1_auth_key: 'b'.repeat(512)});
  await vault.storeEntries([['reset-slot:1', true], ['slot:2', 'managed-account'], ['custody:slot:2', {encryptedSeed: 'compatible'}]]);
  await cache('tweb-account-2');
  await reloadStorage();
  const original = vault.stored;
  const checkpoint = vi.spyOn(vault, 'stored').mockImplementation(async(key: string, value?: unknown) => {
    if(key === 'account-relocation' && (value as any)?.phase === 'vault') throw new Error('Interrupted after credentials');
    return original(key, value);
  });
  await expect(accountStorage.requireAccountBinding(1)).rejects.toThrow('Interrupted after credentials');
  expect((await accounts.get(1, true)).userId).toBe(2);
  expect(await vault.stored('reset-slot:1')).toBe(true);
  checkpoint.mockRestore();
  await expect(homeStorage.requireHomeStorage()).resolves.toBeUndefined();
  await resetAccount();
  expect((await accounts.get(1, true)).userId).toBe(2);
  expect(await vault.stored('slot:1')).toBe('managed-account');
  expect(await vault.stored('custody:slot:1')).toEqual({encryptedSeed: 'compatible'});
  expect(await vault.stored('reset-slot:1')).toBeUndefined();
  expect(await vault.stored('account-relocation')).toBeUndefined();
  expect(localStorage.getItem('number_of_accounts')).toBe('1');
  await expect(accountStorage.relocateAccount(1, async() => true)).rejects.toThrow('Reload Blah');
  await reloadStorage();
  await accountStorage.prepareAccountStorage();
  expect((await accounts.get(1, true)).userId).toBe(2);
  expect(await vault.stored('slot:1')).toBe('managed-account');
  expect(await vault.stored('custody:slot:1')).toEqual({encryptedSeed: 'compatible'});
  expect(await vault.stored('account-relocation')).toBeUndefined();
  expect(logout).toHaveBeenCalledTimes(1);
});

it('replays finalization once across contexts without shifting the moved account again', async() => {
  await homeStorage.bindHomeStorage(first, 1);
  await homeStorage.bindHomeStorage(second, 2);
  await accounts.update(1, {userId: 1});
  await accounts.update(2, {userId: 2});
  await vault.storeEntries([['reset-slot:1', true], ['slot:2', 'managed-account']]);
  const storage = (await import('@lib/sessionStorage')).default;
  const set = storage.set.bind(storage);
  const finish = vi.spyOn(storage, 'set').mockImplementation(async(values) => {
    if('number_of_accounts' in values) throw new Error('Interrupted before finalization');
    return set(values);
  });
  await expect(accountStorage.requireAccountBinding(1)).rejects.toThrow('Interrupted before finalization');
  expect(await vault.stored('account-relocation')).toMatchObject({removed: 1, phase: 'finish'});
  expect(await vault.stored('reset-slot:1')).toBeUndefined();
  finish.mockRestore();
  await reloadStorage();
  // This context opens while the journal is pending, then another context completes it.
  await vault.stored('account-relocation');
  const pendingContext = accountStorage;
  await reloadStorage();
  expect(await accountStorage.relocateAccount(1)).toBe(1);
  await expect(pendingContext.relocateAccount(1, async() => true)).rejects.toThrow('Reload Blah');
  await reloadStorage();
  await accountStorage.prepareAccountStorage();
  expect((await accounts.get(1, true)).userId).toBe(2);
  expect((await accounts.get(2, true)).userId).toBeUndefined();
  expect(await vault.stored('slot:1')).toBe('managed-account');
  expect(await vault.stored('account-relocation')).toBeUndefined();
  expect(localStorage.getItem('number_of_accounts')).toBe('1');
  expect(logout).not.toHaveBeenCalled();
});
