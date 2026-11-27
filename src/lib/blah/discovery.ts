import {fetchProfile, unreadableProfile} from '@lib/blah/profile';
import type {BlahConfig} from '@config/blah';
import type {DCDiscoveryResult} from '@blahdiem/diem';
import {diemClient, verifySignature} from '@lib/blah/runtime';
import {decode, encode, exclusively, stored} from '@lib/blah/vault';
import {bindHomeStorage, migrateHomeStorage} from '@lib/blah/homeStorage';

export type SavedDC = {domain: string, profile: string, version: DCDiscoveryResult};
const storageKey = (slot: number) => 'dc-profile:' + slot;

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
  return {modulus: hex(jwk.n), exponent: hex(jwk.e)};
}

export async function profileConfig(domain: string, profile: Uint8Array) {
  let version: DCDiscoveryResult;
  try {
    version = await (await diemClient()).verifyDCProfile(domain, profile, Math.floor(Date.now() / 1000), {verify: verifySignature});
  } catch(error) {
    if(!unreadableProfile(error)) throw error;
    throw new Error('This DC\'s profile is in an older format that this app no longer reads. Its operator needs to sign it again.');
  }
  const endpoint = version.endpoints.find((endpoint) => endpoint.transport === 'webSocket' && endpoint.tls);
  if(!endpoint) throw new Error('This DC needs a TLS WebSocket endpoint in its public profile.');
  const host = endpoint.host.includes(':') ? `[${endpoint.host}]` : endpoint.host;
  const url = new URL(`wss://${host}:${endpoint.port}${endpoint.path}`);
  // URL parsers normalize dot segments; dialing a different signed path is not discovery.
  if(url.pathname + url.search !== endpoint.path || url.username || url.password || url.hash) {
    throw new Error('The DC WebSocket path cannot be represented exactly by this browser.');
  }
  const config: BlahConfig = {discovery: true, defaultDcId: 1, expiresAt: version.expiresAt, profileDigest: version.digest,
    home: {domain, identity: version.id, generation: version.namespaceGeneration},
    dcs: [{id: 1, url: url.href, rsaKey: await transportKey(version.transportPublicKey)}]};
  return {config, version};
}

/** `upgraded`: the saved profile predates Diem v5, so the DC's re-signed one restarts its version once. */
export function checkDCUpdate(previous: SavedDC, domain: string, next: DCDiscoveryResult, upgraded = false) {
  if(!previous) return;
  const before = previous.version;
  if(previous.domain !== domain || before.id !== next.id || before.namespaceGeneration !== next.namespaceGeneration) {
    throw new Error('This account slot is bound to another DC identity or database. Use another account slot.');
  }
  if(!upgraded && (BigInt(next.generation) < BigInt(before.generation) ||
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

async function acceptDC(domain: string, profile: Uint8Array, slot: number): Promise<BlahConfig> {
  const {config, version} = await profileConfig(domain, profile);
  // Cache admission is independent of network success and runs before accepting transport pins.
  await bindHomeStorage(config.home, slot);
  await exclusively(async() => {
    const previous = await stored<SavedDC>(storageKey(slot));
    try {
      checkDCUpdate(previous, domain, version);
    } catch(error) {
      if(!await unreadableSavedDC(previous)) throw error;
      checkDCUpdate(previous, domain, version, true);
    }
    await stored<SavedDC>(storageKey(slot), {domain, profile: encode(profile), version});
  });
  return config;
}

async function unreadableSavedDC(saved: SavedDC) {
  try {
    await (await diemClient()).verifyDCProfile(saved.domain, decode(saved.profile), Math.floor(Date.now() / 1000), {verify: verifySignature});
    return false;
  } catch(error) {
    return unreadableProfile(error);
  }
}

export async function restoreDC(slot = 1): Promise<BlahConfig> {
  const saved = await savedDC(slot);
  if(!saved) throw new Error('Choose a DC domain before connecting.');
  const {config, version} = await profileConfig(dcDomain(saved.domain), decode(saved.profile));
  checkDCUpdate(saved, saved.domain, version);
  await bindHomeStorage(config.home, slot);
  return config;
}
