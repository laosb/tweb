import {generateKeyPairSync, webcrypto} from 'node:crypto';
import type {DCDiscoveryResult} from '@blahdiem/diem';

const state = vi.hoisted(() => ({storage: new Map(), verify: vi.fn(), bind: vi.fn()}));
vi.mock('@lib/blah/runtime', () => ({diemClient: async() => ({verifyDCProfile: state.verify}), verifySignature: vi.fn()}));
vi.mock('@lib/blah/homeStorage', () => ({bindHomeStorage: state.bind, migrateHomeStorage: async() => {}}));
vi.mock('@lib/blah/vault', () => ({
  stored: async(key: string, value?: unknown) => value === undefined ? state.storage.get(key) : state.storage.set(key, value),
  exclusively: async(action: () => Promise<unknown>) => action(),
  encode: (bytes: Uint8Array) => Buffer.from(bytes).toString('base64'),
  decode: (value: string) => new Uint8Array(Buffer.from(value, 'base64'))
}));

import {maximumProfileBytes} from '@lib/blah/profile';
import {checkDCUpdate, connectDC, dcDomain, dcRetired, fetchDCProfile, followDC, profileConfig, refreshDC, restoreDC, savedAuthority, transportKey} from '@lib/blah/discovery';

const {publicKey} = generateKeyPairSync('rsa', {modulusLength: 2048});
const version: DCDiscoveryResult = {
  id: 'ab'.repeat(32), pin: 'ab'.repeat(32), predecessor: null, generation: '9007199254740993', revision: '9007199254740994', digest: 'cd'.repeat(32),
  namespaceGeneration: '9007199254740995', expiresAt: '9999999999',
  transportPublicKey: publicKey.export({format: 'pem', type: 'pkcs1'}).toString(),
  endpoints: [{host: 'dc.example.org', port: 8443, tls: true, transport: 'webSocket', path: '/mtproto/ws?route=one%2Ftwo'}],
  mediaEndpoints: []
};
const saved = {domain: 'dc.example.org', profile: 'AQID', version, authority: version.id};
const response = (body = new Uint8Array([1, 2, 3])) => new Response(body, {headers: {'Content-Type': 'application/cbor'}});

beforeEach(() => {
  state.storage.clear();
  state.bind.mockReset();
  state.verify.mockReset().mockResolvedValue(structuredClone(version));
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn(async() => response()));
});
afterEach(() => vi.unstubAllGlobals());

it('accepts a bare domain or HTTPS origin, and refuses URL injection', () => {
  expect(dcDomain(' HTTPS://DC.Example.ORG/ ')).toBe(saved.domain);
  for(const value of ['http://dc.example.org', 'user@dc.example.org', 'dc.example.org:443',
    'dc.example.org/path', 'dc.example.org?x=1', 'dc.example.org#x', 'dc..example.org', '-dc.example.org']) {
    expect(() => dcDomain(value)).toThrow();
  }
});

it('fetches credential-free CBOR with no redirects and a deadline', async() => {
  await expect(fetchDCProfile(saved.domain)).resolves.toEqual(new Uint8Array([1, 2, 3]));
  expect(fetch).toHaveBeenCalledWith('https://dc.example.org/.well-known/blah/profile.cbor', expect.objectContaining({
    credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal: expect.any(AbortSignal)
  }));
});

it('bounds streamed bodies as well as content-length at Diem\'s CBOR limit and rejects HTTP/type errors', async() => {
  for(const result of [new Response('', {status: 503}), new Response('html'), response(new Uint8Array(maximumProfileBytes + 1)),
    new Response(new Uint8Array(0), {headers: {'Content-Type': 'application/cbor', 'Content-Length': String(maximumProfileBytes + 1)}})]) {
    vi.mocked(fetch).mockResolvedValueOnce(result);
    await expect(fetchDCProfile(saved.domain)).rejects.toThrow();
  }
  // A profile listing many ML-DSA devices under an ML-DSA-87 identity exceeds the former 100,000-byte cap.
  const large = new Uint8Array(maximumProfileBytes).fill(7);
  vi.mocked(fetch).mockResolvedValueOnce(response(large));
  await expect(fetchDCProfile(saved.domain)).resolves.toEqual(large);
});

it('imports PKCS#1 and SPKI RSA keys through WebCrypto and rejects unsupported keys', async() => {
  const expected = {modulus: Buffer.from(publicKey.export({format: 'jwk'}).n!, 'base64url').toString('hex'), exponent: '010001'};
  for(const type of ['spki', 'pkcs1'] as const) {
    expect(await transportKey(publicKey.export({format: 'pem', type}).toString())).toEqual(expected);
  }
  const small = generateKeyPairSync('rsa', {modulusLength: 1024}).publicKey.export({format: 'pem', type: 'spki'}).toString();
  await expect(transportKey(small)).rejects.toThrow('2048');
  await expect(transportKey('not a key')).rejects.toThrow();
});

it('uses only verified client TLS WebSocket endpoints and preserves the signed path/query', async() => {
  const {config} = await profileConfig(saved.domain, new Uint8Array([1]));
  expect(config.home).toEqual({domain: saved.domain, identity: version.id, generation: '9007199254740995', authority: version.id});
  expect(config.dcs[0].url).toBe('wss://dc.example.org:8443/mtproto/ws?route=one%2Ftwo');
  for(const endpoints of [[], [{...version.endpoints[0], tls: false}], [{...version.endpoints[0], transport: 'tcp'}],
    [{...version.endpoints[0], path: '/a/../apiws'}]]) {
    state.verify.mockResolvedValueOnce({...version, endpoints});
    await expect(profileConfig(saved.domain, new Uint8Array([1]))).rejects.toThrow();
  }
});

it('takes the media address from a TLS WebSocket media endpoint, and none from one it cannot dial', async() => {
  const media = {host: '2001:db8::1', port: 443, tls: true, transport: 'webSocket', path: '/files?x=%2F'};
  const mediaUrl = async(mediaEndpoints: DCDiscoveryResult['mediaEndpoints']) => {
    state.verify.mockResolvedValueOnce({...version, mediaEndpoints});
    const {config} = await profileConfig(saved.domain, new Uint8Array([1]));
    expect(config.dcs[0].url).toBe('wss://dc.example.org:8443/mtproto/ws?route=one%2Ftwo');
    return config.dcs[0].mediaUrl;
  };
  expect(await mediaUrl([{...media, transport: 'tcp', path: null}, media])).toBe('wss://[2001:db8::1]/files?x=%2F');
  // A runtime or saved profile from before media endpoints lists none.
  for(const none of [undefined, [], [{...media, tls: false}], [{...media, transport: 'tcp'}], [{...media, path: '/a/../b'}],
    [{...media, host: 'bad host'}], [{...media, path: '/x#y'}], version.endpoints]) {
    expect(await mediaUrl(none!)).toBeUndefined();
  }
});

it('restores a profile saved before media endpoints, and takes up one listed since', async() => {
  const {mediaEndpoints: _, ...before} = version;
  state.storage.set('dc-profile:1', {...saved, version: before});
  state.verify.mockResolvedValueOnce(before);
  expect((await restoreDC()).dcs[0]).not.toHaveProperty('mediaUrl');
  state.verify.mockResolvedValueOnce({...version, revision: '9007199254740995', mediaEndpoints: [{...version.endpoints[0], host: 'media.example.org'}]});
  expect((await refreshDC())!.dcs![0]!.mediaUrl).toBe('wss://media.example.org:8443/mtproto/ws?route=one%2Ftwo');
});

it('pins identities and database generations while allowing forward profile and endpoint rotation', () => {
  for(const change of [{id: 'ef'.repeat(32)}, {namespaceGeneration: '2'}, {generation: '9007199254740992'},
    {revision: '9007199254740993'}, {digest: 'ef'.repeat(32)}]) {
    expect(() => checkDCUpdate(saved, saved.domain, {...version, ...change})).toThrow();
  }
  expect(() => checkDCUpdate(saved, 'other.example.org', version)).toThrow();
  expect(() => checkDCUpdate(saved, saved.domain, {...version, revision: '9007199254740995', digest: 'ef'.repeat(32)})).not.toThrow();
});

it('persists only verified profiles after cache admission and re-verifies on worker restore', async() => {
  const selected = await connectDC('dc.example.org');
  expect(state.bind).toHaveBeenCalledWith(selected.home, 1);
  expect(state.storage.get('dc-profile:1')).toEqual(saved);
  expect(await restoreDC()).toEqual(selected);
  expect(state.verify).toHaveBeenCalledTimes(2);
});

it('leaves the saved profile intact after signature, cache or identity rejection', async() => {
  state.storage.set('dc-profile:1', saved);
  state.verify.mockRejectedValueOnce(new Error('Invalid signature'));
  await expect(connectDC(saved.domain)).rejects.toThrow('signature');
  expect(state.bind).not.toHaveBeenCalled();
  state.bind.mockRejectedValueOnce(new Error('Legacy cache'));
  await expect(connectDC(saved.domain)).rejects.toThrow('Legacy');
  state.verify.mockResolvedValueOnce({...version, id: 'ef'.repeat(32)});
  await expect(connectDC(saved.domain)).rejects.toThrow('another DC');
  expect(state.storage.get('dc-profile:1')).toEqual(saved);
});

it('keeps the saved profile on reload while the DC is unreachable, but checks a profile it returns', async() => {
  await expect(refreshDC()).resolves.toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  const selected = await connectDC(saved.domain);
  for(const failure of [() => Promise.reject(new TypeError('Failed to fetch')), async() => new Response('', {status: 502}),
    async() => new Response('', {status: 404})]) {
    vi.mocked(fetch).mockImplementationOnce(failure);
    expect(await refreshDC()).toEqual(selected);
  }
  // The fallback is the saved profile, verified again; it is never a substitute for one the DC served.
  state.verify.mockRejectedValueOnce(new Error('Profile expired'));
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await expect(refreshDC()).rejects.toThrow('expired');
  state.verify.mockResolvedValueOnce({...version, revision: '1'});
  await expect(refreshDC()).rejects.toThrow('older');
  expect(state.storage.get('dc-profile:1')).toEqual(saved);
});

it('explains a DC profile that predates Diem v5, and accepts its re-signed profile once over a saved one', async() => {
  state.verify.mockRejectedValueOnce(new Error('invalidEncoding'));
  await expect(connectDC(saved.domain)).rejects.toThrow('older format');
  state.storage.set('dc-profile:1', saved);
  const resigned = {...version, generation: '1', revision: '1', digest: 'ef'.repeat(32)};
  state.verify.mockResolvedValueOnce({...resigned, id: 'ef'.repeat(32)}).mockRejectedValueOnce(new Error('invalidEncoding'));
  await expect(connectDC(saved.domain)).rejects.toThrow('another DC');
  state.verify.mockResolvedValueOnce(resigned).mockRejectedValueOnce(new Error('invalidEncoding'));
  await connectDC(saved.domain);
  expect(state.storage.get('dc-profile:1').version).toEqual(resigned);
});

it('keeps independent home pins and version floors for accounts sharing an origin', async() => {
  const first = await connectDC(saved.domain, 1);
  const other = {...version, id: 'ef'.repeat(32), pin: 'ef'.repeat(32), revision: '1', digest: '12'.repeat(32),
    endpoints: [{...version.endpoints[0], host: 'other.example.org'}]};
  state.verify.mockResolvedValueOnce(other);
  const second = await connectDC('other.example.org', 2);
  expect(second.home!.identity).not.toBe(first.home!.identity);
  expect(state.storage.get('dc-profile:1')).toEqual(saved);
  expect(state.storage.get('dc-profile:2').domain).toBe('other.example.org');
  expect(state.bind).toHaveBeenLastCalledWith(second.home, 2);
  state.verify.mockResolvedValueOnce(other);
  expect(await restoreDC(2)).toEqual(second);
  expect(await restoreDC(1)).toEqual(first);
  await expect(connectDC('other.example.org', 1)).rejects.toThrow('another DC');
});

describe('a DC that re-keys (its succession, key 6)', () => {
  const old = version.id, next = 'ef'.repeat(32);
  const successor: DCDiscoveryResult = {...version, id: next, pin: next, predecessor: old, generation: '1', revision: '1', digest: '12'.repeat(32)};

  it('passes the saved pin, and none on first discovery', async() => {
    await connectDC(saved.domain);
    expect(state.verify).toHaveBeenLastCalledWith(saved.domain, expect.any(Uint8Array), expect.any(Number), expect.anything(), null);
    await refreshDC();
    expect(state.verify).toHaveBeenLastCalledWith(saved.domain, expect.any(Uint8Array), expect.any(Number), expect.anything(), old);
    await restoreDC();
    expect(state.verify).toHaveBeenLastCalledWith(saved.domain, expect.any(Uint8Array), expect.any(Number), expect.anything(), old);
  });

  it('re-pins a saved slot, keeps its authority and restarts the version floor', async() => {
    state.storage.set('dc-profile:1', saved);
    state.verify.mockResolvedValueOnce(successor);
    const config = await refreshDC();
    expect(config!.home).toEqual({domain: saved.domain, identity: next, generation: version.namespaceGeneration, authority: old, predecessor: old});
    expect(state.bind).toHaveBeenCalledWith(config!.home, 1);
    expect(state.storage.get('dc-profile:1')).toMatchObject({version: successor, authority: old});
    // The successor's own floor applies from now on, and its profile restores with the new pin.
    state.verify.mockResolvedValueOnce(successor);
    expect((await restoreDC()).home).toEqual(config!.home);
    expect(state.verify).toHaveBeenLastCalledWith(saved.domain, expect.any(Uint8Array), expect.any(Number), expect.anything(), next);
    expect(() => checkDCUpdate(state.storage.get('dc-profile:1'), saved.domain, {...successor, revision: '0'})).toThrow('older');
  });

  it('refuses another ID without the record, another database generation, and a rollback to the predecessor', async() => {
    expect(() => checkDCUpdate(saved, saved.domain, {...successor, predecessor: null})).toThrow('another DC');
    expect(() => checkDCUpdate(saved, saved.domain, {...successor, predecessor: '34'.repeat(32)})).toThrow('another DC');
    expect(() => checkDCUpdate(saved, saved.domain, {...successor, namespaceGeneration: '2'})).toThrow('another DC');
    expect(() => checkDCUpdate(saved, 'other.example.org', successor)).toThrow('another DC');
    const followed = {...saved, version: successor, authority: old};
    expect(() => checkDCUpdate(followed, saved.domain, version)).toThrow('another DC');
    // The runtime refuses a profile that neither is the pin nor succeeds it.
    state.storage.set('dc-profile:1', followed);
    state.verify.mockRejectedValueOnce(new Error('wrongHome'));
    await expect(refreshDC()).rejects.toThrow('another DC');
    expect(state.storage.get('dc-profile:1')).toEqual(followed);
  });

  it('binds a fresh slot that first sees the successor to the same authority', async() => {
    state.verify.mockResolvedValueOnce(successor);
    const config = await connectDC(saved.domain, 2);
    expect(config.home).toMatchObject({identity: next, authority: old, predecessor: old});
    expect(state.storage.get('dc-profile:2').authority).toBe(old);
  });

  it('defaults the authority of a record saved before succession existed', () => {
    const {authority: _, ...legacy} = saved;
    expect(savedAuthority(legacy)).toBe(old);
    expect(savedAuthority({...legacy, version: successor})).toBe(old);
  });

  it('names a DC still on legacy keys after the cutoff, and keeps the saved pin', async() => {
    state.storage.set('dc-profile:1', saved);
    state.verify.mockRejectedValueOnce(new Error('legacyAlgorithm'));
    vi.mocked(fetch).mockResolvedValueOnce(response());
    await expect(refreshDC()).rejects.toThrow(dcRetired);
    expect(state.storage.get('dc-profile:1')).toEqual(saved);
  });

  it('follows in place only when the pin changed', async() => {
    expect(await followDC(1, old)).toBeUndefined();
    state.storage.set('dc-profile:1', saved);
    expect(await followDC(1, old)).toBeUndefined();
    state.verify.mockResolvedValueOnce(successor);
    expect((await followDC(1, old))!.home!.identity).toBe(next);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('follows when another tab already saved the re-keyed profile and this context still pins the old ID', async() => {
    state.storage.set('dc-profile:1', {...saved, version: successor, authority: old});
    state.verify.mockResolvedValueOnce(successor);
    const config = await followDC(1, old);
    expect(config!.home).toMatchObject({identity: next, authority: old});
    expect(state.storage.get('dc-profile:1').version).toEqual(successor);
    // A context already on the new pin has nothing to follow.
    state.verify.mockResolvedValueOnce(successor);
    expect(await followDC(1, next)).toBeUndefined();
  });
});
