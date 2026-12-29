import {describe, expect, it, vi} from 'vitest';

const state = vi.hoisted(() => ({operation: vi.fn()}));
vi.mock('@config/blah', () => ({getBlahConfig: () => ({home: {identity: 'ab'.repeat(32), generation: '1', domain: 'dc.example.org'}})}));
vi.mock('@lib/blah/runtime', () => ({verifySignature: vi.fn(), diemClient: async() => ({identityOperation: state.operation})}));
import {diem} from '@lib/blah/wasm';
import {fetchProfile, maximumEncodedProfileLength, maximumProfileBytes} from '@lib/blah/profile';
import {encode} from '@lib/blah/vault';

// An ML-DSA-65 device on an ML-DSA-87 identity costs about 6.7 KB of profile (key, certificate signature, framing).
const largeProfile = (bytes: number) => new Uint8Array(bytes).fill(7);
const secret = (profile: Uint8Array) => ({domain: 'alice.example.org', profile: encode(profile),
  device: {privateKey: {} as CryptoKey, publicKey: new Uint8Array(97)}});

describe('profile size caps', () => {
  it('are Diem\'s CBOR limit, for fetched bytes and for custody\'s base64', () => {
    expect(maximumProfileBytes).toBe(262_144);
    expect(maximumEncodedProfileLength).toBe(349_528);
    expect(encode(largeProfile(maximumProfileBytes)).length).toBe(maximumEncodedProfileLength);
  });

  it('pass a profile above the former 100,000-byte cap to the runtime, and refuse one above Diem\'s', async() => {
    state.operation.mockResolvedValue({id: 'alice'});
    await expect(diem('inspect', secret(largeProfile(150_000)))).resolves.toEqual({id: 'alice'});
    expect(state.operation.mock.calls[0][0].profile).toHaveLength(150_000);
    await expect(diem('inspect', secret(largeProfile(maximumProfileBytes)))).resolves.toEqual({id: 'alice'});
    await expect(diem('inspect', secret(largeProfile(maximumProfileBytes + 3)))).rejects.toThrow('Invalid identity custody.');
    expect(state.operation).toHaveBeenCalledTimes(2);
  });

  it('fetch a published profile up to Diem\'s limit', async() => {
    const fetch = vi.fn(async(_url: string, _init: RequestInit) => new Response(largeProfile(maximumProfileBytes), {headers: {'Content-Type': 'application/cbor'}}));
    vi.stubGlobal('fetch', fetch);
    try {
      expect((await fetchProfile('alice.example.org'))!.length).toBe(maximumProfileBytes);
      fetch.mockResolvedValueOnce(new Response(largeProfile(maximumProfileBytes + 1), {headers: {'Content-Type': 'application/cbor'}}));
      await expect(fetchProfile('alice.example.org')).rejects.toThrow('Profile is too large.');
    } finally { vi.unstubAllGlobals(); }
  });
});
