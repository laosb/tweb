import type {DeviceInfo, DiemClient, SoftwareSigner} from '@blahdiem/diem';

/**
 * Signs as Diem's own web signer does (its crypto-support.js, which the runtime does not export): an
 * identity CryptoKey (Ed25519 or ML-DSA) or device CryptoKey (ML-DSA-65) as is, a software ML-DSA
 * identity by its own `sign`, and ECDSA (P-384 with SHA-384, stored P-256 with SHA-256) as fixed-width
 * r‖s with a low S, which Blah requires.
 */
export async function signWith(signer: CryptoKey | SoftwareSigner, message: Uint8Array): Promise<Uint8Array> {
  const data = new Uint8Array(message);
  if(!(signer instanceof CryptoKey)) return new Uint8Array(await signer.sign(data));
  const {name, namedCurve} = signer.algorithm as EcKeyAlgorithm;
  if(name !== 'ECDSA') return new Uint8Array(await crypto.subtle.sign(name, signer, data));
  const curve = curves[namedCurve];
  if(!curve) throw new Error('Unsupported device key.');
  return lowS(curve, new Uint8Array(await crypto.subtle.sign({name, hash: curve.hash}, signer, data)));
}

const fromHex = (text: string) => Uint8Array.from(text.match(/../g), (pair) => parseInt(pair, 16));
type Curve = {size: number, hash: string, n: Uint8Array, half: Uint8Array};
const curves: Record<string, Curve> = {
  'P-256': {size: 32, hash: 'SHA-256',
    n: fromHex('ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551'),
    half: fromHex('7fffffff800000007fffffffffffffffde737d56d38bcf4279dce5617e3192a8')},
  'P-384': {size: 48, hash: 'SHA-384',
    n: fromHex('ffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973'),
    half: fromHex('7fffffffffffffffffffffffffffffffffffffffffffffffe3b1a6c0fa1b96efac0d06d9245853bd76760cb5666294b9')}
};

function compare(signature: Uint8Array, offset: number, target: Uint8Array) {
  for(let i = 0; i < target.length; i++) {
    const diff = signature[offset + i] - target[i];
    if(diff) return diff;
  }
  return 0;
}

/** S above n/2 becomes n - S, the other valid signature. */
export function lowS({size, n, half}: Curve, signature: Uint8Array) {
  if(signature.length !== 2 * size) throw new Error('Invalid ECDSA signature');
  if(compare(signature, size, half) > 0) {
    let borrow = 0;
    for(let i = size - 1; i >= 0; i--) {
      const diff = n[i] - signature[size + i] - borrow;
      signature[size + i] = diff & 0xff;
      borrow = diff < 0 ? 1 : 0;
    }
  }
  return signature;
}

/**
 * Diem's wire code for ML-DSA-87, the algorithm of new identity keys (raw key 2,592 bytes, encoding 2,613,
 * signature 4,627); X-Wing holds 6.
 * TODO(ML-DSA-87): pin the BlahDiem web release that adds ML-DSA-87 (newer than 20261209-a8f4) and
 * vendor its declarations; until then the runtime derives no ML-DSA-87 identity.
 */
export const ML_DSA_87_CODE = 8;

export type KeyAlgorithm = {name: string, keyBytes: number, legacy: boolean};
/**
 * Identity-key algorithms by Diem code, byte 16 of a key encoding. The only place tweb names an identity
 * algorithm or its key length. Legacy keys stop acting at the runtime's `legacyCutoff`. ML-DSA-65 stays
 * so a stray ML-DSA-65 identity still displays.
 */
export const identityAlgorithms: Readonly<Record<number, KeyAlgorithm>> = {
  1: {name: 'Ed25519', keyBytes: 32, legacy: true},
  5: {name: 'ML-DSA-65', keyBytes: 1952, legacy: false},
  [ML_DSA_87_CODE]: {name: 'ML-DSA-87', keyBytes: 2592, legacy: false}
};
/** Device-key algorithms by Diem code; `keyBytes` is the raw key a `CryptoBackend` returns. */
export const deviceAlgorithms: Readonly<Record<number, KeyAlgorithm>> = {
  2: {name: 'P-256', keyBytes: 65, legacy: true},
  5: {name: 'ML-DSA-65', keyBytes: 1952, legacy: false},
  7: {name: 'P-384', keyBytes: 97, legacy: false}
};

/** The identity algorithm of a Diem identity-key encoding and its code; undefined when unknown. */
export function identityAlgorithm(encoding: ArrayLike<number>): KeyAlgorithm & {code: number} | undefined {
  const code = encoding?.[16];
  const algorithm = identityAlgorithms[code];
  return algorithm && encoding.length > algorithm.keyBytes ? {...algorithm, code} : undefined;
}

/** The device algorithm of a raw device key, by its length. */
export function deviceAlgorithm(raw: ArrayLike<number>): KeyAlgorithm & {code: number} | undefined {
  for(const [code, algorithm] of Object.entries(deviceAlgorithms)) {
    if(algorithm.keyBytes === raw?.length) return {...algorithm, code: Number(code)};
  }
}

/** The raw key of a Diem identity-key encoding, whose byte 16 names its algorithm. */
export function rawIdentityKey(encoding: Uint8Array) {
  const algorithm = identityAlgorithm(encoding);
  if(!algorithm) throw new TypeError('Invalid identity key');
  return encoding.slice(-algorithm.keyBytes);
}

/**
 * The algorithm codes a device must verify to use this identity: its identity key's and every
 * unexpired certified device's (`devices` keys are Diem encodings, byte 16 again the code).
 */
export function keyCodes(identityKey: ArrayLike<number>, devices: Pick<DeviceInfo, 'key' | 'expiresAt'>[], now = Date.now() / 1000) {
  const identity = identityAlgorithm(identityKey);
  if(!identity) throw new TypeError('Invalid identity key');
  const codes = new Set([identity.code]);
  for(const device of devices) {
    const code = device.key?.[16];
    if(Number(device.expiresAt) > now && deviceAlgorithms[code]) codes.add(code);
  }
  return [...codes].sort((a, b) => a - b);
}

/**
 * The seed's identity as `profile` (a published profile of it, if any) has it. The runtime derives a
 * new identity of its default algorithm unless given the identity key: an identity made before it is Ed25519.
 */
export async function deriveIdentity(client: DiemClient, seed: Uint8Array, profile?: Uint8Array | number[]) {
  const identityKey = profile?.length ?
    (await client.verifyProfile(new Uint8Array(profile), Math.floor(Date.now() / 1000), {verify: client.verify})).identityKey :
    undefined;
  return client.seeds.identity(seed, identityKey);
}

/** Whether `key` is a non-extractable signing key Diem takes for a device: ML-DSA-65, P-384 or stored P-256. */
export function isDeviceKey(key: CryptoKey) {
  const {name, namedCurve} = key.algorithm as EcKeyAlgorithm;
  return !key.extractable && key.usages.includes('sign') &&
    (name === 'ML-DSA-65' || (name === 'ECDSA' && (namedCurve === 'P-384' || namedCurve === 'P-256')));
}
