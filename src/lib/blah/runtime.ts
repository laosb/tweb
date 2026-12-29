import type {DiemClient, CryptoBackend} from '@blahdiem/diem';

// Resolved from BLAH_DIEM_CDN_HOST by Vite for both pages and workers.
declare const __BLAH_DIEM_RUNTIME_URL__: string;
export const diemRuntimeURL = __BLAH_DIEM_RUNTIME_URL__;

let ready: Promise<DiemClient> | undefined;
let loaded: DiemClient | undefined;
export function diemClient(): Promise<DiemClient> {
  return ready ??= (async() => {
    const {createDiem}: typeof import('@blahdiem/diem') = await import(/* @vite-ignore */ diemRuntimeURL);
    return loaded = await createDiem();
  })().catch((error) => { ready = undefined; throw error; });
}

/** The runtime's `legacyCutoff` (Unix seconds) once it has loaded in this realm, for synchronous text. */
export function loadedLegacyCutoff(): number | undefined {
  return loaded?.legacyCutoff;
}

/** Diem's: identity keys (ML-DSA, legacy Ed25519) and device keys (ML-DSA-65, P-384, legacy P-256 with a low S), chosen by the key's length. */
export const verifySignature: CryptoBackend['verify'] = async(key, data, signature) => {
  return (await diemClient()).verify(key, data, signature);
};
