import {describe, expect, it, vi} from 'vitest';
import type MTPNetworker from '@lib/mtproto/networker';
import {TLDeserialization, TLSerialization} from '@lib/mtproto/tl_utils';
import Schema from '@lib/mtproto/schema';
const mocks = vi.hoisted(() => ({diem: vi.fn(), bind: vi.fn(), number: vi.fn(), resource: vi.fn()}));
vi.mock('@config/blah', () => ({default: {discovery: true}, getBlahConfig: () => ({home: {identity: 'ab'.repeat(32)}})}));
vi.mock('@lib/blah/identity', () => ({
  followingDC: (_slot: number, call: () => unknown) => call(),
  bindIdentity: mocks.bind,
  numberIdentity: mocks.number,
  withResourceIdentity: mocks.resource,
  withIdentity: (_slot: number, action: (secret: object, info: object) => unknown) => action({}, {profile: [7]}),
  identityDiemKind: async(id?: string) => id ? 'channel' : 'user'
}));
vi.mock('@lib/blah/wasm', () => ({diem: mocks.diem}));
import {invokeBlah, provenCall, provenCallWith} from '@lib/blah/invoke';
import {BLAH_LAYER} from '@lib/blah/schema';
import {makeNetworker} from '../networkerHarness';

function connection() {
  let binding = {keyID: '123', sessionID: '456'};
  const wrapApiCall = vi.fn(async(method: string, params: any) => {
    if(method === 'blah.requestIdentityChallenge') return {data: [1, 2], expires_at: 100};
    if(method === 'blah.invokeWithIdentityProof') {
      const serializer = new TLSerialization();
      params.query(serializer);
      return serializer.getBytes(true);
    }
    return true;
  });
  return {networker: {dcId: 1, wrapApiCall, getIdentityBinding: () => binding, isStopped: () => false} as unknown as MTPNetworker,
    wrapApiCall, change: () => { binding = {keyID: '999', sessionID: '777'}; }};
}

beforeEach(() => {
  mocks.bind.mockResolvedValue('alice.example.org');
  mocks.diem.mockResolvedValue({proof: [8, 9]});
  mocks.number.mockReset();
  mocks.bind.mockClear();
  mocks.resource.mockReset().mockImplementation((_slot, _id, action) => action({domain: 'news.example.org'}));
});

describe('Blah invocation boundary', () => {
  it('registers the layer-1 constructor and method IDs from Schemas/blah.tl', () => {
    const constructors = {
      'blah.sessionDevice': 0x71d54a81,
      'blah.sessionDevices': 0xbc65209e,
      'blah.identityChallenge': 0x2b2e0aab,
      'blah.resourceProfile': 0xc0d31b67
    };
    const methods = {
      'blah.getSessionDevices': 0x0ea8e1b2,
      'blah.requestIdentityChallenge': 0xdceefd53,
      'blah.invokeWithIdentityProof': 0x61b4c668,
      'blah.getUserProfile': 0x517800c0,
      'blah.getChannelProfile': 0x8344006d,
      'blah.getStickerSetProfile': 0xff5c6967
    };
    for(const [name, id] of Object.entries(constructors)) {
      expect(Schema.API.constructors.filter((entry) => entry.predicate === name).map((entry) => entry.id >>> 0)).toEqual([id]);
    }
    for(const [name, id] of Object.entries(methods)) {
      expect(Schema.API.methods.filter((entry) => entry.method === name).map((entry) => entry.id >>> 0)).toEqual([id]);
    }
  });

  it('registers the layer-2 succession declarations from Schemas/blah.tl', () => {
    const constructors = {'blah.identitySuccessionEmpty': 0x49df2152, 'blah.identitySuccession': 0x65a19cbc};
    const methods = {'blah.invokeWithLayer': 0xfb8f651a, 'blah.succeedIdentity': 0xacbe87c2, 'blah.getIdentitySuccession': 0x3e8e6b05};
    for(const [name, id] of Object.entries(constructors)) {
      expect(Schema.API.constructors.filter((entry) => entry.predicate === name).map((entry) => entry.id >>> 0)).toEqual([id]);
    }
    for(const [name, id] of Object.entries(methods)) {
      expect(Schema.API.methods.filter((entry) => entry.method === name).map((entry) => entry.id >>> 0)).toEqual([id]);
    }
    expect(BLAH_LAYER).toBe(2);
    const wire = new TLSerialization();
    wire.storeMethod('blah.succeedIdentity', {succession: new Uint8Array([1, 2, 3]),
      password: {_: 'inputCheckPasswordSRP', srp_id: '1', A: new Uint8Array(1), M1: new Uint8Array(1)}});
    const view = new DataView(wire.getBuffer());
    expect([view.getUint32(0, true), view.getUint32(4, true)]).toEqual([0xacbe87c2, 1]);
    const record = new TLSerialization();
    record.storeObject({_: 'blah.identitySuccession', record: new Uint8Array([4, 5])}, 'blah.IdentitySuccession');
    expect(new TLDeserialization(record.getBuffer()).fetchObject('blah.IdentitySuccession')).toEqual({_: 'blah.identitySuccession', record: new Uint8Array([4, 5])});
  });

  it('announces the Blah layer outside invokeWithLayer on the first call of a session only', async() => {
    const networker = makeNetworker();
    const bodies: Uint8Array[] = [];
    vi.spyOn(networker as any, 'pushMessage').mockImplementation((message: unknown) => { bodies.push((message as {body: Uint8Array}).body); return new Promise(() => {}); });
    void networker.wrapApiCall('help.getConfig', {});
    networker.connectionInited = true;
    void networker.wrapApiCall('help.getConfig', {});
    const words = (body: Uint8Array, count: number) => Array.from({length: count}, (_, i) => new DataView(body.buffer, body.byteOffset).getUint32(i * 4, true));
    const invokeWithLayer = +Schema.API.methods.find((entry) => entry.method === 'invokeWithLayer')!.id >>> 0;
    const getConfig = +Schema.API.methods.find((entry) => entry.method === 'help.getConfig')!.id >>> 0;
    expect(words(bodies[0], 4)).toEqual([0xfb8f651a, BLAH_LAYER, invokeWithLayer, Schema.layer]);
    expect(words(bodies[1], 1)).toEqual([getConfig]);
  });

  it('proves with the signer it is given, not the slot\'s custody', async() => {
    const {networker, wrapApiCall} = connection();
    const successor = {domain: 'alice.example.org', profile: 'successor'};
    const use = vi.fn((action: (secret: any) => Promise<unknown>) => action(successor)) as any;
    await provenCallWith(1, networker, {domain: 'alice.example.org', kind: 'user', use}, 'blah.succeedIdentity', {succession: new Uint8Array([1])});
    expect(use).toHaveBeenCalledOnce();
    expect(mocks.bind).not.toHaveBeenCalled();
    expect(mocks.diem).toHaveBeenLastCalledWith('prove', successor, expect.objectContaining({actorProfile: null, keyID: '123'}), 1, 'user');
    expect(wrapApiCall.mock.calls.map(([method]) => method)).toEqual(['blah.requestIdentityChallenge', 'blah.invokeWithIdentityProof']);
    const query = mocks.diem.mock.calls[mocks.diem.mock.calls.length - 1][2].query;
    expect(new DataView(query.buffer, query.byteOffset).getUint32(0, true)).toBe(0xacbe87c2);
  });

  it('writes the new proof ID and decodes resource vectors including 64-bit IDs', () => {
    const proof = new TLSerialization();
    proof.storeMethod('blah.invokeWithIdentityProof', {proof: new Uint8Array([1]), query: (serializer: TLSerialization) => {
      return serializer.storeMethod('blah.getUserProfile', {id: [{_: 'inputUserSelf'}]});
    }});
    expect(new DataView(proof.getBuffer()).getUint32(0, true)).toBe(0x61b4c668);
    const profiles = [{_: 'blah.resourceProfile', id: '9007199254740993', profile: new Uint8Array([1, 2, 3])}];
    const wire = new TLSerialization();
    wire.storeObject(profiles, 'Vector<blah.ResourceProfile>');
    expect(new TLDeserialization(wire.getBuffer()).fetchObject('Vector<blah.ResourceProfile>')).toEqual(profiles);
  });

  it('signs and transmits the identical boxed query with the live transport binding', async() => {
    const {networker, wrapApiCall} = connection();
    const result = await provenCall(1, networker, 'account.getAuthorizations', {});
    const parameters = mocks.diem.mock.calls[mocks.diem.mock.calls.length - 1][2];
    expect(parameters).toMatchObject({keyID: '123', sessionID: '456', challengeKind: 'invocation',
      challenge: [1, 2], approvedChallenge: [1, 2], expiresAt: 100});
    expect(result).toEqual(parameters.query);
    expect(wrapApiCall.mock.calls.map(([method]) => method)).toEqual(['blah.requestIdentityChallenge', 'blah.invokeWithIdentityProof']);
  });

  it('routes resource proofs through the same challenge and transport checks without binding the user slot', async() => {
    const {networker, wrapApiCall, change} = connection();
    await invokeBlah(1, networker, 'channels.createChannel', {title: 'News', about: '', broadcast: true}, {blahResourceIdentity: 'channel-id'});
    expect(mocks.bind).not.toHaveBeenCalled();
    expect(mocks.resource).toHaveBeenCalledWith(1, 'channel-id', expect.any(Function), false);
    expect(wrapApiCall).toHaveBeenCalledWith('blah.requestIdentityChallenge', {domain: 'news.example.org'}, expect.anything());
    expect(mocks.diem).toHaveBeenLastCalledWith('prove', {domain: 'news.example.org'}, expect.objectContaining({keyID: '123', sessionID: '456', actorProfile: [7]}), 1, 'channel');
    mocks.diem.mockImplementationOnce(async() => { change(); return {proof: [1]}; });
    await expect(invokeBlah(1, networker, 'channels.editTitle', {channel: {_: 'inputChannel', channel_id: 25, access_hash: '1'}, title: 'News'}, {blahResourceIdentity: 'channel-id'})).rejects.toThrow('session changed');
  });

  it('refuses a session rotation while the proof is being made', async() => {
    const {networker, change, wrapApiCall} = connection();
    mocks.diem.mockImplementationOnce(async() => { change(); return {proof: [1]}; });
    await expect(provenCall(1, networker, 'account.getAuthorizations', {})).rejects.toThrow('session changed');
    expect(wrapApiCall).toHaveBeenCalledTimes(1);
  });

  it('observes the transport only after a cold PFS challenge has established its key', async() => {
    const {networker, wrapApiCall} = connection();
    const binding = networker.getIdentityBinding;
    networker.getIdentityBinding = () => {
      expect(wrapApiCall).toHaveBeenCalledWith('blah.requestIdentityChallenge', expect.anything(), expect.anything());
      return binding();
    };
    await provenCall(1, networker, 'account.getAuthorizations', {});
  });

  it('gets a new single-use challenge for every attempt', async() => {
    const {networker, wrapApiCall} = connection();
    await provenCall(1, networker, 'account.getAuthorizations', {});
    await provenCall(1, networker, 'account.getAuthorizations', {});
    expect(wrapApiCall.mock.calls.filter(([method]) => method === 'blah.requestIdentityChallenge')).toHaveLength(2);
  });

  it('preserves synchronous enqueue of ordinary calls and refuses foreign numeric DCs', async() => {
    const {networker, wrapApiCall} = connection();
    const promise = invokeBlah(1, networker, 'help.getConfig', {}, {});
    expect(wrapApiCall).toHaveBeenCalledOnce();
    expect(await promise).toBe(true);
    networker.dcId = 2;
    expect(() => invokeBlah(1, networker, 'help.getConfig', {}, {})).toThrow('Wrong Blah home');
  });

  it('does not turn media authorization import into an interactive identity login', async() => {
    const {networker, wrapApiCall} = connection();
    wrapApiCall.mockResolvedValueOnce({_: 'auth.authorization', user: {id: 5}} as any);
    await invokeBlah(1, networker, 'auth.importAuthorization', {}, {});
    expect(mocks.number).not.toHaveBeenCalled();
  });
});
