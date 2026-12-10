import type {DiemClient, CryptoBackend} from '@blahdiem/diem';

// Resolved from BLAH_DIEM_CDN_HOST by Vite for both pages and workers.
declare const __BLAH_DIEM_RUNTIME_URL__: string;
export const diemRuntimeURL = __BLAH_DIEM_RUNTIME_URL__;

let ready: Promise<DiemClient>;
export function diemClient(): Promise<DiemClient> {
  return ready ??= (async() => {
    const {createDiem}: typeof import('@blahdiem/diem') = await import(/* @vite-ignore */ diemRuntimeURL);
    return createDiem();
  })().catch((error) => { ready = undefined; throw error; });
}

/** Diem's: Ed25519, ML-DSA-65, and P-384 or P-256 with a low S, chosen by the key's length. */
export const verifySignature: CryptoBackend['verify'] = async(key, data, signature) => {
  return (await diemClient()).verify(key, data, signature);
};
