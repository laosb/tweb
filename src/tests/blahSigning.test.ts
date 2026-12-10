import {webcrypto} from 'node:crypto';
import {describe, expect, it} from 'vitest';
import {deviceAlgorithm, identityAlgorithm, identityAlgorithms, isDeviceKey, keyCodes, ML_DSA_87_CODE, rawIdentityKey, signWith} from '@lib/blah/signing';

const subtle = webcrypto.subtle as SubtleCrypto;
const orders: Record<string, bigint> = {
  'P-256': BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551'),
  'P-384': BigInt('0xffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973')
};
const toBigInt = (bytes: Uint8Array) => BigInt('0x' + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''));

describe('Blah signing', () => {
  for(const [namedCurve, hash, size] of [['P-256', 'SHA-256', 32], ['P-384', 'SHA-384', 48]] as const) {
    it(`signs with ${namedCurve} as r‖s with a low S that still verifies`, async() => {
      const pair = await subtle.generateKey({name: 'ECDSA', namedCurve}, false, ['sign', 'verify']) as CryptoKeyPair;
      expect(isDeviceKey(pair.privateKey)).toBe(true);
      // * a high S comes about half the time: enough runs to meet one
      for(let i = 0; i < 24; i++) {
        const data = new TextEncoder().encode('statement ' + i);
        const signature = await signWith(pair.privateKey, data);
        expect(signature.length).toBe(2 * size);
        expect(toBigInt(signature.subarray(size)) <= orders[namedCurve] / BigInt(2)).toBe(true);
        expect(await subtle.verify({name: 'ECDSA', hash}, pair.publicKey, signature as BufferSource, data)).toBe(true);
      }
    });
  }

  it('signs with Ed25519 keys and software signers as they are', async() => {
    const pair = await subtle.generateKey('Ed25519', false, ['sign', 'verify']) as CryptoKeyPair;
    const data = new Uint8Array([1, 2, 3]);
    expect(await subtle.verify('Ed25519', pair.publicKey, await signWith(pair.privateKey, data) as BufferSource, data)).toBe(true);
    const software = {algorithm: {name: 'ML-DSA-65' as const}, sign: async(message: Uint8Array) => message.map((byte) => byte ^ 1), destroy() {}};
    expect(Array.from(await signWith(software, data))).toEqual([0, 3, 2]);
  });

  it('refuses extractable or non-signing device keys', async() => {
    const extractable = await subtle.generateKey({name: 'ECDSA', namedCurve: 'P-384'}, true, ['sign']) as CryptoKeyPair;
    expect(isDeviceKey(extractable.privateKey)).toBe(false);
    const ed = await subtle.generateKey('Ed25519', false, ['sign']) as CryptoKeyPair;
    expect(isDeviceKey(ed.privateKey)).toBe(false);
  });

  const encoding = (code: number, length: number) => Uint8Array.from({length: 17 + length}, (_, i) => i === 16 ? code : i);

  it('reads the raw key of an Ed25519, ML-DSA-87 or ML-DSA-65 identity encoding from the algorithm table', () => {
    expect(rawIdentityKey(encoding(1, 32)).length).toBe(32);
    expect(rawIdentityKey(encoding(ML_DSA_87_CODE, 2592)).length).toBe(2592);
    expect(Array.from(rawIdentityKey(encoding(ML_DSA_87_CODE, 2592)).subarray(0, 2))).toEqual([17, 18]);
    expect(rawIdentityKey(encoding(5, 1952)).length).toBe(1952);
    expect(() => rawIdentityKey(encoding(2, 65))).toThrow();
    expect(() => rawIdentityKey(encoding(7, 97))).toThrow();
    expect(() => rawIdentityKey(encoding(ML_DSA_87_CODE, 1952))).toThrow();
    // Diem's own ML-DSA-87 encoding: the map header to byte 16, then key 4 and a 2-byte-length byte string.
    const real = Uint8Array.from([0xa5, 0x00, 0x68, ...new TextEncoder().encode('Diem/key'), 0x01, 0x03, 0x02, 0x01, 0x03, ML_DSA_87_CODE,
      0x04, 0x59, 0x0a, 0x20, ...Array.from({length: 2592}, (_, i) => i & 0xff)]);
    expect(real.length).toBe(2613);
    expect(Array.from(rawIdentityKey(real).subarray(0, 3))).toEqual([0, 1, 2]);
    expect(rawIdentityKey(real).length).toBe(2592);
    expect(() => rawIdentityKey(new Uint8Array(0))).toThrow();
  });

  it('names identity and device algorithms only from its tables, with Ed25519 and P-256 legacy', () => {
    expect(identityAlgorithm(encoding(ML_DSA_87_CODE, 2592))).toEqual({...identityAlgorithms[ML_DSA_87_CODE], code: ML_DSA_87_CODE});
    expect(identityAlgorithm(encoding(ML_DSA_87_CODE, 2592))).toMatchObject({name: 'ML-DSA-87', keyBytes: 2592, legacy: false});
    expect(identityAlgorithm(encoding(1, 32))).toMatchObject({name: 'Ed25519', legacy: true});
    expect(identityAlgorithm(encoding(5, 1952))).toMatchObject({name: 'ML-DSA-65', legacy: false});
    expect(identityAlgorithm(encoding(9, 32))).toBeUndefined();
    expect(deviceAlgorithm(new Uint8Array(1952))).toMatchObject({name: 'ML-DSA-65', code: 5, legacy: false});
    expect(deviceAlgorithm(new Uint8Array(97))).toMatchObject({name: 'P-384', code: 7, legacy: false});
    expect(deviceAlgorithm(new Uint8Array(65))).toMatchObject({name: 'P-256', code: 2, legacy: true});
    expect(deviceAlgorithm(new Uint8Array(32))).toBeUndefined();
  });

  it('lists the codes of the identity key and every unexpired device', () => {
    const now = 1_000;
    const device = (code: number, length: number, expiresAt = now + 1) => ({key: Array.from(encoding(code, length)), expiresAt});
    expect(keyCodes(encoding(ML_DSA_87_CODE, 2592), [device(5, 1952), device(7, 97), device(5, 1952), device(2, 65, now)], now))
      .toEqual([5, 7, ML_DSA_87_CODE].sort((a, b) => a - b));
    expect(keyCodes(encoding(1, 32), [device(2, 65)], now)).toEqual([1, 2]);
    expect(keyCodes(encoding(5, 1952), [], now)).toEqual([5]);
    // A device of an unknown algorithm adds nothing; an unknown identity key is refused.
    expect(keyCodes(encoding(1, 32), [device(9, 10)], now)).toEqual([1]);
    expect(() => keyCodes(encoding(2, 65), [], now)).toThrow('Invalid identity key');
  });
});
