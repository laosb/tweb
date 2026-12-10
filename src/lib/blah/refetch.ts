import blah from '@config/blah';
import Modes from '@config/modes';
import {getDatabaseState} from '@config/databases/state';
import {stored, storeEntries} from '@lib/blah/vault';
import type {ActiveAccountNumber} from '@lib/accounts/types';

/**
 * Peers and sticker sets cached with the access hashes of a former identity are dropped once: after this slot's
 * succession (`refetch-slot:<n>`), and on the first load of a release that keys hashes to the identity's
 * namespace for every signed-in slot (`refetch-done:<n>` marks it done). Both markers move with a relocated slot.
 */
export const refetchKey = (slot: number) => 'refetch-slot:' + slot;
export const refetchDoneKey = (slot: number) => 'refetch-done:' + slot;

/** Stores of `tweb-account-<n>` that a state reset leaves: the account's users, chats and dialogs go with `writer.reset()`. */
const stores = /^(stickerSets|messages)(?:__encrypted)?$/;

export function requestRefetch(slot: number) {
  return stored(refetchKey(slot), true);
}

/**
 * Whether the account in `slot` drops what it cached before this load: its state is then reset like a changed
 * authorization (`writer.reset()` keeps `authState`). Clears the sticker-set and message stores and consumes the
 * markers. A slot nobody is signed in to has nothing to drop; it only records that the release's reset is done.
 */
export async function consumeRefetch(slot: number, signedIn: boolean): Promise<boolean> {
  if(!blah?.discovery && !blah?.home) return false;
  const [requested, done] = await Promise.all([stored(refetchKey(slot)), stored(refetchDoneKey(slot))]);
  if(!signedIn || (!requested && done)) {
    if(!done || requested) await storeEntries([[refetchDoneKey(slot), true], [refetchKey(slot), null]]);
    return false;
  }
  await clearCachedStores(slot);
  await storeEntries([[refetchDoneKey(slot), true], [refetchKey(slot), null]]);
  return true;
}

async function clearCachedStores(slot: number) {
  const name = getDatabaseState(slot as ActiveAccountNumber).name + (Modes.test ? '_test' : '');
  if(!(await indexedDB.databases()).some((entry) => entry.name === name)) return;
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const names = Array.from(db.objectStoreNames).filter((store) => stores.test(store));
    if(!names.length) return;
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(names, 'readwrite');
      for(const store of names) transaction.objectStore(store).clear();
      transaction.oncomplete = () => resolve();
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}
