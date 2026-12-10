import {stored} from '@lib/blah/vault';
import {custodyKey} from '@lib/blah/custody';

export const journalKey = (id: string) => 'succession:' + id;

/** The journal fields (succession.ts) that say how far an identity succession got. */
export type HeldJournal = {phase?: string, moved?: boolean, transferring?: boolean};

/**
 * Whether the names may already serve the successor: the host was asked to move them, or every name serves it.
 * From then on the predecessor cannot sign in again, and the successor only once the DC accepted the succession,
 * which needs this slot's session: the update must be finished, never discarded or signed out of.
 */
export function namesMayServeSuccessor(journal: HeldJournal | undefined) {
  return !!journal && !!(journal.moved || journal.transferring || journal.phase === 'transferred');
}

/** Whether `slot`'s own identity is mid-succession past that point. Reads only public vault records. */
export async function successionHoldsSlot(slot: number) {
  const custody = await stored<{id: string}>(custodyKey(slot));
  return !!custody && namesMayServeSuccessor(await stored<HeldJournal>(journalKey(custody.id)));
}

/** The account slots a logout now would lock out (`successionHoldsSlot`). */
export async function successionHeldSlots() {
  const held: number[] = [];
  for(const slot of [1, 2, 3, 4]) if(await successionHoldsSlot(slot)) held.push(slot);
  return held;
}
