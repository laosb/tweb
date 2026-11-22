import type {JSONValue} from '@layer';
import type {LangPackKey} from '@lib/langPack';
import App from '@config/app';
import blah from '@config/blah';
import {fetchProfile} from '@lib/blah/profile';
import {diemClient, verifySignature} from '@lib/blah/runtime';

/**
 * The application this build connects as. `BLAH_APP` names its Diem profile domain; each
 * worker verifies that profile once and derives the public wire pair from its identity,
 * so the same build works on every DC. Without a domain, or when the profile cannot be
 * fetched or verified, the compiled `BLAH_API_ID`/`BLAH_API_HASH` stay in use.
 */
const application = blah?.application;
const compiled = {id: App.id, hash: App.hash};
const resolveTimeout = 5_000;
const context = new TextEncoder().encode('Blah/app-id:1');

/**
 * BlahDiem's `ApplicationWirePair`: with d = SHA-256("Blah/app-id:1" ‖ identity), api_id is
 * bit 30 over the low 30 bits of big-endian d[0..<4] and api_hash the hex of d[4..<20].
 */
export async function applicationWirePair(identity: string): Promise<{id: number, hash: string}> {
  if(!/^[0-9a-f]{64}$/.test(identity)) throw new Error('Invalid application identity.');
  const input = new Uint8Array(context.length + 32);
  input.set(context);
  for(let i = 0; i < 32; ++i) input[context.length + i] = parseInt(identity.slice(i * 2, i * 2 + 2), 16);
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  const prefix = ((d[0] << 24) | (d[1] << 16) | (d[2] << 8) | d[3]) & 0x3FFFFFFF;
  return {
    id: 0x40000000 | prefix,
    hash: Array.from(d.subarray(4, 20), (byte) => byte.toString(16).padStart(2, '0')).join('')
  };
}

/** Fetches and verifies the application's profile; undefined when it cannot be used. */
export async function fetchApplicationPair(domain: string) {
  const encoding = await fetchProfile(domain);
  if(!encoding) return;
  const profile = await (await diemClient()).verifyProfile(encoding, Math.floor(Date.now() / 1000), {verify: verifySignature});
  if(profile.kind !== 'application' || profile.lapsed || !profile.domains.includes(domain)) return;
  return applicationWirePair(profile.id);
}

let resolved = !application?.domain;
let pending: Promise<void>;
export function blahApplicationResolved() {
  return resolved;
}

/** Resolves the wire pair once per worker, before its first connection. Never rejects. */
export function resolveBlahApplication(): Promise<void> {
  return pending ??= (async() => {
    try {
      const pair = await Promise.race([
        fetchApplicationPair(application.domain),
        new Promise<undefined>((resolve) => setTimeout(resolve, resolveTimeout))
      ]);
      if(pair) {
        App.id = pair.id;
        App.hash = pair.hash;
      }
    } catch{
      // An unreachable or invalid profile, or a runtime without application profiles.
    } finally {
      resolved = true;
    }
  })();
}

/** Login methods built before resolution carry the compiled pair; send the resolved one. */
export function withApplicationPair<T>(params: T): T {
  const value = params as {api_id?: number, api_hash?: string};
  if(value?.api_id !== compiled.id || value.api_hash !== compiled.hash || App.id === compiled.id) return params;
  return {...params, api_id: App.id, api_hash: App.hash};
}

/** `blah_app` and `blah_app_version` for initConnection params, in Blah builds only. */
export function blahInitConnectionParams(): JSONValue | undefined {
  if(!application) return;
  const value: JSONValue.jsonObject['value'] = [];
  if(application.domain) value.push({_: 'jsonObjectValue', key: 'blah_app', value: {_: 'jsonString', value: application.domain}});
  if(application.version) {
    // Above 2^53 a double would round the build; the DC also accepts its decimal string.
    const version = Number(application.version);
    value.push({_: 'jsonObjectValue', key: 'blah_app_version', value: Number.isSafeInteger(version) ?
      {_: 'jsonNumber', value: version} : {_: 'jsonString', value: application.version}});
  }
  return {_: 'jsonObject', value};
}

/** The DC disabled this build of the application; the user needs a newer one. */
export function applicationErrorKey(error: {type?: string}): LangPackKey | undefined {
  if(error?.type === 'UPDATE_APP_TO_LOGIN') return 'BlahUpdateAppToLogin';
}
