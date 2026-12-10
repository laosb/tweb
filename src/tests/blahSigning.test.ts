import {webcrypto} from 'node:crypto';
import {describe, expect, it} from 'vitest';
import {isDeviceKey, rawIdentityKey, signWith} from '@lib/blah/signing';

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

  it('reads the raw key of an Ed25519 or ML-DSA-65 identity encoding', () => {
    const encoding = (code: number, length: number) => Uint8Array.from({length: 17 + length}, (_, i) => i === 16 ? code : i);
    expect(rawIdentityKey(encoding(1, 32)).length).toBe(32);
    expect(rawIdentityKey(encoding(5, 1952)).length).toBe(1952);
    expect(() => rawIdentityKey(encoding(2, 65))).toThrow();
  });
});
