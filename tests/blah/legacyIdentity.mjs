// Served to the browser fixture. Copied from BlahDiem's Web/tests/succession.js `legacyIdentity`:
// an identity made before the post-quantum default, never produced by tweb itself.
import {cbor} from '/cbor.mjs';

const bytes = (value) => new Uint8Array(value);
const base64url = (text) => bytes(Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));

/** The seed's legacy Ed25519 identity, derived independently, restored through `seeds.identity`. */
export async function legacyIdentity(diem, seed) {
  const key = await crypto.subtle.importKey('raw', bytes(seed), 'HKDF', false, ['deriveBits']);
  const secret = bytes(await crypto.subtle.deriveBits({name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(),
    info: bytes(cbor({0: 'Diem/identity-seed', 1: 1, 2: 1, 3: 1}))}, key, 256));
  const pkcs8 = bytes([0x30, 0x2e, 2, 1, 0, 0x30, 5, 6, 3, 0x2b, 0x65, 0x70, 4, 0x22, 4, 0x20, ...secret]);
  const jwk = await crypto.subtle.exportKey('jwk', await crypto.subtle.importKey('pkcs8', pkcs8, 'Ed25519', true, ['sign']));
  return diem.seeds.identity(seed, bytes(cbor({0: 'Diem/key', 1: 3, 2: 1, 3: 1, 4: base64url(jwk.x)})));
}
