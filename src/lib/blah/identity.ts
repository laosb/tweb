import type {DeviceLinkApproval, DeviceLinkOpened, HostingPlanName, ProfileInfo} from '@blahdiem/diem';
import {diemClient, verifySignature} from '@lib/blah/runtime';
import bytesFromHex from '@helpers/bytes/bytesFromHex';
import {fetchProfile, profileDomain, unreadableProfile} from '@lib/blah/profile';
import {renewalDue, renewalPolicy, RenewalPolicy} from '@lib/blah/renewal';
import {ensureBlahConfig, getBlahConfig, setBlahConfig, type BlahConfig} from '@config/blah';
import rootScope from '@lib/rootScope';
import type {ActiveAccountNumber} from '@lib/accounts/types';
import {bindHomeStorage} from '@lib/blah/homeStorage';
import {dcDomain, fetchDCProfile, followDC, profileConfig, type SavedDC} from '@lib/blah/discovery';
import {decode, encode, exclusively, identityIDs, stored, storeEntries} from '@lib/blah/vault';
import {diem, DiemKind, IdentityInfo, IdentitySecret} from '@lib/blah/wasm';
import {deriveIdentity, deviceAlgorithm, identityAlgorithm, keyCodes} from '@lib/blah/signing';
import {ChatProfileKind, isChatProfileKind} from '@lib/blah/chatProfileKind';
import {localChatId, type ResolveChat} from '@lib/blah/chatLocalId';
import {custodyKey, openCustody, sealCustody} from '@lib/blah/custody';
import {journalKey, namesMayServeSuccessor} from '@lib/blah/successionHold';
import {HostedNames, hostedDomain, hostingAPI, planHostedName, portableHosting, probeHostedNames, publishHosted} from '@lib/blah/hosting';

export type IdentityKind = 'user' | 'channel';
/** `profileKind`: a chat identity's signed kind; custody saved before communities had one is `channel`. */
export type IdentityMetadata = {kind: IdentityKind, profileKind?: ChatProfileKind, chatId?: ChatId, title?: string, namespace?: string, home?: string};
/**
 * A user identity's hosting from its verified profile, and the DC of the account slot viewing it.
 * `repointPending`: the home still names the slot's DC by the ID it had before re-keying.
 */
export type IdentityHosting = {dc: string, domain?: string, account?: string, epoch: string, current: boolean,
  repointPending: boolean, slot: {dc: string, domain: string}};
type CurrentInfo = IdentityInfo;
/**
 * `identityAlgorithm` and `deviceAlgorithm` are names from `signing.ts`'s tables (undefined for an unknown key);
 * `legacy`: the identity key stops acting at `cutoff`, the runtime's `legacyCutoff` (Unix seconds).
 */
export type IdentityView = Omit<CurrentInfo, 'proof'> & Partial<IdentityMetadata> & {domain: string, renewal: RenewalPolicy,
  publicationPending: boolean, holder: boolean, hosting?: IdentityHosting, hostedNames?: HostedNames, hostingAvailable?: boolean,
  identityAlgorithm?: string, deviceAlgorithm?: string, legacy: boolean, deviceLegacy: boolean, cutoff: number};
export type IdentityRequest = {
  action: 'suggestDomain' | 'list' | 'create' | 'restore' | 'inspect' | 'renew' | 'renewal' | 'publication' |
    'domains' | 'home' | 'hostingCapability' | 'hostingPlan' | 'hostingClaim' | 'hostingStatus' | 'retryPublication' |
    'generateWords' | 'words' | 'enterWords' | 'removeWords' | 'attempt' | 'discardEnrollment',
  id?: string,
  kind?: IdentityKind,
  /** The kind a new chat identity signs; see `changeProfileKind`. */
  profileKind?: ChatProfileKind,
  attempt?: string,
  domain?: string,
  domains?: string[],
  hosted?: {domain: string, label: string, proofs?: Record<string, number[]>},
  phrase?: string,
  renewal?: RenewalPolicy
};
export type IdentityActions = (request: IdentityRequest) => Promise<IdentityResponse>;
export type IdentitySummary = {id: string, domain?: string} & Partial<IdentityMetadata>;
export type IdentityResponse = {domain?: string, ids?: string[], identities?: IdentitySummary[], identity?: IdentityView,
  publication?: {profile: number[], pending: boolean}, words?: string[], retired?: boolean,
  unfinished?: boolean, managed?: boolean, hostingAvailable?: boolean, hostingPlan?: HostingPlanName, available?: boolean};
const renewalTimers = new Map<string, ReturnType<typeof setTimeout>>();

export {requireHomeStorage} from '@lib/blah/homeStorage';

/** Public DC domains this browser knows: account slots' DCs and home-change destinations. */
async function knownDCDomain(dc: string) {
  for(let slot = 1; slot <= 4; slot++) {
    const saved = await stored<SavedDC>('dc-profile:' + slot);
    if(saved && (saved.version.id === dc || saved.version.predecessor === dc)) return saved.domain;
  }
  return stored<string>('dc-domain:' + dc);
}

async function hosting({home}: ProfileInfo, slot: number): Promise<IdentityHosting | undefined> {
  if(!home) return;
  const current = getBlahConfig(slot)!.home!;
  const repointPending = !!current.predecessor && home.dc === current.predecessor;
  const here = home.dc === current.identity || repointPending;
  return {dc: home.dc, domain: here ? current.domain : await knownDCDomain(home.dc),
    account: home.account ?? undefined, epoch: home.epoch, current: here, repointPending,
    slot: {dc: current.identity, domain: current.domain}};
}

export async function view(secret: IdentitySecret, info: CurrentInfo, kind: IdentityKind, slot: number): Promise<IdentityView> {
  const {proof: _, ...publicInfo} = info;
  const client = await diemClient();
  const verified = await client.verifyProfile(new Uint8Array(info.profile), Math.floor(Date.now() / 1000), {verify: verifySignature});
  const identityKey = identityAlgorithm(verified.identityKey);
  const deviceKey = deviceAlgorithm(secret.device?.publicKey);
  return {...publicInfo, kind, holder: !!secret.seed, domain: secret.domain, renewal: renewalPolicy(secret.renewal), publicationPending: !!secret.publicationPending,
    hostedNames: await stored<HostedNames>('hosting:' + info.id),
    hostingAvailable: !!secret.identity && !!client.hosting,
    identityAlgorithm: identityKey?.name, deviceAlgorithm: deviceKey?.name,
    legacy: !!identityKey?.legacy, deviceLegacy: !!deviceKey?.legacy, cutoff: client.legacyCutoff,
    ...(kind === 'user' ? {hosting: await hosting(verified, slot)} : {})};
}

export type Save = (info: IdentityInfo, pending?: boolean, entries?: [string, unknown][]) => Promise<void>;
export type IdentityOperation<T> = (secret: IdentitySecret, info: CurrentInfo, save: Save) => Promise<T>;

/** The slot's signer: the user identity this account slot is (or will be) bound to, hosted at its DC. */
export function withIdentity<T>(slot: number, action: IdentityOperation<T>, maintain = true): Promise<T> {
  return exclusively(() => useIdentity(slot, action, maintain, undefined, true));
}

/** The kind the runtime signs custody as: the account's `user`, or the chat identity's saved kind. */
export async function identityDiemKind(id?: string): Promise<DiemKind> {
  if(!id) return 'user';
  return (await stored<IdentityMetadata>('metadata:' + id))?.profileKind || 'channel';
}

export function withResourceIdentity<T>(slot: number, id: string, action: IdentityOperation<T>, maintain = true): Promise<T> {
  if(!id) throw new Error('Select a chat identity.');
  return exclusively(() => useIdentity(slot, action, maintain, id));
}

// Caller holds the vault lock. Seeds exist in memory only for this operation.
export async function useIdentity<T>(slot: number, action: IdentityOperation<T>, maintain = true, id?: string, signer = false): Promise<T> {
  const kind = await identityDiemKind(id);
  const secret = await openCustody(slot, id);
  try {
    const save: Save = async(next, pending = true, entries = []) => {
      secret.profile = encode(new Uint8Array(next.profile));
      secret.publicationPending = pending;
      secret.hosting = portableHosting(entries.find(([key]) => key === 'hosting:' + next.id)?.[1] as HostedNames ||
        await stored<HostedNames>('hosting:' + next.id), next.domains);
      await storeEntries([[custodyKey(slot, id), await sealCustody(secret, next.id)], ['domain:' + next.id, secret.domain], ...entries]);
    };
    let info: CurrentInfo = await diem('inspect', secret, {}, slot, kind);
    if(id && info.id !== id) throw new Error('Identity custody mismatch.');
    const {predecessor} = getBlahConfig(slot)!.home!;
    if(!info.namespace && predecessor) info = await followHome(slot, secret, info, kind, save, id);
    if(signer && !info.namespace && predecessor) {
      // Not re-pointed yet: until the cutoff `prove` answers for a home naming the DC's former ID, under that namespace.
      const {namespace} = await diem('inspect', secret, {dc: bytesFromHex(predecessor)}, slot, kind);
      info = {...info, namespace};
    }
    if(signer) {
      if(!info.namespace) throw Object.assign(new Error('This identity is hosted on another DC. Change its home DC in Blah Identity to sign in here.'), {code: 'wrongHome'});
      const binding = await stored<string>('slot:' + slot);
      if(binding && binding !== info.namespace) throw new Error('This account slot belongs to another identity.');
    }
    if(maintain) {
      try {
        if(await retryHostedPublication(secret, info)) await save(info, false);
        if(secret.seed && renewalPolicy(secret.renewal).autoRenew && renewalDue(info)) {
          info = await latestPublishedProfile(slot, secret, info, kind);
          info = await diem('renew', secret, {}, slot, kind);
          await save(info);
        }
        // A seedless device's only own revision is a re-point (followHome), retried here like any other.
        if(secret.publicationPending) info = await retryPublication(slot, secret, info, kind, save);
      } catch{
        // A failed publisher keeps signed bytes durable for the next attempt.
      }
    }
    scheduleRenewal(slot, id);
    return await action(secret, info, save);
  } finally {
    secret.seed?.fill(0);
    secret.identity = undefined;
  }
}

/**
 * The slot's DC re-keyed and this custody's home still names its former ID: re-point it, seed or not. A revision
 * another device already published that names the new ID is adopted instead of signing a second one. Caller holds
 * the vault lock. Returns `info` unchanged when the home is not the DC's predecessor or the slot binding differs.
 */
async function followHome(slot: number, secret: IdentitySecret, info: CurrentInfo, kind: DiemKind, save: Save, id?: string) {
  const home = getBlahConfig(slot)!.home!;
  const client = await diemClient();
  const verified = await client.verifyProfile(new Uint8Array(info.profile), Math.floor(Date.now() / 1000), {verify: verifySignature});
  if(verified.home?.dc !== home.predecessor) return info;
  // The namespace this custody had at the former ID must be the one this slot or chat was bound to.
  const before = await diem('inspect', secret, {dc: bytesFromHex(home.predecessor!)}, slot, kind);
  const metadata = await stored<IdentityMetadata>('metadata:' + info.id);
  const binding = id ? metadata?.namespace : await stored<string>('slot:' + slot);
  if(binding && binding !== before.namespace) return info;
  let next = await publishedRepoint(slot, secret, info, kind);
  const pending = !next;
  if(!next) {
    try {
      const dc = await stored<SavedDC>('dc-profile:' + slot);
      next = await diem('repoint', secret, {dcProfile: decode(dc.profile)}, slot, kind);
    } catch{
      // Until the cutoff `prove` still answers from the former ID; the next use tries again.
      return info;
    }
  }
  const entries: [string, unknown][] = [];
  if(!id && binding) entries.push(['slot:' + slot, next.namespace]);
  if(metadata) entries.push(['metadata:' + info.id, {...metadata, namespace: next.namespace}]);
  await save(next, pending, entries);
  if(!pending) return next;
  try {
    // A device that never recorded the names (a seedless linked device) finds their host as a restore does.
    const found = !await stored('hosting:' + next.id) && await probeHostedNames(next.domains, next.id);
    if(found) await stored('hosting:' + next.id, found);
    if(await publish(secret, next)) await save(next, false);
  } catch(error) {
    // Another device published its re-pointed revision first.
    const published = (error as {type?: string}).type === 'BlahHostingStale' && await publishedRepoint(slot, secret, next, kind);
    if(published) {
      next = published;
      await save(next, false);
    }
  }
  return next;
}

const hostProbes = new Map<string, number>();

/**
 * A pending revision's next attempt. A seedless device without a hosting record looks for the names' host again
 * (at most hourly: the host may have been unreachable at the re-point), and adopts the revision another device
 * published first when the host refuses its own as stale.
 */
async function retryPublication(slot: number, secret: IdentitySecret, info: CurrentInfo, kind: DiemKind, save: Save) {
  if(!secret.seed && !await stored('hosting:' + info.id) && !(Date.now() < (hostProbes.get(info.id) ?? 0))) {
    hostProbes.set(info.id, Date.now() + 3_600_000);
    const found = await probeHostedNames(info.domains, info.id);
    if(found) await stored('hosting:' + info.id, found);
  }
  try {
    if(await publish(secret, info)) await save(info, false);
    return info;
  } catch(error) {
    const published = !secret.seed && (error as {type?: string}).type === 'BlahHostingStale' && await publishedRepoint(slot, secret, info, kind);
    if(!published) throw error;
    await save(published, false);
    return published;
  }
}

/** The published revision when it names the slot's DC by its current ID and still lists this device; custody is kept otherwise. */
async function publishedRepoint(slot: number, secret: IdentitySecret, current: CurrentInfo, kind: DiemKind) {
  const bytes = await fetchProfile(secret.domain).catch((): undefined => undefined);
  if(!bytes) return;
  const custody = secret.profile;
  secret.profile = encode(bytes);
  try {
    const published = await diem('inspect', secret, {}, slot, kind);
    if(published.id === current.id && published.namespace && published.devices.some((device) => device.current)) return published;
  } catch{ /* Not a revision this device can use. */ }
  secret.profile = custody;
}

/** A proof refused on the DC's ID: the runtime's codes, the DC's RPC errors, or custody hosted at another ID. */
const dcIDErrors = new Set(['wrongHome', 'invalidChallenge', 'IDENTITY_CHALLENGE_INVALID', 'IDENTITY_HOME_INVALID']);

/**
 * Runs a proven call; when it fails on the DC's ID, refetches the DC's profile once. If the DC re-keyed, the
 * worker re-pins in place, tells the slot's tabs (`blah_home_followed`) and retries the call once.
 */
export async function followingDC<T>(slot: number, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch(error) {
    const {type, code, message} = (error ?? {}) as {type?: string, code?: string, message?: string};
    if(![type, code, message].some((value) => !!value && dcIDErrors.has(value))) throw error;
    const config = await followDC(slot, getBlahConfig(slot)?.home?.identity).catch((): undefined => undefined);
    if(!config) throw error;
    setBlahConfig(slot, config);
    rootScope.dispatchEventOfAccount(slot as ActiveAccountNumber, 'blah_home_followed', slot);
    return call();
  }
}

function scheduleRenewal(slot: number, id?: string) {
  const key = custodyKey(slot, id);
  if(renewalTimers.has(key)) return;
  renewalTimers.set(key, setTimeout(async() => {
    renewalTimers.delete(key);
    try { await exclusively(() => useIdentity(slot, async() => {}, true, id)); }
    catch{ /* Custody may have been removed by logout. */ }
  }, 60_000));
}

export async function startIdentityMaintenance(slot: number) {
  if(await stored(custodyKey(slot))) scheduleRenewal(slot);
  for(const id of await identityIDs()) {
    if((await stored<IdentityMetadata>('metadata:' + id))?.home === identityHome(slot)) scheduleRenewal(slot, id);
  }
}

export {requireAccountBinding} from '@lib/blah/accountStorage';

export async function bindIdentity(slot: number) {
  return withIdentity(slot, async(secret, info) => {
    await stored('slot:' + slot, info.namespace);
    return secret.domain;
  });
}

async function retryHostedPublication(secret: IdentitySecret, info: IdentityInfo) {
  if((await stored<HostedNames>('hosting:' + info.id))?.pending) return publish(secret, info);
  return false;
}

export async function publish(secret: IdentitySecret, info?: IdentityInfo) {
  if(info) return publishHosted(info.id, Array.from(decode(secret.profile)), info.domains);
}

async function listIdentities() {
  return Promise.all((await identityIDs()).map(async(id) => ({id, domain: await stored<string>('domain:' + id),
    ...await stored<IdentityMetadata>('metadata:' + id)})));
}

/** Whether a saved chat number is the connected DC's own: the identity was saved hosted at this slot's DC. */
export function chatHomedAtSlot(slot: number, entry: Partial<IdentityMetadata>) {
  return !!entry.namespace && entry.home === identityHome(slot);
}

/** The chat identity whose chat has this number on the slot's DC; one homed elsewhere is found by its domain. */
export async function chatIdentityForId(slot: number, chatId: ChatId, resolve: ResolveChat) {
  const home = identityHome(slot);
  const held = (await listIdentities()).filter((entry) => entry.kind === 'channel' && entry.chatId && (!entry.home || entry.home === home));
  const local = held.find((entry) => chatHomedAtSlot(slot, entry) && entry.chatId === chatId);
  if(local) return local;
  const foreign = held.filter((entry) => !chatHomedAtSlot(slot, entry));
  const numbers = await Promise.all(foreign.map((entry) => localChatId(entry, false, resolve, `${slot}:${home}`).catch((): undefined => undefined)));
  return foreign.find((_entry, index) => numbers[index] === chatId);
}

/** The namespace authority of a home: its DC's first identity ID, which stays when the DC re-keys. */
function homeAuthority(home: NonNullable<BlahConfig['home']>) {
  return home.authority ?? home.identity;
}

export function identityHome(slot: number) {
  const home = getBlahConfig(slot)!.home!;
  return `${homeAuthority(home)}:${home.generation}`;
}

export async function identityAction(slot: number, request: IdentityRequest): Promise<IdentityResponse> {
  if(request.action === 'generateWords') {
    const seed = await (await diemClient()).seeds.generate();
    try { return {words: seed.words}; } finally { seed.entropy.fill(0); }
  }
  if(request.action === 'hostingCapability') return {hostingAvailable: !!(await diemClient()).hosting};
  if(request.action === 'hostingStatus') return {available: !!await stored(custodyKey(slot, request.kind === 'channel' ? request.id : undefined))};
  await ensureBlahConfig(slot);
  if(!getBlahConfig(slot)?.home) throw new Error('This build needs a decentralized Blah bootstrap.');
  await bindHomeStorage(getBlahConfig(slot)!.home!, slot);
  if(request.action === 'discardEnrollment') {
    return exclusively(async() => {
      const enrollment = await stored<{id: string}>('enrollment:' + slot);
      if(!enrollment || enrollment.id !== request.id) throw new Error('This sign-in is already complete.');
      await storeEntries([[custodyKey(slot), null], ['slot:' + slot, null], ['enrollment:' + slot, null]]);
      return {};
    });
  }
  if(request.action === 'attempt') {
    return exclusively(async() => {
      const id = await stored<string>(chatAttemptKey(slot, request.attempt!));
      if(!id) return {};
      return useIdentity(slot, async(secret, info) => ({identity: await view(secret, info, 'channel', slot)}), false, id);
    });
  }
  if(request.action === 'inspect' && !request.id && await stored('slot:' + slot) === 'managed-account') return {managed: true};
  if(request.action === 'suggestDomain') {
    try {
      const secret = await openCustody(slot);
      secret.seed?.fill(0);
      return {domain: secret.domain};
    } catch{ return {}; }
  }
  if(request.action === 'list') {
    const identities = request.kind === 'channel' ? await listIdentities() : [];
    return {ids: identities.map((entry) => entry.id), identities};
  }
  const kind = request.kind || (request.id && (await stored<IdentityMetadata>('metadata:' + request.id))?.kind) || 'user';
  const diemKind = kind === 'channel' ? await identityDiemKind(request.id) : 'user';
  const use = <T>(action: IdentityOperation<T>, maintain = true) => {
    if(kind === 'channel' && !request.id) throw new Error('Select a chat identity.');
    return exclusively(() => useIdentity(slot, action, maintain, kind === 'channel' ? request.id : undefined));
  };
  if(request.action === 'hostingPlan') {
    return {hostingPlan: await planHostedName(request.hosted!.domain, request.hosted!.label, request.id || '0'.repeat(64))};
  }
  if(request.action === 'publication') {
    // Check public hosting outside the custody transaction.
    const {domains, profile} = await use(async(_secret, info) => ({domains: info.domains, profile: info.profile}), false);
    return {publication: {profile, pending: await publicationPending(domains, profile)}};
  }
  if(request.action === 'create' || request.action === 'restore') {
    const domain = profileDomain(request.domain);
    const profile = request.action === 'restore' && await fetchProfile(domain);
    if(request.action === 'restore' && !profile) throw new Error('No profile is published at this domain.');
    const runtime = await diemClient();
    const verified: ProfileInfo | undefined = profile ? await runtime.verifyProfile(profile, Math.floor(Date.now() / 1000), {verify: verifySignature}) : undefined;
    const restoredHosting = verified ? await probeHostedNames(verified.domains) : undefined;
    return exclusively(async() => {
      const client = runtime;
      const seed = await client.seeds.restore(request.phrase || '');
      let secret: IdentitySecret | undefined;
      try {
        if(verified && (isChatProfileKind(verified.kind) ? 'channel' : 'user') !== kind) throw new Error('The profile has a different identity kind.');
        // A restored chat identity keeps its signed kind; a new one proposes the target's.
        const profileKind: DiemKind = kind === 'user' ? 'user' :
          verified ? verified.kind as ChatProfileKind : request.profileKind || 'channel';
        const attemptKey = request.attempt && kind === 'channel' && chatAttemptKey(slot, request.attempt);
        const previous = attemptKey && await stored<string>(attemptKey);
        if(previous) return await useIdentity(slot, async(secret, info) => {
          const derived = await deriveIdentity(client, seed, info.profile);
          if(derived.id !== info.id || secret.domain !== domain || await identityDiemKind(previous) !== profileKind) {
            throw new Error('This chat setup already has different recovery words or a domain.');
          }
          return {identity: await view(secret, info, kind, slot)};
        }, false, previous);
        if(kind === 'user' && await stored(custodyKey(slot))) throw new Error('This account slot already has an identity.');
        const identity = await client.seeds.identity(seed, verified?.identityKey);
        if(kind === 'channel' && await stored(custodyKey(slot, identity.id))) throw new Error('This chat identity is already held in this browser.');
        if(verified && verified.id !== identity.id) throw new Error('The recovery words do not match this domain.');
        if(request.hosted) {
          await hostingAPI();
          if(domain !== hostedDomain(profileDomain(request.hosted.domain), request.hosted.label)) throw {type: 'BlahHostingInvalid'};
        }
        secret = {domain, profile: profile ? encode(profile) : '', seed, identity,
          device: await client.deviceKeys.generate(), renewal: renewalPolicy(request.renewal), publicationPending: true};
        const info = await diem(verified ? 'enroll' : 'create', secret, {}, slot, profileKind);
        secret.profile = encode(new Uint8Array(info.profile));
        const claim: HostedNames | undefined = request.hosted ? {domain: profileDomain(request.hosted.domain), held: [], proofs: {}, unclaimed: request.hosted.label} : restoredHosting;
        secret.hosting = portableHosting(claim, info.domains);
        await storeEntries([[custodyKey(slot, kind === 'channel' ? info.id : undefined), await sealCustody(secret, info.id)],
          ['domain:' + info.id, domain], ['metadata:' + info.id, {kind, namespace: info.namespace, home: identityHome(slot),
            ...(profileKind !== 'user' ? {profileKind} : {}),
            ...(kind === 'channel' && info.account ? {chatId: Number(info.account)} : {})}],
          ...(kind === 'user' ? [['enrollment:' + slot, {id: info.id, kind: 'words'}] as [string, unknown]] : []),
          ...(attemptKey ? [[attemptKey, info.id] as [string, unknown]] : []),
          ...(claim ? [['hosting:' + info.id, claim] as [string, unknown]] : [])]);
        scheduleRenewal(slot, kind === 'channel' ? info.id : undefined);
        return await useIdentity(slot, async(secret, info, save) => {
          if(!request.hosted && await publish(secret, info)) await save(info, false);
          return {identity: await view(secret, info, kind, slot)};
        }, false, kind === 'channel' ? info.id : undefined);
      } finally { seed.fill(0); if(secret) secret.identity = undefined; }
    });
  }
  if(request.action === 'home') return changeHome(slot, request, kind);
  return use(async(secret, current, save) => {
    if(request.id && current.id !== request.id) throw new Error('Identity custody mismatch.');
    if(request.action === 'inspect') return {identity: await view(secret, current, kind, slot),
      unfinished: kind === 'user' && !!await stored('enrollment:' + slot)};
    if(request.action === 'words') {
      if(!secret.seed) throw new Error('Enter the recovery words on this device first.');
      return {words: await (await diemClient()).seeds.words(secret.seed)};
    }
    if(request.action === 'enterWords') {
      const seed = await (await diemClient()).seeds.restore(request.phrase || '');
      try {
        const derived = await deriveIdentity(await diemClient(), seed, current.profile);
        if(derived.id !== current.id) throw new Error('The recovery words do not match this identity.');
        secret.seed?.fill(0);
        secret.seed = seed;
        secret.identity = derived;
        await save(current, !!secret.publicationPending);
        return {identity: await view(secret, current, kind, slot)};
      } finally { seed.fill(0); }
    }
    if(request.action === 'removeWords') {
      secret.seed?.fill(0);
      secret.seed = undefined;
      secret.identity = undefined;
      await save(current, !!secret.publicationPending);
      return {identity: await view(secret, current, kind, slot)};
    }
    if(!secret.seed) throw new Error('Enter the recovery words on this device first.');
    let info = current;
    // Resolve ambiguous PUTs before signing another hosted revision.
    if(request.action !== 'retryPublication' && await retryHostedPublication(secret, info)) {
      await save(info, false);
    }
    let entries: [string, unknown][] = [];
    if(request.action === 'retryPublication') {
      if(await publish(secret, info)) await save(info, false);
      return {identity: await view(secret, info, kind, slot)};
    } else if(request.action === 'hostingClaim') {
      await hostingAPI();
      const hosted = request.hosted!;
      const domain = profileDomain(hosted.domain);
      const state = await stored<HostedNames>('hosting:' + current.id);
      if(state && state.domain !== domain) throw {type: 'BlahHostingDomainMismatch'};
      const name = profileDomain(hostedDomain(domain, hosted.label));
      const abandoned = state?.unclaimed && !state.held.includes(state.unclaimed) ? hostedDomain(domain, state.unclaimed) : undefined;
      const domains = current.domains.filter((name) => name !== abandoned);
      domains.push(name);
      const unique = [...new Set(domains)];
      if(unique.join() !== current.domains.join()) info = await diem('domains', secret, {domains: unique}, slot, diemKind);
      secret.domain = info.domains[0];
      entries = [['hosting:' + current.id, {domain, held: (state?.held || []).filter((label) => label !== hosted.label || !hosted.proofs?.[label]), unclaimed: hosted.label, proofs: {...state?.proofs, ...hosted.proofs}}]];
    } else if(request.action === 'renewal') {
      secret.renewal = renewalPolicy(request.renewal);
      await save(info, !!secret.publicationPending);
      return {identity: await view(secret, info, kind, slot)};
    } else if(request.action === 'domains') {
      info = await diem('domains', secret, {domains: request.domains}, slot, diemKind);
      secret.domain = info.domains[0];
    } else {
      info = await latestPublishedProfile(slot, secret, info, diemKind);
      info = await diem(request.action, secret, {}, slot, diemKind);
    }
    await save(info, true, entries); // Signed bytes and claim proofs are durable before PUT.
    if(await publish(secret, info)) await save(info, false);
    return {identity: await view(secret, info, kind, slot)};
  }, false);
}

/**
 * Moves a user identity to another DC: a newer home epoch with no account, which the
 * destination allocates at signup. Whichever DC receives that profile ends the old account.
 */
async function changeHome(slot: number, request: IdentityRequest, kind: IdentityKind): Promise<IdentityResponse> {
  if(kind !== 'user') throw new Error('Only a user identity can change its home DC.');
  // Fetch and verify the destination outside the custody lock, as DC discovery does.
  const domain = dcDomain(request.domain || '');
  const home = (await profileConfig(domain, await fetchDCProfile(domain))).config.home!;
  return exclusively(() => useIdentity(slot, async(secret, current, save) => {
    if(request.id && current.id !== request.id) throw new Error('Identity custody mismatch.');
    // The move would end the account the unfinished succession still needs (and sign this slot out).
    if(namesMayServeSuccessor(await stored(journalKey(current.id)))) throw new Error('Moving your names to the new keys has started. Finish the update.');
    await retryHostedPublication(secret, current);
    let info: IdentityInfo;
    try {
      info = await diem('home', secret, {dc: bytesFromHex(home.identity), dcDomain: domain, generation: home.generation}, slot);
    } catch(error) {
      if((error as Error).message === 'wrongHome') throw new Error('This identity is already hosted on ' + domain + '.');
      throw error;
    }
    const retired = !!current.namespace && await stored<string>('slot:' + slot) === current.namespace;
    await stored('dc-domain:' + home.identity, domain);
    await save(info); // Durable first, so a publication failure keeps the new hosting.
    const metadata = await stored<IdentityMetadata>('metadata:' + current.id);
    await stored('metadata:' + current.id, {...metadata, namespace: info.namespace});
    if(await publish(secret, info)) await save(info, false);
    return {identity: await view(secret, info, kind, slot), retired};
  }, false));
}

export async function numberIdentity(slot: number, account: string, id?: string) {
  const kind = await identityDiemKind(id);
  const operation: IdentityOperation<void> = async(secret, info, save) => {
    if(info.account && info.account !== account) throw new Error('The DC returned a different identity account.');
    if(info.account && !secret.publicationPending) return;
    if(!info.account) {
      await retryHostedPublication(secret, info);
      info = await diem('account', secret, {account}, slot, kind);
      await save(info);
    }
    let published = false;
    try { published = !!await publish(secret, info); } catch(error) {
      // A chat is already bound: return its final step with publication still pending.
      if(!id) throw error;
    }
    if(published) await save(info, false);
  };
  if(id) await withResourceIdentity(slot, id, operation, false);
  else await withIdentity(slot, operation);
}

/** Shared exact-byte publication check, outside the key custody transaction. */
export async function publicationPending(domains: string[], profile: number[]) {
  let pending = false;
  for(const domain of domains) {
    const hosted = await fetchProfile(domain);
    pending ||= !hosted || hosted.length !== profile.length || hosted.some((byte, index) => byte !== profile[index]);
  }
  return pending;
}

/** Install opaque device custody before authorizing the new slot. */
export async function installLinkedIdentity(slot: number, opened: DeviceLinkOpened, alive: () => boolean) {
  return exclusively(async() => {
    const verified = await (await diemClient()).verifyProfile(opened.profile, Math.floor(Date.now() / 1000), {verify: verifySignature});
    const secret: IdentitySecret = {domain: opened.domain, profile: encode(opened.profile), device: opened.device,
      seed: opened.seed, renewal: renewalPolicy(), publicationPending: false};
    if(opened.seed && opened.metadata) {
      try {
        const metadata = JSON.parse(new TextDecoder().decode(opened.metadata));
        secret.renewal = renewalPolicy(metadata.renewal);
        secret.hosting = metadata.hosting && portableHosting(metadata.hosting, verified.domains);
      } catch{ /* Ignore metadata from other clients. */ }
    }
    const info = await diem('inspect', secret, {}, slot);
    if(!info.namespace || !info.account || !['user', 'dc'].includes(verified.kind)) throw {type: 'DEVICE_LINK_INVALID'};
    if(await stored(custodyKey(slot))) throw {type: 'BLAH_LINK_IDENTITY_EXISTS'};
    const binding = await stored<string>('slot:' + slot);
    if(binding && binding !== info.namespace) throw {type: 'DEVICE_LINK_INVALID'};
    const custody = await sealCustody(secret, info.id);
    if(!alive()) throw {type: 'BLAH_LINK_CANCELLED'};
    await storeEntries([[custodyKey(slot), custody], ['domain:' + info.id, secret.domain],
      ['metadata:' + info.id, {kind: 'user', namespace: info.namespace, home: identityHome(slot)}],
      ['slot:' + slot, info.namespace], ['enrollment:' + slot, {id: info.id, kind: 'qr'}], ...(secret.hosting ? [['hosting:' + info.id, secret.hosting] as [string, unknown]] : [])]);
    scheduleRenewal(slot);
  });
}

/** QR admission saves and publishes the certified revision before sending its grant. */
export function certifyLinkedDevice(slot: number, id: string, device: Uint8Array) {
  return withIdentity(slot, async(secret, info, save) => {
    if(info.id !== id || !secret.seed) throw {type: 'BLAH_LINK_APPROVAL_REQUIRED'};
    await retryHostedPublication(secret, info);
    info = await latestPublishedProfile(slot, secret, info);
    if(!info.devices.some((entry) => entry.key.length === device.length && entry.key.every((byte, index) => byte === device[index]))) {
      info = await diem('addDevice', secret, {device}, slot);
      await save(info);
    }
    const published = !!await publish(secret, info);
    if(published) await save(info, false);
    return {identity: await view(secret, info, 'user', slot), manualPublication: !published};
  }, false);
}

/** `codes`: the algorithms a joining device must verify to use this identity (`keyCodes`). */
export async function linkedAccountIdentity(slot: number, id?: string) {
  return withIdentity(slot, async(secret, info) => {
    if(!secret.seed || (id && info.id !== id)) throw {type: 'BLAH_LINK_APPROVAL_REQUIRED'};
    const {identityKey} = await (await diemClient()).verifyProfile(new Uint8Array(info.profile), Math.floor(Date.now() / 1000), {verify: verifySignature});
    return {id: info.id, domain: secret.domain, codes: keyCodes(identityKey, info.devices)};
  }, false);
}

export async function respondToLinkedDevice(_slot: number, input: DeviceLinkApproval) {
  return (await diemClient()).deviceLink.respond(input);
}

/** Publish removal first. Telegram reset RPCs validate the fetched signed device set. */
export async function removeSessionDevices(slot: number, devices: Uint8Array[], retired?: () => Promise<Uint8Array[]>) {
  return withIdentity(slot, async(secret, info, save) => {
    if(!secret.seed) throw new Error('Enter the recovery words on this device first.');
    await retryHostedPublication(secret, info);
    info = await latestPublishedProfile(slot, secret, info);
    if(retired) devices = await retired();
    const removed: string[] = [];
    for(const device of devices) {
      const id = Array.from(device, (byte) => byte.toString(16).padStart(2, '0')).join('');
      if(!info.devices.some((entry) => entry.id === id && !entry.current)) continue;
      removed.push(id);
      info = await diem('removeDevice', secret, {device}, slot);
      secret.profile = encode(new Uint8Array(info.profile));
    }
    if(!removed.length) return;
    if(retired) {
      const latest = new Set((await retired()).map((device) => Array.from(device, (byte) => byte.toString(16).padStart(2, '0')).join('')));
      if(removed.some((id) => !latest.has(id))) return;
    }
    await save(info);
    if(await publish(secret, info)) await save(info, false);
    else if(await publicationPending(info.domains, info.profile)) throw new Error('BLAH_PROFILE_NOT_PUBLISHED');
  }, false);
}

/** Holders reconcile other devices' signed revisions before editing their device set. */
export async function latestPublishedProfile(slot: number, secret: IdentitySecret, info: IdentityInfo, kind: DiemKind = 'user') {
  const bytes = await fetchProfile(secret.domain);
  if(!bytes) return info;
  const client = await diemClient();
  let published: ProfileInfo;
  try {
    published = await client.verifyProfile(bytes, Math.floor(Date.now() / 1000), {verify: verifySignature});
  } catch(error) {
    // A profile that predates Diem v5 is never newer than custody's own.
    if(unreadableProfile(error)) return info;
    throw error;
  }
  const local = await client.verifyProfile(new Uint8Array(info.profile), Math.floor(Date.now() / 1000), {verify: verifySignature});
  if(published.id !== info.id) throw new Error('The published identity changed.');
  if(BigInt(published.generation) > BigInt(local.generation) ||
    (published.generation === local.generation && BigInt(published.revision) > BigInt(local.revision))) {
    secret.profile = encode(bytes);
    return diem('inspect', secret, {}, slot, kind);
  }
  return info;
}

export async function pruneSessionDevices(slot: number, snapshot: () => Promise<import('@lib/blah/sessions').SessionDevices>) {
  // Absence from sessions says nothing about a device still completing sign-in.
  await removeSessionDevices(slot, [], async() => (await snapshot()).retired.map((device) => new Uint8Array(device)));
}

function chatAttemptKey(slot: number, attempt: string) {
  if(!attempt) throw new Error('Select a chat setup attempt.');
  return `attempt:${homeAuthority(getBlahConfig(slot)!.home!)}:${attempt}`;
}

export function completeEnrollment(slot: number) {
  return exclusively(() => storeEntries([['enrollment:' + slot, null]]));
}

export async function hasLinkedEnrollment(slot: number) {
  return (await stored<{kind: string}>('enrollment:' + slot))?.kind === 'qr';
}
