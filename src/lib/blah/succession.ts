import type {InputCheckPasswordSRP} from '@layer';
import type {ApiManager} from '@appManagers/apiManager';
import {ensureBlahConfig} from '@config/blah';
import bytesFromHex from '@helpers/bytes/bytesFromHex';
import {diemClient, verifySignature} from '@lib/blah/runtime';
import {decode, encode, exclusively, identityIDs, stored, storedKeys, storeEntries} from '@lib/blah/vault';
import {diem, type DeviceKey, type DiemKind, type IdentitySecret} from '@lib/blah/wasm';
import {custodyKey, openCustody, sealCustody} from '@lib/blah/custody';
import {identityAlgorithm} from '@lib/blah/signing';
import {fetchProfile} from '@lib/blah/profile';
import {followingDC, identityDiemKind, identityHome, latestPublishedProfile, publicationPending, useIdentity,
  type IdentityMetadata} from '@lib/blah/identity';
import {hostedDomain, hostedLabels, portableHosting, probeHostedNames, publishHosted, transferHosted, type HostedNames} from '@lib/blah/hosting';
import {provenCallWith, type ProofSigner} from '@lib/blah/invoke';
import {refetchKey} from '@lib/blah/refetch';
import {journalKey, namesMayServeSuccessor} from '@lib/blah/successionHold';

/**
 * Identity succession: a legacy (Ed25519) identity this browser holds the seed of moves to the seed's current
 * identity (`seeds.succession`), keeping its account, chats and names. Phases, journaled under
 * `succession:<predecessor ID>` so that each can be resumed with the same bytes:
 * - `signed`: the record, the successor's first profile and its new device are saved. Nothing else changed.
 *   `transferring` is written before a host is asked to move the names, `moved` once it answered.
 * - `transferred`: the names serve the successor (hosts' name transfer, an own domain published by hand).
 * - accepted: the DC took `blah.succeedIdentity`; custody, namespace and metadata move to the successor at once.
 * The predecessor's custody is untouched until then.
 */
export type SuccessionPhase = 'signed' | 'transferred';
type Journal = {
  kind: DiemKind,
  predecessor: string,
  successor: string,
  /** The successor's namespace at this DC (the slot binding of a user identity). */
  namespace: string,
  record: number[],
  /** The successor's first profile and the device it certifies. */
  profile: number[],
  device: DeviceKey,
  /** The domain the successor proves at, the custody's. */
  domain: string,
  phase: SuccessionPhase,
  /** A host was asked to move the names; its answer may be lost: from here the journal can no longer be discarded. */
  transferring?: boolean,
  /** The host moved the names. */
  moved?: boolean,
  /** Own domains still serving another profile than the successor's. */
  publish?: string[]
};

export type SuccessionRequest = {
  /** `checkPassword`: verifies `password` (account.getPasswordSettings), before the popup moves anything. */
  action: 'status' | 'checkPassword' | 'start' | 'transfer' | 'commit' | 'discard' | 'notice',
  /** A chat identity's ID; the slot's user identity when absent. */
  id?: string,
  password?: InputCheckPasswordSRP
};
export type SuccessionStatus = {
  legacy: boolean,
  holder: boolean,
  /** The runtime's `legacyCutoff` (Unix seconds). */
  cutoff: number,
  phase?: SuccessionPhase,
  /** A host was asked to move the names, `moved` once it answered: either way the update can't be cancelled. */
  transferring?: boolean,
  moved?: boolean,
  successor?: string,
  /** The successor's profile, and the own domains it must still be published at. */
  profile?: number[],
  publish?: string[],
  /** Held chat identities homed at this slot's DC that are legacy or mid-succession (user status only). */
  chats?: string[],
  /** The DC accepted the succession. */
  done?: boolean,
  /** Why the slot was signed out last time (an RPC error type), shown once by the sign-in card. */
  notice?: string
};

declare module '@layer' {
  interface MethodDeclMap {
    'blah.getIdentitySuccession': {req: {identity: Uint8Array},
      res: {_: 'blah.identitySuccessionEmpty'} | {_: 'blah.identitySuccession', record: Uint8Array}}
  }
}

const noticeKey = (slot: number) => 'notice:' + slot;
const now = () => Math.floor(Date.now() / 1000);
type CustodyRecord = {id: string, profile: string, encryptedSeed?: Uint8Array};

async function legacyProfile(profile: Uint8Array) {
  try {
    const {identityKey} = await (await diemClient()).verifyProfile(profile, now(), {verify: verifySignature});
    return !!identityAlgorithm(identityKey)?.legacy;
  } catch{
    // A profile that predates Diem v5 has nothing to succeed here.
    return false;
  }
}

/** Runs in the worker of `slot`. Network steps stay outside the custody lock; each phase can be repeated. */
export async function successionAction(slot: number, api: ApiManager, request: SuccessionRequest): Promise<SuccessionStatus> {
  if(request.action === 'notice') {
    const notice = await stored<string>(noticeKey(slot));
    if(notice) await storeEntries([[noticeKey(slot), null]]);
    return {legacy: false, holder: false, cutoff: notice ? (await diemClient()).legacyCutoff : 0, notice};
  }
  await ensureBlahConfig(slot);
  if(request.action === 'checkPassword') await api.invokeApi('account.getPasswordSettings', {password: request.password});
  else if(request.action === 'start') await start(slot, request.id);
  else if(request.action === 'transfer') await transfer(slot, request.id);
  else if(request.action === 'commit') return commit(slot, api, request);
  else if(request.action === 'discard') await discard(slot, request.id);
  return status(slot, request.id);
}

async function predecessorJournal(slot: number, id?: string) {
  const custody = await stored<CustodyRecord>(custodyKey(slot, id));
  const journal = custody && await stored<Journal>(journalKey(custody.id));
  return {custody, journal};
}

async function status(slot: number, id?: string): Promise<SuccessionStatus> {
  const cutoff = (await diemClient()).legacyCutoff;
  const {custody, journal} = await predecessorJournal(slot, id);
  if(!custody || (!id && await stored('slot:' + slot) === 'managed-account')) return {legacy: false, holder: false, cutoff};
  const result: SuccessionStatus = {legacy: await legacyProfile(decode(custody.profile)), holder: !!custody.encryptedSeed, cutoff};
  if(journal) {
    Object.assign(result, {phase: journal.phase, transferring: !!journal.transferring, moved: !!journal.moved, successor: journal.successor,
      profile: journal.profile, publish: journal.publish || []});
  }
  if(!id) result.chats = await legacyChats(slot);
  return result;
}

async function legacyChats(slot: number) {
  const home = identityHome(slot);
  const chats: string[] = [];
  for(const id of await identityIDs()) {
    if((await stored<IdentityMetadata>('metadata:' + id))?.home !== home) continue;
    const custody = await stored<CustodyRecord>(custodyKey(slot, id));
    if(custody && (await stored(journalKey(id)) || await legacyProfile(decode(custody.profile)))) chats.push(id);
  }
  return chats;
}

/** Phase `signed`: preconditions first, then the record, the successor's profile and its device, journaled. */
function start(slot: number, id?: string) {
  return exclusively(() => useIdentity(slot, async(secret, info, save) => {
    if(await stored(journalKey(info.id))) return;
    if(!secret.seed) throw new Error('Enter the recovery words on this device first.');
    const client = await diemClient();
    if(now() >= client.legacyCutoff) throw {type: 'IDENTITY_SUCCESSION_CLOSED'};
    // The DC accepts a succession only as the identity's home, for a numbered account or bound chat.
    if(!info.namespace || !info.account || (id && (await stored<IdentityMetadata>('metadata:' + id))?.home !== identityHome(slot))) {
      throw new Error('This identity is hosted on another DC. Update its keys there.');
    }
    const kind = await identityDiemKind(id);
    // Start from the revision every name serves: replay an unanswered PUT, adopt a newer published revision.
    if((await stored<HostedNames>('hosting:' + info.id))?.pending && await publishHosted(info.id, Array.from(decode(secret.profile)), info.domains)) {
      await save(info, false);
    }
    const saved = secret.profile;
    info = await latestPublishedProfile(slot, secret, info, kind);
    if(secret.profile !== saved) await save(info, false);
    else if(secret.publicationPending) {
      if(await publicationPending(info.domains, info.profile)) throw {type: 'BLAH_PUBLICATION_PENDING'};
      await save(info, false);
    }
    const {identityKey} = await client.verifyProfile(new Uint8Array(info.profile), now(), {verify: verifySignature});
    if(!identityAlgorithm(identityKey)?.legacy) throw new Error('This identity already uses current keys.');
    const {record, successor} = await client.seeds.succession(secret.seed, identityKey);
    const device = await client.deviceKeys.generate();
    // The runtime signs the successor's first profile from the predecessor's, homed at the slot's DC.
    const next: IdentitySecret = {domain: secret.domain, profile: secret.profile, identity: successor, device, renewal: secret.renewal};
    const signed = await diem('succeed', next, {}, slot, kind);
    const journal: Journal = {kind, predecessor: info.id, successor: signed.id, namespace: signed.namespace,
      record: Array.from(record), profile: signed.profile, device, domain: secret.domain, phase: 'signed'};
    await storeEntries([[journalKey(info.id), journal]]);
  }, false, id));
}

/** Writes `changes` to the journal unless another context finished or replaced it meanwhile. */
function updateJournal(journal: Journal, changes: Partial<Journal>) {
  return exclusively(async() => {
    const current = await stored<Journal>(journalKey(journal.predecessor));
    if(current?.successor !== journal.successor) throw new Error('The identity succession changed. Reopen it.');
    const next = {...current, ...changes};
    await storeEntries([[journalKey(journal.predecessor), next]]);
    return next;
  });
}

async function serves(domain: string, id: string) {
  const bytes = await fetchProfile(domain);
  return !!bytes && (await (await diemClient()).verifyProfile(bytes, now(), {verify: verifySignature})).id === id;
}

/**
 * Phase `transferred`: hosted names move in one request at a host that supports it (a host that does not is
 * refused, `successionUnsupported`); own domains must serve the successor's profile, published by hand. A name
 * this browser holds no hosting record for is probed at its host first, as a restore does.
 */
async function transfer(slot: number, id?: string) {
  let {journal} = await predecessorJournal(slot, id);
  if(!journal) throw new Error('No identity key update is in progress.');
  if(journal.phase === 'transferred') return;
  const {domains} = await (await diemClient()).verifyProfile(new Uint8Array(journal.profile), now(), {verify: verifySignature});
  let state = await stored<HostedNames>('hosting:' + journal.predecessor);
  if(!state && !journal.moved && (state = await probeHostedNames(domains, journal.predecessor))) await stored('hosting:' + journal.predecessor, state);
  const hosted = state ? hostedLabels(state.domain, domains).map((label) => hostedDomain(state.domain, label)) : [];
  if(state?.held.length && !journal.moved) {
    if(!journal.transferring) journal = await updateJournal(journal, {transferring: true});
    try {
      await transferHosted(journal.predecessor, journal.successor, journal.profile, journal.record);
    } catch(error) {
      const type = (error as {type?: string}).type;
      // An earlier transfer was answered after all: the names already serve this successor.
      if(type !== 'identity-succeeded' || !await serves(hosted[0] || journal.domain, journal.successor)) {
        // The host refused the request itself: nothing moved, and the update can be cancelled again.
        if(refusedTransfers.has(type)) await updateJournal(journal, {transferring: false});
        throw error;
      }
      await stored('hosting:' + journal.successor, {domain: state.domain, held: state.held, proofs: {}});
    }
    journal = await updateJournal(journal, {moved: true});
  }
  const publish: string[] = [];
  for(const domain of domains.filter((name) => !hosted.includes(name))) {
    // A domain that cannot be read from here counts as not yet published.
    if(await publicationPending([domain], journal.profile).catch(() => true)) publish.push(domain);
  }
  await updateJournal(journal, publish.length ? {publish} : {publish: [], phase: 'transferred'});
}

/** A host's refusals of a name transfer, each before anything moved (hosting.ts keeps their codes). */
const refusedTransfers = new Set(['successionUnsupported', 'successionMismatch', 'invalid-succession', 'legacy-algorithm', 'succession-closed']);

/**
 * Accepted: the successor's new device proves `blah.succeedIdentity` on this slot's session. A proof refused on
 * the DC's ID (`IDENTITY_HOME_INVALID`: the DC re-keyed since the successor was signed) follows the DC once and
 * retries with a fresh challenge. The journaled successor keeps its home at the DC's former ID, which the DC
 * accepts until the cutoff; the successor re-points like any custody at its first use after `finish`.
 */
async function commit(slot: number, api: ApiManager, request: SuccessionRequest): Promise<SuccessionStatus> {
  const {journal} = await predecessorJournal(slot, request.id);
  if(!journal) throw new Error('No identity key update is in progress.');
  if(journal.phase !== 'transferred') throw new Error('Publish the new profile first.');
  const networker = await api.getNetworker(await api.getBaseDcId());
  const signer: ProofSigner = {domain: journal.domain, kind: journal.kind,
    use: (action) => action({domain: journal.domain, profile: encode(new Uint8Array(journal.profile)), device: journal.device})};
  try {
    await followingDC(slot, () => provenCallWith(slot, networker, signer, 'blah.succeedIdentity',
      {succession: new Uint8Array(journal.record), password: request.password}));
  } catch(error) {
    // A retry after the DC accepted (its answer was lost) finishes from the record the DC holds.
    if((error as {type?: string}).type !== 'IDENTITY_SUCCEEDED' || !await accepted(api, journal)) throw error;
  }
  await finish(slot, request.id, journal);
  return {...await status(slot, request.id), done: true};
}

async function accepted(api: ApiManager, journal: Journal) {
  const answer = await api.invokeApi('blah.getIdentitySuccession', {identity: bytesFromHex(journal.predecessor)});
  if(answer._ !== 'blah.identitySuccession') return false;
  const verified = await (await diemClient()).verifyIdentitySuccession(answer.record, {verify: verifySignature});
  return verified.predecessor === journal.predecessor && verified.successor === journal.successor;
}

/** One write: custody (same seed, the successor's device), slot binding, metadata, domain and names move. */
function finish(slot: number, id: string | undefined, journal: Journal) {
  return exclusively(async() => {
    const secret = await openCustody(slot, id);
    try {
      if(secret.id !== journal.predecessor) return;
      const hosting = await stored<HostedNames>('hosting:' + journal.successor) ?? await stored<HostedNames>('hosting:' + journal.predecessor);
      const {domains} = await (await diemClient()).verifyProfile(new Uint8Array(journal.profile), now(), {verify: verifySignature});
      const next: IdentitySecret = {domain: journal.domain, profile: encode(new Uint8Array(journal.profile)), seed: secret.seed,
        device: journal.device, renewal: secret.renewal, publicationPending: false, hosting: portableHosting(hosting, domains)};
      const metadata = await stored<IdentityMetadata>('metadata:' + journal.predecessor);
      const entries: [string, unknown][] = [
        [custodyKey(slot, id && journal.successor), await sealCustody(next, journal.successor)],
        ['domain:' + journal.successor, journal.domain],
        ['metadata:' + journal.successor, {...metadata, kind: metadata?.kind ?? (id ? 'channel' : 'user'),
          home: metadata?.home ?? identityHome(slot), namespace: journal.namespace}],
        ['hosting:' + journal.successor, hosting ?? null],
        ['domain:' + journal.predecessor, null], ['metadata:' + journal.predecessor, null],
        ['hosting:' + journal.predecessor, null], [journalKey(journal.predecessor), null]
      ];
      // A chat's custody is keyed by its ID, as are the chat setups that made it (`attempt:<authority>:<n>`);
      // the slot's own custody is replaced in place.
      if(id) {
        entries.push([custodyKey(slot, journal.predecessor), null]);
        for(const key of await storedKeys('attempt:')) {
          if(await stored(key) === journal.predecessor) entries.push([key, journal.successor]);
        }
      } else entries.push(['slot:' + slot, journal.namespace], [refetchKey(slot), true]);
      await storeEntries(entries);
    } finally { secret.seed?.fill(0); }
  });
}

/** Only before a host was asked to move the names: afterwards they may serve the successor and the update must finish. */
function discard(slot: number, id?: string) {
  return exclusively(async() => {
    const {journal} = await predecessorJournal(slot, id);
    if(!journal) return;
    if(namesMayServeSuccessor(journal)) throw new Error('Your names already moved to the new keys. Finish the update.');
    await storeEntries([[journalKey(journal.predecessor), null]]);
  });
}

/**
 * Whether the slot's custody, about to be removed by a logout, is a legacy identity past the cutoff: the
 * sign-in card then says why (`IDENTITY_ALGORITHM_RETIRED`). Never fails a logout.
 */
export async function retiredNotice(slot: number): Promise<[string, unknown][]> {
  try {
    const custody = await stored<CustodyRecord>(custodyKey(slot));
    const client = await diemClient();
    if(custody && now() >= client.legacyCutoff && await legacyProfile(decode(custody.profile))) {
      return [[noticeKey(slot), 'IDENTITY_ALGORITHM_RETIRED']];
    }
  } catch{ /* The notice is only an explanation. */ }
  return [];
}
