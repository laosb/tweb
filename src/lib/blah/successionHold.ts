import {stored} from '@lib/blah/vault';
import {custodyKey} from '@lib/blah/custody';

export const journalKey = (id: string) => 'succession:' + id;

/** The journal fields (succession.ts) that say how far an identity succession got. */
export type HeldJournal = {phase?: string, moved?: boolean, transferring?: boolean, publish?: string[]};

/**
 * Whether the names may already serve the successor: a host was asked to move them, an own domain was given the
 * successor's profile to publish by hand (`publish`: the user may have uploaded it already), or every name serves
 * it. From then on the predecessor may not sign in again, and the successor only once the DC accepted the
 * succession, which needs this slot's session: the update must be finished, never discarded or signed out of.
 */
export function namesMayServeSuccessor(journal: HeldJournal | undefined) {
  return !!journal && !!(journal.moved || journal.transferring || journal.phase === 'transferred' || journal.publish?.length);
}

/** Whether the names are known to serve the successor, not only perhaps on their way (the logout text). */
export function namesServeSuccessor(journal: HeldJournal) {
  return !!(journal.moved || journal.phase === 'transferred');
}

/** The journal of `slot`'s own identity when it is mid-succession past that point. Reads only public vault records. */
export async function heldJournal(slot: number): Promise<HeldJournal | undefined> {
  const custody = await stored<{id: string}>(custodyKey(slot));
  const journal = custody && await stored<HeldJournal>(journalKey(custody.id));
  return namesMayServeSuccessor(journal) ? journal : undefined;
}

export async function successionHoldsSlot(slot: number) {
  return !!await heldJournal(slot);
}

/** The account slots a logout now would lock out (`successionHoldsSlot`). */
export async function successionHeldSlots() {
  const held: number[] = [];
  for(const slot of [1, 2, 3, 4]) if(await successionHoldsSlot(slot)) held.push(slot);
  return held;
}
