import {fetchProfile, unreadableProfile} from '@lib/blah/profile';
import {getBlahConfig, type BlahConfig} from '@config/blah';
import type {DCDiscoveryResult, DCEndpointInfo} from '@blahdiem/diem';
import {diemClient, verifySignature} from '@lib/blah/runtime';
import {decode, encode, exclusively, stored} from '@lib/blah/vault';
import {bindHomeStorage, migrateHomeStorage} from '@lib/blah/homeStorage';
import {DAY} from '@lib/blah/renewal';

/** `authority`: the DC's first identity ID; absent in records saved before DC succession, where it is `savedAuthority`'s default. */
export type SavedDC = {domain: string, profile: string, version: DCDiscoveryResult, authority?: string};
const storageKey = (slot: number) => 'dc-profile:' + slot;
const boundElsewhere = 'This account slot is bound to another DC identity or database. Use another account slot.';
/** An `Error` message: the DC still signs with a legacy key after the runtime's cutoff (`BlahDCRetired`). */
export const dcRetired = 'BLAH_DC_RETIRED';

/** The namespace authority a saved DC binds: a re-keyed DC's predecessor, else its own ID. */
export function savedAuthority(saved: SavedDC) {
  return saved.authority ?? saved.version.predecessor ?? saved.version.id;
}

export function dcDomain(input: string) {
  const value = input.trim().toLowerCase();
  const domain = value.startsWith('https://') ? value.slice(8).replace(/\/$/, '') : value;
  if(domain.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain)) {
    throw new Error('Enter a DC domain, such as dc.example.org, without a port or path.');
  }
  return domain;
}

export async function savedDC(slot = 1) {
  await migrateHomeStorage();
  return stored<SavedDC>(storageKey(slot));
}

export async function fetchDCProfile(domain: string): Promise<Uint8Array> {
  const profile = await fetchProfile(dcDomain(domain));
  if(!profile) throw new Error('DC profile request failed: HTTP 404');
  return profile;
}

/** WebCrypto accepts SPKI. Wrap PKCS#1's RSA sequence without interpreting its key. */
export async function transportKey(pem: string): Promise<BlahConfig['dcs'][number]['rsaKey']> {
  const match = /^-----BEGIN (RSA PUBLIC KEY|PUBLIC KEY)-----\s+([A-Za-z0-9+/=\s]+)-----END \1-----\s*$/.exec(pem);
  if(!match) throw new Error('The DC profile has an invalid RSA public key.');
  let der = decode(match[2].replace(/\s/g, ''));
  if(match[1] === 'RSA PUBLIC KEY') {
    const record = (tag: number, data: number[]) => [tag, ...(data.length < 128 ? [data.length] :
      [0x82, data.length >> 8, data.length & 255]), ...data];
    der = new Uint8Array(record(0x30, [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
      ...record(0x03, [0, ...der])]));
  }
  const key = await crypto.subtle.importKey('spki', der, {name: 'RSA-OAEP', hash: 'SHA-256'}, true, ['encrypt']);
  if((key.algorithm as RsaKeyAlgorithm).modulusLength !== 2048) throw new Error('The DC needs a 2048-bit RSA transport key.');
  const jwk = await crypto.subtle.exportKey('jwk', key);
  const hex = (value: string) => Array.from(decode(value), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return {modulus: hex(jwk.n!), exponent: hex(jwk.e!)};
}

function endpointURL(endpoints: DCEndpointInfo[]) {
  const endpoint = endpoints.find((endpoint) => endpoint.transport === 'webSocket' && endpoint.tls);
  if(!endpoint) throw new Error('This DC needs a TLS WebSocket endpoint in its public profile.');
  const host = endpoint.host.includes(':') ? `[${endpoint.host}]` : endpoint.host;
  const url = new URL(`wss://${host}:${endpoint.port}${endpoint.path}`);
  // URL parsers normalize dot segments; dialing a different signed path is not discovery.
  if(url.pathname + url.search !== endpoint.path || url.username || url.password || url.hash) {
    throw new Error('The DC WebSocket path cannot be represented exactly by this browser.');
  }
  return url.href;
}

/** Optional: files go to the main address without one, so an endpoint this browser cannot dial is no failure. */
function mediaEndpointURL(endpoints: DCEndpointInfo[] | undefined, main: string) {
  if(!endpoints?.length) return;
  try {
    const url = endpointURL(endpoints);
    return url === main ? undefined : url;
  } catch{}
}

/**
 * `pinned`: the saved pin. The runtime then accepts the pinned DC or its verified successor (key 6) and
 * returns the ID to pin next. `authority` is the slot's saved one; a fresh slot takes the predecessor's.
 */
export async function profileConfig(domain: string, profile: Uint8Array, pinned?: string, authority?: string) {
  let version: DCDiscoveryResult;
  try {
    version = await (await diemClient()).verifyDCProfile(domain, profile, Math.floor(Date.now() / 1000), {verify: verifySignature}, pinned ?? null);
  } catch(error) {
    const code = (error as Error)?.message;
    if(code === 'legacyAlgorithm') throw new Error(dcRetired);
    if(code === 'wrongHome') throw new Error(boundElsewhere);
    if(!unreadableProfile(error)) throw error;
    throw new Error('This DC\'s profile is in an older format that this app no longer reads. Its operator needs to sign it again.');
  }
  const url = endpointURL(version.endpoints);
  const mediaUrl = mediaEndpointURL(version.mediaEndpoints, url);
  const config: BlahConfig = {discovery: true, defaultDcId: 1, expiresAt: version.expiresAt, profileDigest: version.digest,
    home: {domain, identity: version.pin, generation: version.namespaceGeneration,
      authority: authority ?? version.predecessor ?? version.pin, ...(version.predecessor ? {predecessor: version.predecessor} : {})},
    dcs: [{id: 1, url, ...(mediaUrl ? {mediaUrl} : {}), rsaKey: await transportKey(version.transportPublicKey)}]};
  return {config, version};
}

/**
 * `upgraded`: the saved profile predates Diem v5, so the DC's re-signed one restarts its version once.
 * A followed succession (a new ID whose verified predecessor is the saved one) restarts it too; the
 * domain and database generation never change.
 */
export function checkDCUpdate(previous: SavedDC, domain: string, next: DCDiscoveryResult, upgraded = false) {
  if(!previous) return;
  const before = previous.version;
  const followed = before.id !== next.id;
  if(previous.domain !== domain || before.namespaceGeneration !== next.namespaceGeneration ||
    (followed && next.predecessor !== before.id)) {
    throw new Error(boundElsewhere);
  }
  if(!upgraded && !followed && (BigInt(next.generation) < BigInt(before.generation) ||
    (next.generation === before.generation && (BigInt(next.revision) < BigInt(before.revision) ||
      (next.revision === before.revision && next.digest !== before.digest))))) {
    throw new Error('The DC returned an older or conflicting profile.');
  }
}

export async function connectDC(input: string, slot = 1): Promise<BlahConfig> {
  const domain = dcDomain(input);
  return acceptDC(domain, await fetchDCProfile(domain), slot);
}

/**
 * Refreshes a saved home's profile on load. A DC that cannot be reached (down or
 * restarting) keeps the saved verified profile, as workers do, so the transport
 * reconnects once it is back; a profile the DC returns must still pass every check.
 */
export async function refreshDC(slot = 1): Promise<BlahConfig | undefined> {
  const saved = await savedDC(slot);
  if(!saved) return;
  let profile: Uint8Array;
  try {
    profile = await fetchDCProfile(saved.domain);
  } catch{
    return restoreDC(slot);
  }
  return acceptDC(saved.domain, profile, slot);
}

/**
 * Refetches the saved DC's profile after a proof failed on its ID, and accepts it as `refreshDC` does.
 * Returns the new configuration only when its pin differs from `pinned`, the caller's: another tab may have
 * saved the re-keyed profile already, which this context has not installed yet. The caller installs it.
 */
export async function followDC(slot: number, pinned: string | undefined): Promise<BlahConfig | undefined> {
  const saved = await savedDC(slot);
  if(!saved) return;
  const config = await acceptDC(saved.domain, await fetchDCProfile(saved.domain), slot);
  return config.home!.identity !== pinned ? config : undefined;
}

/**
 * Whether every slot's configuration here is the saved one and good for another day. A tab names its worker by the
 * profiles it holds, and only a start fetches them: one that differs from the site's other tabs has to start again.
 */
export async function holdsSavedDCs() {
  const until = BigInt(Math.floor(Date.now() / 1000) + DAY);
  const current = await Promise.all([1, 2, 3, 4].map(async(slot) => {
    const config = getBlahConfig(slot);
    return (await savedDC(slot))?.version.digest === config?.profileDigest && (!config || BigInt(config.expiresAt!) > until);
  }));
  return current.every(Boolean);
}

async function acceptDC(domain: string, profile: Uint8Array, slot: number): Promise<BlahConfig> {
  const saved = await savedDC(slot);
  const {config, version} = await profileConfig(domain, profile, saved?.version.id, saved && savedAuthority(saved));
  // Cache admission is independent of network success and runs before accepting transport pins.
  await bindHomeStorage(config.home, slot);
  await exclusively(async() => {
    const previous = await stored<SavedDC>(storageKey(slot));
    if(previous && savedAuthority(previous) !== config.home!.authority) throw new Error(boundElsewhere);
    try {
      checkDCUpdate(previous, domain, version);
    } catch(error) {
      if(!await unreadableSavedDC(previous)) throw error;
      checkDCUpdate(previous, domain, version, true);
    }
    await stored<SavedDC>(storageKey(slot), {domain, profile: encode(profile), version, authority: config.home!.authority});
  });
  return config;
}

async function unreadableSavedDC(saved: SavedDC) {
  if(!saved) return false;
  try {
    await (await diemClient()).verifyDCProfile(saved.domain, decode(saved.profile), Math.floor(Date.now() / 1000), {verify: verifySignature}, saved.version.id);
    return false;
  } catch(error) {
    return unreadableProfile(error);
  }
}

export async function restoreDC(slot = 1): Promise<BlahConfig> {
  const saved = await savedDC(slot);
  if(!saved) throw new Error('Choose a DC domain before connecting.');
  const {config, version} = await profileConfig(dcDomain(saved.domain), decode(saved.profile), saved.version.id, savedAuthority(saved));
  checkDCUpdate(saved, saved.domain, version);
  await bindHomeStorage(config.home, slot);
  return config;
}
