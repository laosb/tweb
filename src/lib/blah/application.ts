import type {JSONValue} from '@layer';
import type {LangPackKey} from '@lib/langPack';
import App from '@config/app';
import blah from '@config/blah';
import {fetchProfile} from '@lib/blah/profile';
import {diemClient, verifySignature} from '@lib/blah/runtime';

/**
 * The application this build connects as. `BLAH_APP` names its Diem profile domain; each
 * worker verifies that profile once and takes the public wire pair BlahDiem derives from
 * its identity, so the same build works on every DC. Without a domain, or when the profile cannot be
 * fetched or verified, the compiled `BLAH_API_ID`/`BLAH_API_HASH` stay in use.
 */
const application = blah?.application;
const compiled = {id: App.id, hash: App.hash};
const resolveTimeout = 5_000;

/** Fetches and verifies the application's profile; undefined when it cannot be used. */
export async function fetchApplicationPair(domain: string) {
  const encoding = await fetchProfile(domain);
  if(!encoding) return;
  const diem = await diemClient();
  const profile = await diem.verifyProfile(encoding, Math.floor(Date.now() / 1000), {verify: verifySignature});
  if(profile.kind !== 'application' || profile.lapsed || !profile.domains.includes(domain)) return;
  // The derivation is BlahDiem's. A runtime without it throws, which keeps the compiled pair.
  const {apiID, apiHash} = diem.applicationWirePair(profile);
  return {id: apiID, hash: apiHash};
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
        fetchApplicationPair(application!.domain!),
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
