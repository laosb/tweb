import {describe, expect, it, vi} from 'vitest';
import type MTPNetworker from '@lib/mtproto/networker';

// A DC re-key (section 2 of the ECC-256 consumer plan): the slot's pin moves from OLD to NEW, its authority
// stays OLD, and every custody homed at OLD re-points on first use. The runtime is a JSON model of Diem's
// identityOperation; wasm.ts, identity.ts and invoke.ts are the real ones.
const OLD = 'ab'.repeat(32), NEW = 'ef'.repeat(32);
const state = vi.hoisted(() => ({
  store: new Map<string, any>(), configs: new Map<number, any>(), published: new Map<string, Uint8Array>(),
  calls: [] as {operation: string, dc: string, dcProfile?: string}[], refuseRepoint: false,
  publish: vi.fn(), policy: vi.fn(), plan: vi.fn(), followDC: vi.fn(), dispatch: vi.fn(), entries: [] as [string, unknown][][]
}));
const text = (bytes: ArrayLike<number>) => new TextDecoder().decode(new Uint8Array(Array.from(bytes)));
const json = (value: unknown) => Array.from(new TextEncoder().encode(JSON.stringify(value)));
const hex = (bytes: ArrayLike<number>) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

vi.mock('@config/blah', () => ({default: {discovery: true}, ensureBlahConfig: async() => {},
  getBlahConfig: (slot = 1) => state.configs.get(slot), setBlahConfig: (slot: number, config: any) => state.configs.set(slot, config)}));
vi.mock('@lib/rootScope', () => ({default: {dispatchEventOfAccount: state.dispatch}}));
vi.mock('@lib/blah/homeStorage', () => ({bindHomeStorage: vi.fn(), requireHomeStorage: vi.fn()}));
vi.mock('@lib/blah/accountStorage', () => ({requireAccountBinding: vi.fn()}));
vi.mock('@lib/blah/discovery', () => ({dcDomain: (value: string) => value, followDC: state.followDC}));
vi.mock('@lib/blah/profile', async(importOriginal) => ({...await importOriginal<object>(),
  fetchProfile: async(domain: string) => state.published.get(domain)}));
vi.mock('@lib/blah/hosting', async(importOriginal) => ({...await importOriginal<object>(), publishHosted: state.publish}));
vi.mock('@lib/blah/custody', () => ({
  custodyKey: (slot: number, id?: string) => id ? 'custody:chat:' + id : 'custody:slot:' + slot,
  sealCustody: async(secret: any, id: string) => ({...secret, identity: undefined, id}),
  openCustody: async(slot: number, id?: string) => {
    const record = state.store.get(id ? 'custody:chat:' + id : 'custody:slot:' + slot);
    if(!record) throw new Error('BLAH_IDENTITY_REQUIRED');
    return {...record, seed: record.seed && new Uint8Array(record.seed)};
  }
}));
vi.mock('@lib/blah/signing', async(importOriginal) => ({...await importOriginal<object>(),
  deriveIdentity: async() => ({id: 'seed', publicKey: new Uint8Array(32), signer: {}})}));
vi.mock('@lib/blah/vault', async(importOriginal) => ({...await importOriginal<object>(),
  exclusively: (action: () => Promise<unknown>) => action(),
  stored: async(key: string, value?: unknown) => {
    if(value !== undefined) state.store.set(key, value);
    return state.store.get(key);
  },
  storeEntries: async(entries: [string, unknown][]) => {
    state.entries.push(entries);
    for(const [key, value] of entries) value === null ? state.store.delete(key) : state.store.set(key, value);
  },
  identityIDs: async() => [...state.store.keys()].filter((key) => key.startsWith('custody:chat:')).map((key) => key.slice(13))
}));
vi.mock('@lib/blah/runtime', () => {
  const identityKey = Array.from({length: 17 + 1952}, (_, index) => index === 16 ? 5 : 0);
  return {verifySignature: vi.fn(), loadedLegacyCutoff: () => 1798761600, diemClient: async() => ({
    legacyCutoff: 1798761600, hosting: {policy: state.policy, plan: state.plan},
    verifyProfile: async(bytes: Uint8Array) => {
      const profile = JSON.parse(text(bytes));
      return {...profile, identityKey, kind: 'user', generation: '1', revision: String(profile.revision), lapsed: false};
    },
    identityOperation: async(input: any, crypto: any) => {
      const profile = JSON.parse(text(input.profile));
      const dc = hex(input.dc), device = hex(crypto.publicKey('device'));
      state.calls.push({operation: input.operation, dc, dcProfile: input.dcProfile ? text(input.dcProfile) : undefined});
      if(!profile.devices.includes(device)) throw new Error('identityMismatch');
      if(input.operation === 'repoint') {
        if(state.refuseRepoint || text(input.dcProfile ?? []) !== 'successor' || profile.home.dc === dc) throw new Error('wrongHome');
        profile.home = {...profile.home, dc};
        profile.revision++;
      }
      // A home naming the predecessor proves only with the successor DC's profile.
      if(input.operation === 'prove' && profile.home.dc !== dc &&
        !(profile.home.dc === OLD && dc === NEW && text(input.dcProfile ?? []) === 'successor')) throw new Error('wrongHome');
      return {id: profile.id, namespace: profile.home.dc === dc ? `${profile.id}@${dc}` : '', domains: profile.domains,
        profile: json(profile), proof: input.operation === 'prove' ? [1] : [], account: profile.home.account ?? '',
        notBefore: 0, expiresAt: 1e10, devices: profile.devices.map((key: string) => ({id: key, key: [] as number[], current: key === device,
          notBefore: 0, expiresAt: 1e10}))};
    }
  })};
});

import {identityAction, withIdentity} from '@lib/blah/identity';
import {diem} from '@lib/blah/wasm';
import {provenCall} from '@lib/blah/invoke';
import {encode} from '@lib/blah/vault';

const followed = {domain: 'dc.example.org', identity: NEW, generation: '1', authority: OLD, predecessor: OLD};
const device = Uint8Array.of(1), other = Uint8Array.of(2);
const profile = (id: string, dc: string, devices: Uint8Array[], revision = 1, domain = id + '.example.org') =>
  ({id, home: {dc, epoch: '1', account: '42'}, devices: devices.map(hex), revision, domains: [domain]});

/** Custody of `id` homed at `dc`, bound to the slot (or saved as a chat identity), as before the re-key. */
function hold(id: string, {seed = true, chat = false, dc = OLD} = {}) {
  const namespace = `${id}@${OLD}`;
  state.store.set(chat ? 'custody:chat:' + id : 'custody:slot:1', {id, domain: id + '.example.org',
    profile: encode(new Uint8Array(json(profile(id, dc, [device, other])))), device: {privateKey: {}, publicKey: device},
    seed: seed ? new Uint8Array(32).fill(1) : undefined, publicationPending: false});
  state.store.set('metadata:' + id, chat ? {kind: 'channel', namespace, home: `${OLD}:1`, chatId: 7} : {kind: 'user', namespace, home: `${OLD}:1`});
  if(!chat) state.store.set('slot:1', namespace);
}
const custody = (key = 'custody:slot:1') => JSON.parse(text(Buffer.from(state.store.get(key).profile, 'base64')));
const operations = () => state.calls.map(({operation}) => operation);

beforeEach(() => {
  vi.useFakeTimers();
  state.store.clear(); state.published.clear(); state.calls = []; state.entries = []; state.refuseRepoint = false;
  state.configs.clear();
  state.configs.set(1, {discovery: true, home: followed});
  state.store.set('dc-profile:1', {domain: 'dc.example.org', profile: encode(new TextEncoder().encode('successor')),
    version: {id: NEW, predecessor: OLD}, authority: OLD});
  state.publish.mockReset().mockResolvedValue(true);
  state.policy.mockReset().mockRejectedValue({type: 'unexpectedStatus', status: 404});
  state.plan.mockReset().mockImplementation(async(_domain: string, labels: string[]) => labels.map((label) => ({label, status: 'held'})));
  state.followDC.mockReset();
  state.dispatch.mockReset();
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('following a re-keyed DC', () => {
  it('re-points a holder\'s home in one write with its slot binding, and publishes it', async() => {
    hold('alice');
    const {identity} = await identityAction(1, {action: 'inspect'});
    expect(operations()).toContain('repoint');
    expect(custody().home).toEqual({dc: NEW, epoch: '1', account: '42'});
    expect(identity!.namespace).toBe(`alice@${NEW}`);
    expect(identity!.hosting).toMatchObject({dc: NEW, current: true, repointPending: false});
    expect(identity!.publicationPending).toBe(false);
    const write = state.entries.find((entries) => entries.some(([key]) => key === 'custody:slot:1'));
    expect(Object.fromEntries(write!)).toMatchObject({'slot:1': `alice@${NEW}`, 'metadata:alice': {namespace: `alice@${NEW}`, home: `${OLD}:1`}});
    expect(state.publish).toHaveBeenCalledWith('alice', expect.any(Array), ['alice.example.org']);
  });

  it('re-points a seedless device, which needs no identity key, and publishes it at the name\'s host', async() => {
    // A linked device without the seed never recorded the names: it finds their host, as a restore does.
    hold('alice', {seed: false});
    state.policy.mockImplementation(async(domain: string) => {
      if(domain !== 'example.org') throw {type: 'unexpectedStatus', status: 404};
      return {domain, names: true, apex: false};
    });
    const {identity} = await identityAction(1, {action: 'inspect'});
    expect(identity!.holder).toBe(false);
    expect(custody().home.dc).toBe(NEW);
    expect(state.store.get('slot:1')).toBe(`alice@${NEW}`);
    expect(state.store.get('hosting:alice')).toEqual({domain: 'example.org', held: ['alice'], proofs: {}});
    expect(state.plan).toHaveBeenCalledWith('example.org', ['alice'], 'alice');
    expect(state.publish).toHaveBeenCalledWith('alice', Array.from(Buffer.from(state.store.get('custody:slot:1').profile, 'base64')), ['alice.example.org']);
    expect(identity!.publicationPending).toBe(false);
  });

  it('retries a seedless device\'s unpublished re-point at its next use, finding the host it could not reach', async() => {
    hold('alice', {seed: false});
    // The host could not be reached at the re-point: no record, nothing sent.
    state.policy.mockRejectedValue(new TypeError('Failed to fetch'));
    // As publishHosted does: nothing to publish at without a hosting record.
    state.publish.mockImplementation(async(id: string) => state.store.has('hosting:' + id));
    expect((await identityAction(1, {action: 'inspect'})).identity!.publicationPending).toBe(true);
    expect(state.store.has('hosting:alice')).toBe(false);
    state.policy.mockImplementation(async(domain: string) => {
      if(domain !== 'example.org') throw {type: 'unexpectedStatus', status: 404};
      return {domain, names: true, apex: false};
    });
    state.publish.mockClear();
    await withIdentity(1, async() => {});
    expect(state.store.get('hosting:alice')).toEqual({domain: 'example.org', held: ['alice'], proofs: {}});
    expect(state.publish).toHaveBeenCalledOnce();
    expect((await identityAction(1, {action: 'inspect'})).identity!.publicationPending).toBe(false);
  });

  it('adopts the revision another device published when a seedless retry is refused as stale', async() => {
    hold('alice', {seed: false});
    state.store.set('hosting:alice', {domain: 'example.org', held: ['alice'], proofs: {}});
    state.publish.mockRejectedValueOnce({type: 'BlahHostingUnreachable'});
    expect((await identityAction(1, {action: 'inspect'})).identity!.publicationPending).toBe(true);
    const theirs = new Uint8Array(json(profile('alice', NEW, [other, device], 2)));
    state.publish.mockImplementationOnce(async() => {
      state.published.set('alice.example.org', theirs);
      throw {type: 'BlahHostingStale'};
    });
    await withIdentity(1, async() => {});
    const {identity} = await identityAction(1, {action: 'inspect'});
    expect(new Uint8Array(identity!.profile)).toEqual(theirs);
    expect(identity!.publicationPending).toBe(false);
  });

  it('adopts a re-pointed revision another device published, without signing its own', async() => {
    hold('alice', {seed: false});
    const published = new Uint8Array(json(profile('alice', NEW, [other, device], 2)));
    state.published.set('alice.example.org', published);
    const {identity} = await identityAction(1, {action: 'inspect'});
    expect(operations()).not.toContain('repoint');
    expect(new Uint8Array(identity!.profile)).toEqual(published);
    expect(identity!.publicationPending).toBe(false);
    expect(state.publish).not.toHaveBeenCalled();
    expect(state.store.get('slot:1')).toBe(`alice@${NEW}`);
  });

  it('signs its own when the published revision no longer lists this device, or still names the old ID', async() => {
    hold('alice', {seed: false});
    state.published.set('alice.example.org', new Uint8Array(json(profile('alice', NEW, [other], 2))));
    await identityAction(1, {action: 'inspect'});
    expect(operations()).toContain('repoint');
    expect(custody()).toMatchObject({revision: 2, home: {dc: NEW}});
    hold('alice', {seed: false});
    state.calls = [];
    state.published.set('alice.example.org', new Uint8Array(json(profile('alice', OLD, [other, device], 3))));
    await identityAction(1, {action: 'inspect'});
    expect(operations()).toContain('repoint');
  });

  it('adopts the published revision when the host refuses its own as stale', async() => {
    hold('alice');
    const theirs = new Uint8Array(json(profile('alice', NEW, [device, other], 2, 'alice.example.org')));
    state.publish.mockImplementationOnce(async() => {
      state.published.set('alice.example.org', theirs);
      throw {type: 'BlahHostingStale'};
    });
    const {identity} = await identityAction(1, {action: 'inspect'});
    expect(new Uint8Array(identity!.profile)).toEqual(theirs);
    expect(identity!.publicationPending).toBe(false);
  });

  it('keeps it pending when publication fails, as any signed revision', async() => {
    hold('alice');
    state.publish.mockRejectedValue({type: 'BlahHostingUnreachable'});
    const {identity} = await identityAction(1, {action: 'inspect'});
    expect(identity!.publicationPending).toBe(true);
    expect(custody().home.dc).toBe(NEW);
  });

  it('re-points a held chat identity and its saved namespace, not the slot binding', async() => {
    hold('alice', {dc: NEW});
    state.store.set('slot:1', `alice@${NEW}`);
    hold('news', {chat: true});
    const {identity} = await identityAction(1, {action: 'inspect', id: 'news'});
    expect(identity!.namespace).toBe(`news@${NEW}`);
    expect(custody('custody:chat:news').home.dc).toBe(NEW);
    expect(state.store.get('metadata:news')).toMatchObject({kind: 'channel', namespace: `news@${NEW}`, home: `${OLD}:1`, chatId: 7});
    expect(state.store.get('slot:1')).toBe(`alice@${NEW}`);
  });

  it('leaves custody bound to another namespace alone', async() => {
    hold('alice');
    state.store.set('slot:1', 'someone-else');
    const {identity} = await identityAction(1, {action: 'inspect'});
    expect(operations()).not.toContain('repoint');
    expect(identity!.hosting).toMatchObject({current: true, repointPending: true});
  });

  it('proves from the old home with the saved DC profile while re-pointing is refused', async() => {
    hold('alice');
    state.refuseRepoint = true;
    const {identity} = await identityAction(1, {action: 'inspect'});
    expect(identity!.hosting!.repointPending).toBe(true);
    expect(custody().home.dc).toBe(OLD);
    const proof = await withIdentity(1, (secret) => diem('prove', secret, {}, 1), false);
    expect(proof.proof).toEqual([1]);
    expect(state.calls[state.calls.length - 1]).toMatchObject({operation: 'prove', dc: NEW, dcProfile: 'successor'});
    // Without a predecessor no DC profile is sent.
    state.configs.set(1, {discovery: true, home: {domain: 'dc.example.org', identity: OLD, generation: '1'}});
    await withIdentity(1, (secret) => diem('prove', secret, {}, 1), false);
    expect(state.calls[state.calls.length - 1]).toMatchObject({operation: 'prove', dc: OLD, dcProfile: undefined});
  });
});

describe('a proof refused on the DC\'s ID', () => {
  function connection(refusals: unknown[]) {
    const wrapApiCall = vi.fn(async(method: string) => {
      if(method === 'blah.requestIdentityChallenge') return {data: [1, 2], expires_at: 100};
      if(method === 'blah.invokeWithIdentityProof' && refusals.length) throw refusals.shift();
      return 'done';
    });
    return {networker: {dcId: 1, wrapApiCall, getIdentityBinding: () => ({keyID: '1', sessionID: '2'}), isStopped: () => false} as unknown as MTPNetworker,
      wrapApiCall};
  }
  const challenges = (wrapApiCall: ReturnType<typeof vi.fn>) => wrapApiCall.mock.calls.filter(([method]) => method === 'blah.requestIdentityChallenge').length;

  beforeEach(() => {
    // The tab still pins the DC's former ID; the DC has re-keyed.
    state.configs.set(1, {discovery: true, home: {domain: 'dc.example.org', identity: OLD, generation: '1', authority: OLD}});
    hold('alice', {dc: OLD});
  });

  it('refetches the DC once, re-pins in place, tells the slot\'s tabs and retries once', async() => {
    state.followDC.mockResolvedValueOnce({discovery: true, home: followed});
    const {networker, wrapApiCall} = connection([{type: 'IDENTITY_CHALLENGE_INVALID'}]);
    await expect(provenCall(1, networker, 'help.getConfig', {})).resolves.toBe('done');
    // Compared with this context's pin, not the vault's: another tab may have saved the new profile already.
    expect(state.followDC).toHaveBeenCalledExactlyOnceWith(1, OLD);
    expect(state.configs.get(1).home).toEqual(followed);
    expect(state.dispatch).toHaveBeenCalledWith(1, 'blah_home_followed', 1);
    expect(challenges(wrapApiCall)).toBe(2);
    // The retry re-pointed the home and proved at the new ID.
    expect(custody().home.dc).toBe(NEW);
    expect(state.calls[state.calls.length - 1]).toMatchObject({operation: 'prove', dc: NEW});
  });

  it('follows when this custody was already re-pointed elsewhere and looks hosted on another DC', async() => {
    // Another tab of this worker set re-pointed it (and the slot binding) after following first.
    hold('alice', {dc: NEW});
    state.store.set('slot:1', `alice@${NEW}`);
    state.followDC.mockResolvedValueOnce({discovery: true, home: followed});
    const {networker} = connection([]);
    await expect(provenCall(1, networker, 'help.getConfig', {})).resolves.toBe('done');
    expect(state.followDC).toHaveBeenCalledTimes(1);
  });

  it('gives up after one retry, when the DC did not re-key, and on other errors', async() => {
    state.followDC.mockResolvedValue({discovery: true, home: followed});
    let {networker, wrapApiCall} = connection([{type: 'IDENTITY_HOME_INVALID'}, {type: 'IDENTITY_HOME_INVALID'}]);
    await expect(provenCall(1, networker, 'help.getConfig', {})).rejects.toEqual({type: 'IDENTITY_HOME_INVALID'});
    expect(challenges(wrapApiCall)).toBe(2);
    state.followDC.mockReset().mockResolvedValue(undefined);
    ({networker, wrapApiCall} = connection([{type: 'IDENTITY_HOME_INVALID'}]));
    await expect(provenCall(1, networker, 'help.getConfig', {})).rejects.toEqual({type: 'IDENTITY_HOME_INVALID'});
    expect(challenges(wrapApiCall)).toBe(1);
    state.followDC.mockClear();
    ({networker} = connection([{type: 'FLOOD_WAIT_3'}]));
    await expect(provenCall(1, networker, 'help.getConfig', {})).rejects.toEqual({type: 'FLOOD_WAIT_3'});
    expect(state.followDC).not.toHaveBeenCalled();
  });
});
