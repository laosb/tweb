import {describe, expect, it, vi} from 'vitest';
import {create, deviceID, operate, state} from './identityFixture';
import type MTPNetworker from '@lib/mtproto/networker';
import type {ApiManager} from '@appManagers/apiManager';
import {TLSerialization} from '@lib/mtproto/tl_utils';
import {decode, encode} from '@lib/blah/vault';
import {openCustody} from '@lib/blah/custody';
import {identityAction, withIdentity, withResourceIdentity} from '@lib/blah/identity';
import {logoutIdentity} from '@lib/blah/sessions';
import {successionAction, type SuccessionRequest} from '@lib/blah/succession';
import {successionHeldSlots, successionHoldsSlot} from '@lib/blah/successionHold';
import {identityErrorKey} from '@lib/blah/identityError';
import type {IdentitySecret} from '@lib/blah/wasm';
import rootScope from '@lib/rootScope';

const cutoff = 1798761600;
/** A Diem identity-key encoding whose byte 16 names Ed25519 (code 1). */
const ed25519 = Array.from({length: 17 + 32}, (_, i) => i === 16 ? 1 : 0);
const successorID = 'cd'.repeat(32);
const record = [0xd9, 7, 7];
const json = (bytes: ArrayLike<number>) => JSON.parse(new TextDecoder().decode(new Uint8Array(bytes)));
const bytesOf = (value: object) => Array.from(new TextEncoder().encode(JSON.stringify(value)));

/** The slot's (or a chat's) custody as a legacy identity: Ed25519 key, numbered, its revision published. */
async function legacy(id?: string, account = '42', identityKey: number[] | null = ed25519) {
  const change = async(_secret: IdentitySecret, info: any, save: any) => {
    const profile = bytesOf({...json(info.profile), identityKey, account});
    await save({...info, account, profile}, false);
    state.published = new Uint8Array(profile);
  };
  if(id) await withResourceIdentity(1, id, change, false);
  else await withIdentity(1, change, false);
}

const proofs: {secret: IdentitySecret, extra: any}[] = [];
const succeeded: IdentitySecret[] = [];
function runtime() {
  state.succession.mockImplementation(async() => ({record: new Uint8Array(record),
    successor: {id: successorID, publicKey: new Uint8Array(32), signer: {}}}));
  state.operation.mockImplementation(async(operation: string, secret: IdentitySecret, extra: any = {}, slot?: number, kind?: string) => {
    if(operation === 'prove') { proofs.push({secret, extra}); return {proof: [9]}; }
    if(operation !== 'succeed') return operate(operation, secret, extra, slot, kind);
    succeeded.push(secret);
    const predecessor = json(decode(secret.profile));
    const device = {id: await deviceID(secret.device.publicKey), key: Array.from(secret.device.publicKey), current: true,
      notBefore: predecessor.notBefore, expiresAt: predecessor.expiresAt};
    const info = {...predecessor, id: secret.identity!.id, identityKey: undefined, devices: [device], namespace: 'alice-next',
      revision: 1, predecessor: predecessor.id};
    return {...info, profile: bytesOf(info), proof: []};
  });
}

/** A DC session: a challenge, then the proven call's answer (or `refuse`'s error, consumed once). */
function session() {
  const refusals: object[] = [];
  const queries: Uint8Array[] = [];
  const wrapApiCall = vi.fn(async(method: string, params: any) => {
    if(method === 'blah.requestIdentityChallenge') return {data: [1, 2], expires_at: 100};
    const serializer = new TLSerialization();
    params.query(serializer);
    queries.push(serializer.getBytes(true));
    if(refusals.length) throw refusals.shift();
    return true;
  });
  const networker = {dcId: 1, wrapApiCall, getIdentityBinding: () => ({keyID: '1', sessionID: '2'}), isStopped: () => false} as unknown as MTPNetworker;
  const invokeApi = vi.fn();
  const api = {getBaseDcId: async() => 1, getNetworker: async() => networker, invokeApi} as unknown as ApiManager;
  return {api, invokeApi, queries, refuse: (error: object) => refusals.push(error),
    run: (request: SuccessionRequest) => successionAction(1, api, request)};
}

beforeEach(() => {
  proofs.length = 0;
  succeeded.length = 0;
  runtime();
});

describe('identity succession', () => {
  it('signs the successor and journals it without touching the predecessor\'s custody', async() => {
    const {identity} = await create();
    await legacy();
    const before = state.store.get('custody:slot:1');
    const {run} = session();
    expect(await run({action: 'status'})).toMatchObject({legacy: true, holder: true, cutoff, chats: []});
    const started = await run({action: 'start'});
    expect(started).toMatchObject({phase: 'signed', successor: successorID, moved: false});
    const journal = state.store.get('succession:' + identity!.id);
    expect(journal).toMatchObject({predecessor: identity!.id, successor: successorID, namespace: 'alice-next', record,
      phase: 'signed', domain: 'alice.example.org', kind: 'user'});
    // The runtime signed from the predecessor's profile with the seed's successor and a new device.
    expect(state.succession).toHaveBeenCalledWith(expect.any(Uint8Array), ed25519);
    expect(succeeded[0]).toMatchObject({identity: {id: successorID}, profile: before.profile});
    expect(succeeded[0].device.publicKey).not.toEqual(before.device.publicKey);
    expect(Array.from(journal.device.publicKey)).toEqual(Array.from(succeeded[0].device.publicKey));
    expect(state.store.get('custody:slot:1')).toBe(before);
    // Repeating the start keeps the same record and profile.
    await run({action: 'start'});
    expect(state.succession).toHaveBeenCalledOnce();
    expect(state.store.get('succession:' + identity!.id).profile).toEqual(journal.profile);
  });

  it('refuses a device without the seed, a current identity, an unpublished revision and the cutoff', async() => {
    const {identity} = await create();
    const {run} = session();
    await expect(run({action: 'start'})).rejects.toThrow('hosted on another DC');
    await legacy(undefined, '42', null);
    await expect(run({action: 'start'})).rejects.toThrow('already uses current keys');
    await legacy();
    state.published = new Uint8Array([1]);
    await withIdentity(1, async(_secret, info, save) => save(info, true), false);
    await expect(run({action: 'start'})).rejects.toMatchObject({type: 'BLAH_PUBLICATION_PENDING'});
    await identityAction(1, {action: 'removeWords'});
    await expect(run({action: 'start'})).rejects.toThrow('recovery words');
    expect(await run({action: 'status'})).toMatchObject({legacy: true, holder: false});
    vi.setSystemTime(cutoff * 1000);
    await identityAction(1, {action: 'enterWords', phrase: Array(24).fill('abandon').join(' ')});
    const closed = await run({action: 'start'}).catch((error) => error);
    expect(identityErrorKey(closed)).toBe('BlahSuccessionClosed');
    expect(state.store.has('succession:' + identity!.id)).toBe(false);
  });

  it('moves hosted names in one transfer, and keeps the journal on a host without succession', async() => {
    const {identity} = await create();
    await legacy();
    state.store.set('hosting:' + identity!.id, {domain: 'example.org', held: ['alice'], proofs: {}});
    const {run} = session();
    await run({action: 'start'});
    state.transfer.mockRejectedValueOnce({type: 'successionUnsupported'});
    const refused = await run({action: 'transfer'}).catch((error) => error);
    expect(identityErrorKey(refused)).toBe('BlahSuccessionHostUnsupported');
    // The host refused the request itself: nothing moved, so the update can still be cancelled.
    expect(state.store.get('succession:' + identity!.id)).toMatchObject({phase: 'signed', transferring: false});
    expect(await successionHoldsSlot(1)).toBe(false);
    expect(await run({action: 'discard'}).then(() => 'discarded', (error) => error.message)).toBe('discarded');
    await run({action: 'start'});
    const {profile} = state.store.get('succession:' + identity!.id);
    state.transfer.mockResolvedValueOnce({identity: successorID, revision: '1', domains: ['alice.example.org']});
    expect(await run({action: 'transfer'})).toMatchObject({phase: 'transferred', moved: true, publish: []});
    expect(state.transfer).toHaveBeenLastCalledWith('example.org', profile, record, {via: 'alice'});
    expect(state.store.get('hosting:' + successorID)).toEqual({domain: 'example.org', held: ['alice'], proofs: {}});
    await expect(run({action: 'discard'})).rejects.toThrow('has started');
  });

  it('marks a transfer before the host is asked, so a lost answer or a crash before `moved` can\'t be discarded', async() => {
    const {identity} = await create();
    await legacy();
    state.store.set('hosting:' + identity!.id, {domain: 'example.org', held: ['alice'], proofs: {}});
    const {run} = session();
    await run({action: 'start'});
    expect(await successionHoldsSlot(1)).toBe(false);
    // The host moved the names and answered; the page died before `moved` was written.
    const write = state.transaction.getMockImplementation();
    state.transaction.mockImplementationOnce(write!).mockRejectedValueOnce(new Error('the tab closed'));
    state.transfer.mockResolvedValueOnce({identity: successorID, revision: '1', domains: ['alice.example.org']});
    await expect(run({action: 'transfer'})).rejects.toThrow('the tab closed');
    const journal = state.store.get('succession:' + identity!.id);
    expect(journal).toMatchObject({phase: 'signed', transferring: true});
    expect(journal.moved).toBeUndefined();
    expect(await run({action: 'status'})).toMatchObject({transferring: true, moved: false});
    await expect(run({action: 'discard'})).rejects.toThrow('has started');
    expect(state.store.has('succession:' + identity!.id)).toBe(true);
    expect(await successionHeldSlots()).toEqual([1]);
    // An answer lost on the way is the same: the retry learns from the host that the names serve the successor.
    state.transfer.mockRejectedValueOnce({type: 'hostingProblem', code: 'identity-succeeded'});
    state.published = new Uint8Array(journal.profile);
    expect(await run({action: 'transfer'})).toMatchObject({phase: 'transferred', moved: true});
  });

  it('clears the marker on any refusal that says nothing moved, and keeps it while the outcome is unknown', async() => {
    const {identity} = await create();
    await legacy();
    const journal = () => state.store.get('succession:' + identity!.id);
    // Only the apex is held: Diem's host answers no transfer there (404, mapped to BlahHostingRejected).
    state.store.set('hosting:' + identity!.id, {domain: 'alice.example.org', held: ['@'], proofs: {}});
    const {run} = session();
    await run({action: 'start'});
    state.transfer.mockRejectedValueOnce({type: 'unexpectedStatus', status: 404});
    await expect(run({action: 'transfer'})).rejects.toMatchObject({type: 'BlahHostingRejected'});
    expect(state.transfer).toHaveBeenLastCalledWith('alice.example.org', expect.any(Array), record, {via: '@'});
    expect(journal()).toMatchObject({transferring: false});
    expect(await successionHoldsSlot(1)).toBe(false);
    // A child name is the one the request goes to; the host's own refusals, mapped too, moved nothing.
    state.store.set('hosting:' + identity!.id, {domain: 'example.org', held: ['@', 'alice'], proofs: {}});
    for(const [refusal, mapped] of [[{type: 'hostingProblem', code: 'stale-revision', status: 409}, 'BlahHostingStale'],
      [{type: 'hostingProblem', code: 'invalid-profile', status: 422}, 'BlahHostingRejected'],
      [{type: 'hostingProblem', code: 'name-taken', status: 409}, 'BlahHostingTaken'],
      [{type: 'tooLarge'}, 'BlahHostingRejected']] as const) {
      state.transfer.mockRejectedValueOnce(refusal);
      await expect(run({action: 'transfer'})).rejects.toMatchObject({type: mapped});
      expect(state.transfer).toHaveBeenLastCalledWith('example.org', expect.any(Array), record, {via: 'alice'});
      expect(journal()).toMatchObject({transferring: false});
    }
    // The request may have reached the host: a transport failure, an unreadable answer, a server error.
    for(const failure of [new TypeError('Failed to fetch'), {type: 'invalidResponse'}, {type: 'publishedMismatch'},
      {type: 'hostingProblem', code: 'internal', status: 503}, {type: 'unexpectedStatus', status: 502}]) {
      state.store.set('succession:' + identity!.id, {...journal(), transferring: false});
      state.transfer.mockRejectedValueOnce(failure);
      await expect(run({action: 'transfer'})).rejects.toBeDefined();
      expect(journal()).toMatchObject({transferring: true});
      await expect(run({action: 'discard'})).rejects.toThrow('has started');
    }
  });

  it('holds the slot once an own domain was given the successor\'s profile to publish by hand', async() => {
    const {identity} = await create();
    await legacy();
    const {run} = session();
    await run({action: 'start'});
    expect(await successionHoldsSlot(1)).toBe(false);
    // The user may upload the profile and close the popup before checking again.
    expect(await run({action: 'transfer'})).toMatchObject({phase: 'signed', publish: ['alice.example.org']});
    expect(await successionHoldsSlot(1)).toBe(true);
    await expect(run({action: 'discard'})).rejects.toThrow('has started');
    expect(state.store.has('succession:' + identity!.id)).toBe(true);
  });

  it('finds the host of a name this browser has no record of, as a restore does, when the host says it holds it', async() => {
    const {identity} = await create();
    await legacy();
    state.policy.mockImplementation(async(domain: string) => {
      if(domain !== 'example.org') throw {type: 'unexpectedStatus', status: 404};
      return {domain, names: true, apex: false};
    });
    const {run} = session();
    await run({action: 'start'});
    // An own domain below a host that serves other names: published by hand.
    state.plan.mockResolvedValueOnce([{label: 'alice', status: 'taken'}]);
    expect(await run({action: 'transfer'})).toMatchObject({phase: 'signed', publish: ['alice.example.org']});
    expect(state.transfer).not.toHaveBeenCalled();
    expect(state.store.has('hosting:' + identity!.id)).toBe(false);
    state.plan.mockResolvedValueOnce([{label: 'alice', status: 'held'}]);
    const {profile} = state.store.get('succession:' + identity!.id);
    state.transfer.mockResolvedValueOnce({identity: successorID, revision: '1', domains: ['alice.example.org']});
    expect(await run({action: 'transfer'})).toMatchObject({phase: 'transferred', moved: true, publish: []});
    expect(state.transfer).toHaveBeenCalledWith('example.org', profile, record, {via: 'alice'});
    expect(state.plan).toHaveBeenLastCalledWith('example.org', ['alice'], identity!.id);
  });

  it('treats an earlier answered transfer as moved when the name serves the successor', async() => {
    const {identity} = await create();
    await legacy();
    state.store.set('hosting:' + identity!.id, {domain: 'example.org', held: ['alice'], proofs: {}});
    const {run} = session();
    await run({action: 'start'});
    state.transfer.mockRejectedValue({type: 'hostingProblem', code: 'identity-succeeded'});
    await expect(run({action: 'transfer'})).rejects.toMatchObject({type: 'identity-succeeded'});
    state.published = new Uint8Array(state.store.get('succession:' + identity!.id).profile);
    expect(await run({action: 'transfer'})).toMatchObject({phase: 'transferred', moved: true});
  });

  it('waits until an own domain serves the successor\'s profile', async() => {
    const {identity} = await create();
    await legacy();
    const {run} = session();
    await run({action: 'start'});
    const waiting = await run({action: 'transfer'});
    expect(waiting).toMatchObject({phase: 'signed', publish: ['alice.example.org']});
    await expect(run({action: 'commit'})).rejects.toThrow('Publish the new profile first');
    state.published = new Uint8Array(waiting.profile!);
    expect(await run({action: 'transfer'})).toMatchObject({phase: 'transferred', publish: []});
    expect(state.transfer).not.toHaveBeenCalled();
    expect(state.store.get('custody:slot:1').id).toBe(identity!.id);
  });

  it('proves with the successor\'s device and moves custody, binding and metadata in one write', async() => {
    const {identity} = await create();
    await legacy();
    const {run, queries} = session();
    await run({action: 'start'});
    const journal = state.store.get('succession:' + identity!.id);
    state.published = new Uint8Array(journal.profile);
    await run({action: 'transfer'});
    const writes = state.transaction.mock.calls.length;
    const done = await run({action: 'commit'});
    expect(done).toMatchObject({done: true, legacy: false});
    expect(done.phase).toBeUndefined();
    // The successor's custody signs the proof: its profile and its new device, no seed.
    expect(proofs[0].secret).toEqual({domain: 'alice.example.org', profile: encode(new Uint8Array(journal.profile)), device: journal.device});
    expect(new DataView(queries[0].buffer, queries[0].byteOffset).getUint32(0, true)).toBe(0xacbe87c2);
    expect(Array.from(queries[0].slice(9, 12))).toEqual(record);
    expect(state.transaction.mock.calls.length).toBe(writes + 1);
    const keys = state.transaction.mock.calls[writes][0].map(([key]: [string]) => key);
    expect(keys).toEqual(expect.arrayContaining(['custody:slot:1', 'slot:1', 'refetch-slot:1', 'succession:' + identity!.id,
      'metadata:' + successorID, 'metadata:' + identity!.id, 'domain:' + successorID, 'domain:' + identity!.id]));
    const custody = state.store.get('custody:slot:1');
    expect(custody.id).toBe(successorID);
    expect(custody.device.publicKey).toEqual(journal.device.publicKey);
    expect(custody.profile).toBe(encode(new Uint8Array(journal.profile)));
    const secret = await openCustody(1);
    expect(secret.seed).toEqual(new Uint8Array(32).fill(1));
    expect(state.store.get('slot:1')).toBe('alice-next');
    expect(state.store.get('refetch-slot:1')).toBe(true);
    expect(state.store.get('metadata:' + successorID)).toMatchObject({kind: 'user', namespace: 'alice-next'});
    expect(state.store.has('metadata:' + identity!.id)).toBe(false);
    expect(state.store.has('succession:' + identity!.id)).toBe(false);
  });

  it('sends the password the DC asks for, with a fresh proof each time', async() => {
    const {identity} = await create();
    await legacy();
    const {run, refuse, queries} = session();
    await run({action: 'start'});
    state.published = new Uint8Array(state.store.get('succession:' + identity!.id).profile);
    await run({action: 'transfer'});
    refuse({type: 'SESSION_PASSWORD_NEEDED', code: 401});
    await expect(run({action: 'commit'})).rejects.toMatchObject({type: 'SESSION_PASSWORD_NEEDED'});
    expect(state.store.get('succession:' + identity!.id)).toMatchObject({phase: 'transferred'});
    const password = {_: 'inputCheckPasswordSRP' as const, srp_id: '5', A: new Uint8Array([1]), M1: new Uint8Array([2])};
    expect(await run({action: 'commit', password})).toMatchObject({done: true});
    expect(proofs).toHaveLength(2);
    expect([queries[0][4], queries[1][4]]).toEqual([0, 1]);
  });

  it('checks the password with the DC before anything is signed', async() => {
    const {identity} = await create();
    await legacy();
    const {run, invokeApi} = session();
    const password = {_: 'inputCheckPasswordSRP' as const, srp_id: '5', A: new Uint8Array([1]), M1: new Uint8Array([2])};
    invokeApi.mockRejectedValueOnce({type: 'PASSWORD_HASH_INVALID'});
    await expect(run({action: 'checkPassword', password})).rejects.toMatchObject({type: 'PASSWORD_HASH_INVALID'});
    expect(invokeApi).toHaveBeenCalledWith('account.getPasswordSettings', {password});
    invokeApi.mockResolvedValueOnce({_: 'account.passwordSettings', flags: 0});
    expect(await run({action: 'checkPassword', password})).toMatchObject({legacy: true});
    expect(state.store.has('succession:' + identity!.id)).toBe(false);
  });

  it('follows a DC that re-keyed since signing once, and retries with a fresh proof', async() => {
    const {identity} = await create();
    await legacy();
    const {run, refuse, queries} = session();
    await run({action: 'start'});
    state.published = new Uint8Array(state.store.get('succession:' + identity!.id).profile);
    await run({action: 'transfer'});
    // The DC did not re-key: the refusal stands and the journal stays.
    refuse({type: 'IDENTITY_HOME_INVALID'});
    state.followDC.mockResolvedValueOnce(undefined);
    await expect(run({action: 'commit'})).rejects.toMatchObject({type: 'IDENTITY_HOME_INVALID'});
    expect(state.store.get('succession:' + identity!.id)).toMatchObject({phase: 'transferred'});
    expect(proofs).toHaveLength(1);
    // It did: the slot re-pins, tells its tabs, and the successor proves again on a new challenge.
    const dispatch = vi.spyOn(rootScope, 'dispatchEventOfAccount').mockImplementation(() => {});
    const followed = {home: {identity: 'ef'.repeat(32), predecessor: 'ab'.repeat(32), generation: '1', domain: 'dc.example.org'}};
    refuse({type: 'IDENTITY_HOME_INVALID'});
    state.followDC.mockResolvedValueOnce(followed);
    expect(await run({action: 'commit'})).toMatchObject({done: true});
    expect(state.followDC).toHaveBeenCalledTimes(2);
    expect(state.setConfig).toHaveBeenCalledWith(1, followed);
    expect(dispatch).toHaveBeenCalledWith(1, 'blah_home_followed', 1);
    dispatch.mockRestore();
    expect(proofs).toHaveLength(3);
    expect(queries).toHaveLength(3);
    expect(state.store.get('custody:slot:1').id).toBe(successorID);
  });

  it('finishes from the DC\'s record when its first answer was lost, and only for this successor', async() => {
    const {identity} = await create();
    await legacy();
    const {run, refuse, invokeApi} = session();
    await run({action: 'start'});
    state.published = new Uint8Array(state.store.get('succession:' + identity!.id).profile);
    await run({action: 'transfer'});
    invokeApi.mockResolvedValue({_: 'blah.identitySuccession', record: new Uint8Array(record)});
    state.verifySuccession.mockResolvedValueOnce({predecessor: identity!.id, successor: 'ef'.repeat(32)});
    refuse({type: 'IDENTITY_SUCCEEDED'});
    await expect(run({action: 'commit'})).rejects.toMatchObject({type: 'IDENTITY_SUCCEEDED'});
    expect(state.store.get('custody:slot:1').id).toBe(identity!.id);
    state.verifySuccession.mockResolvedValueOnce({predecessor: identity!.id, successor: successorID});
    refuse({type: 'IDENTITY_SUCCEEDED'});
    expect(await run({action: 'commit'})).toMatchObject({done: true});
    expect(invokeApi).toHaveBeenLastCalledWith('blah.getIdentitySuccession', {identity: new Uint8Array(32).fill(1)});
    expect(state.store.get('custody:slot:1').id).toBe(successorID);
  });

  it('replaces a held chat identity under its new ID, without touching the account', async() => {
    await create();
    await legacy();
    const {identity: chat} = await create(1, 'channel');
    await legacy(chat!.id, '1000000001');
    state.store.set('attempt:' + 'ab'.repeat(32) + ':7', chat!.id);
    state.store.set('attempt:' + 'ab'.repeat(32) + ':8', 'ff'.repeat(32));
    const {run} = session();
    expect((await run({action: 'status'})).chats).toEqual([chat!.id]);
    state.succession.mockResolvedValueOnce({record: new Uint8Array(record), successor: {id: 'ee'.repeat(32), publicKey: new Uint8Array(32), signer: {}}});
    await run({action: 'start', id: chat!.id});
    const journal = state.store.get('succession:' + chat!.id);
    expect(journal).toMatchObject({kind: 'channel', successor: 'ee'.repeat(32)});
    state.published = new Uint8Array(journal.profile);
    await run({action: 'transfer', id: chat!.id});
    expect(await run({action: 'commit', id: chat!.id})).toMatchObject({done: true});
    expect(proofs[0].extra.query).toBeDefined();
    expect(state.store.has('custody:chat:' + chat!.id)).toBe(false);
    expect(state.store.get('custody:chat:' + 'ee'.repeat(32))).toMatchObject({id: 'ee'.repeat(32)});
    expect(state.store.get('metadata:' + 'ee'.repeat(32))).toMatchObject({kind: 'channel', home: 'ab'.repeat(32) + ':1'});
    expect(state.store.get('custody:slot:1').id).not.toBe('ee'.repeat(32));
    expect(state.store.has('refetch-slot:1')).toBe(false);
    // A resumed chat setup finds the chat identity under its new ID.
    expect(state.store.get('attempt:' + 'ab'.repeat(32) + ':7')).toBe('ee'.repeat(32));
    expect(state.store.get('attempt:' + 'ab'.repeat(32) + ':8')).toBe('ff'.repeat(32));
    expect((await run({action: 'status'})).chats).toEqual([]);
  });

  it('holds the slot against a logout once the names may serve the successor, until the DC accepts', async() => {
    const {identity} = await create();
    await legacy();
    const {run} = session();
    await run({action: 'start'});
    // Signed but not published anywhere: a logout loses nothing the predecessor needs.
    expect(await successionHeldSlots()).toEqual([]);
    state.published = new Uint8Array(state.store.get('succession:' + identity!.id).profile);
    await run({action: 'transfer'});
    expect(await successionHoldsSlot(1)).toBe(true);
    expect(await successionHoldsSlot(2)).toBe(false);
    await run({action: 'commit'});
    expect(await successionHeldSlots()).toEqual([]);
  });

  it('records why a legacy identity was signed out after the cutoff, shown once', async() => {
    await create();
    await legacy();
    const {run} = session();
    await logoutIdentity(1);
    expect((await run({action: 'notice'})).notice).toBeUndefined();
    await create();
    await legacy();
    vi.setSystemTime(cutoff * 1000);
    await logoutIdentity(1);
    expect((await run({action: 'notice'})).notice).toBe('IDENTITY_ALGORITHM_RETIRED');
    expect((await run({action: 'notice'})).notice).toBeUndefined();
  });
});
