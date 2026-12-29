import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {ApiManager} from '@appManagers/apiManager';
import type {DeviceLinkRequest} from '@lib/blah/deviceLinkTypes';

const mock = vi.hoisted(() => ({begin: vi.fn(), open: vi.fn(), inspect: vi.fn(), respond: vi.fn(), destroy: vi.fn(),
  install: vi.fn(), certify: vi.fn(), identity: vi.fn(), publication: vi.fn(), save: vi.fn(),
  linked: vi.fn(), use: vi.fn()}));
vi.mock('@config/blah', () => ({default: {defaultDcId: 1}, ensureBlahConfig: async() => {},
  getBlahConfig: () => ({home: {identity: '0a0b', generation: '1'}})}));
vi.mock('@lib/blah/runtime', () => ({diemClient: async() => ({deviceLink: {
  begin: mock.begin, open: mock.open, inspect: mock.inspect
}})}));
vi.mock('@lib/blah/identity', () => ({respondToLinkedDevice: mock.respond, installLinkedIdentity: mock.install, certifyLinkedDevice: mock.certify,
  linkedAccountIdentity: mock.identity, publicationPending: mock.publication, withIdentity: mock.use, hasLinkedEnrollment: mock.linked}));
import {deviceLinkAction, parseDeviceLink} from '@lib/blah/deviceLink';
import {keyCodes, ML_DSA_87_CODE} from '@lib/blah/signing';

/** A Diem key encoding: byte 16 is the algorithm code, the raw key ends it. */
const encoding = (code: number, length: number) => Array.from({length: 17 + length}, (_, i) => i === 16 ? code : 0);
const device = (code: number, length: number) => ({key: encoding(code, length), expiresAt: Date.now() / 1000 + 86_400});

const requestBytes = new Uint8Array([17, 1, 7]);
const responseBytes = new Uint8Array([19, 1, 8]);
const token = new Uint8Array(32).fill(255);
const parameter = 'cXVpZXQtc2VjcmV0';
const link = 'tg://login?token=' + btoa(String.fromCharCode(...token)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') + '&blah=' + parameter;
const profile = [3, 4];
const info = {id: 'alice', profile, domains: ['alice.example.org']};
const secret = {domain: 'alice.example.org', profile: 'AwQ=', publicationPending: true, seed: new Uint8Array(32).fill(1),
  renewal: {profileDays: 60, deviceDays: 90, autoRenew: false}};
let serial = 0;
let attempts: {slot: number, attempt: string, api: ApiManager}[];
let contents: Uint8Array;

function harness(slot = 1, serverTimeOffset = 0) {
  const invokeApi = vi.fn(async(method: string, _params?: unknown, _options?: unknown): Promise<any> => {
    if(method === 'auth.exportLoginToken') return mock.install.mock.calls.length ? {_: 'auth.loginTokenSuccess', authorization: {_: 'auth.authorization', user: {id: 42}}} :
      {_: 'auth.loginToken', token, expires: Date.now() / 1000 + 30};
    if(method === 'blah.getDeviceLink') return {_: 'blah.deviceLink', request: requestBytes};
    if(method === 'auth.acceptLoginToken') return {_: 'authorization'};
    throw new Error('Unexpected RPC: ' + method);
  });
  const api = {invokeApi} as unknown as ApiManager;
  const attempt = 'test-' + ++serial;
  attempts.push({slot, attempt, api});
  const run = (request: Omit<DeviceLinkRequest, 'attempt'> | Record<string, unknown>) =>
    deviceLinkAction(slot, api, {...request, attempt} as DeviceLinkRequest, serverTimeOffset);
  return {run, invokeApi, api, attempt};
}

async function begin(h: ReturnType<typeof harness>) {
  return h.run({action: 'begin', label: 'New browser', exceptIds: [42]});
}

async function approved(h: ReturnType<typeof harness>) {
  await begin(h);
  h.invokeApi.mockResolvedValueOnce({_: 'blah.deviceLink', request: requestBytes, response: responseBytes});
  await h.run({action: 'poll'});
}

async function prepare(h: ReturnType<typeof harness>, transferIdentity = true) {
  await h.run({action: 'inspect', link});
  await h.run({action: 'prepare', transferIdentity});
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-26T00:00:00Z'));
  vi.resetAllMocks();
  attempts = [];
  contents = new Uint8Array([9, 10]);
  mock.begin.mockResolvedValue({request: requestBytes, parameter, session: {destroy: mock.destroy}});
  mock.open.mockResolvedValue({profile: new Uint8Array(profile), domain: secret.domain, device: {privateKey: {}, publicKey: new Uint8Array(65)}, seed: contents});
  mock.inspect.mockResolvedValue({device: new Uint8Array([5]), label: 'New browser', verifies: [1, 2]});
  mock.identity.mockResolvedValue({id: 'alice', domain: 'alice.example.org', codes: [1, 2]});
  mock.certify.mockResolvedValue({identity: info, manualPublication: false});
  mock.use.mockImplementation((_slot, action) => action(secret, info, mock.save));
  mock.publication.mockResolvedValue(false);
  mock.respond.mockResolvedValue(responseBytes);
});

afterEach(async() => {
  for(const {slot, api, attempt} of attempts) await deviceLinkAction(slot, api, {action: 'cancel', attempt});
  vi.useRealTimers();
});

describe('N device-link state machine', () => {
  it('resumes installed custody on a new QR mount after final proof failed', async() => {
    const h = harness();
    await begin(h);
    h.invokeApi.mockResolvedValueOnce({_: 'blah.deviceLink', request: requestBytes, response: responseBytes});
    h.invokeApi.mockRejectedValueOnce(new Error('Connection lost after installation'));
    await expect(h.run({action: 'poll'})).rejects.toThrow('Connection lost');
    expect(mock.install).toHaveBeenCalledOnce();
    mock.linked.mockResolvedValue(true);
    mock.begin.mockClear();
    const reloaded = harness();
    const result = await begin(reloaded);
    expect(result.loginToken!._).toBe('auth.loginTokenSuccess');
    expect(mock.begin).not.toHaveBeenCalled();
    expect(mock.install).toHaveBeenCalledOnce();
    expect(reloaded.invokeApi.mock.calls[0][2]).not.toHaveProperty('blahDeviceLink');
  });
  it('begins once with a request-wrapped export and keeps the QR secret out of RPC params', async() => {
    const h = harness();
    const result = await begin(h);
    expect(result).toMatchObject({loginToken: {token}, parameter});
    expect(mock.begin).toHaveBeenCalledExactlyOnceWith('New browser');
    expect(h.invokeApi).toHaveBeenCalledExactlyOnceWith('auth.exportLoginToken',
      expect.objectContaining({except_ids: [42]}), expect.objectContaining({blahDeviceLink: requestBytes}));
    expect(JSON.stringify(h.invokeApi.mock.calls)).not.toContain(parameter);
  });

  it('polls the current token and checks for a grant before re-exporting on expiry', async() => {
    const h = harness();
    await begin(h);
    await h.run({action: 'poll'});
    expect(h.invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.exportLoginToken', 'blah.getDeviceLink']);
    await vi.advanceTimersByTimeAsync(30000);
    await h.run({action: 'poll'});
    expect(h.invokeApi.mock.calls.map(([method]) => method)).toEqual([
      'auth.exportLoginToken', 'blah.getDeviceLink', 'blah.getDeviceLink', 'auth.exportLoginToken'
    ]);
    expect(h.invokeApi.mock.calls[3][2]).toMatchObject({blahDeviceLink: requestBytes});
    expect(mock.begin).toHaveBeenCalledOnce();
  });

  it('uses the DC clock offset when deciding whether the displayed token expired', async() => {
    const h = harness(1, 20);
    await begin(h);
    await vi.advanceTimersByTimeAsync(9999);
    await h.run({action: 'poll'});
    expect(h.invokeApi).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await h.run({action: 'poll'});
    expect(h.invokeApi.mock.calls.map(([method]) => method)).toEqual([
      'auth.exportLoginToken', 'blah.getDeviceLink', 'blah.getDeviceLink', 'auth.exportLoginToken'
    ]);
  });

  it('treats a response-opening failure as fatal, destroying the session and refusing further polling', async() => {
    const h = harness();
    await begin(h);
    h.invokeApi.mockResolvedValueOnce({response: responseBytes});
    mock.open.mockRejectedValue(new Error('wrongHome'));
    await expect(h.run({action: 'poll'})).rejects.toThrow('wrongHome');
    expect(mock.destroy).toHaveBeenCalledOnce();
    await expect(h.run({action: 'poll'})).rejects.toMatchObject({type: 'BLAH_LINK_CANCELLED'});
    expect(h.invokeApi).toHaveBeenCalledTimes(2);
    expect(mock.install).not.toHaveBeenCalled();
  });

  it('stores opaque custody before the proof export and clears the optional seed', async() => {
    const h = harness();
    await begin(h);
    h.invokeApi.mockResolvedValueOnce({response: responseBytes});
    const result = await h.run({action: 'poll'});
    expect(result.loginToken?._).toBe('auth.loginTokenSuccess');
    expect(mock.install).toHaveBeenCalledWith(1, expect.objectContaining({seed: contents}), expect.any(Function));
    expect(h.invokeApi.mock.calls[2][2]).not.toHaveProperty('blahDeviceLink');
    expect(mock.install.mock.invocationCallOrder[0]).toBeLessThan(h.invokeApi.mock.invocationCallOrder[2]);
    expect(contents).toEqual(new Uint8Array(2));
    expect(mock.destroy).toHaveBeenCalledOnce();
  });

  it('retains installed custody when Telegram requires 2FA', async() => {
    const h = harness();
    await begin(h);
    h.invokeApi.mockResolvedValueOnce({response: responseBytes}).mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});
    await expect(h.run({action: 'poll'})).rejects.toMatchObject({type: 'SESSION_PASSWORD_NEEDED'});
    expect(mock.install).toHaveBeenCalledOnce();
    expect(contents).toEqual(new Uint8Array(2));
  });

  it('does not export a proof after storage fails', async() => {
    const h = harness(); await begin(h);
    mock.install.mockRejectedValue(new Error('Storage failed'));
    h.invokeApi.mockResolvedValueOnce({response: responseBytes});
    await expect(h.run({action: 'poll'})).rejects.toThrow('Storage failed');
    expect(h.invokeApi).toHaveBeenCalledTimes(2);
    expect(contents).toEqual(new Uint8Array(2));
  });

  it('cancel clears private buffers and timers, and drops a response arriving late', async() => {
    const h = harness();
    await begin(h);
    let finish!: (result: unknown) => void;
    h.invokeApi.mockReturnValueOnce(new Promise(resolve => finish = resolve));
    const polling = h.run({action: 'poll'});
    const rejected = expect(polling).rejects.toMatchObject({type: 'BLAH_LINK_CANCELLED'});
    await vi.waitFor(() => expect(h.invokeApi).toHaveBeenCalledTimes(2));
    await h.run({action: 'cancel'});
    finish({response: responseBytes});
    await rejected;
    expect(mock.open).not.toHaveBeenCalled();
    expect(mock.destroy).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not start a session when cancelled before async initialization returns', async() => {
    const h = harness();
    const starting = begin(h);
    const rejected = expect(starting).rejects.toMatchObject({type: 'BLAH_LINK_CANCELLED'});
    await h.run({action: 'cancel'});
    await rejected;
    expect(mock.begin).not.toHaveBeenCalled();
    expect(h.invokeApi).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('wipes a grant whose crypto operation finishes after cancellation', async() => {
    const h = harness();
    await begin(h);
    h.invokeApi.mockResolvedValueOnce({response: responseBytes});
    let finish!: (value: unknown) => void;
    mock.open.mockReturnValueOnce(new Promise(resolve => finish = resolve));
    const polling = h.run({action: 'poll'});
    const rejected = expect(polling).rejects.toMatchObject({type: 'BLAH_LINK_CANCELLED'});
    await vi.waitFor(() => expect(mock.open).toHaveBeenCalledOnce());
    await h.run({action: 'cancel'});
    finish({seed: contents});
    await rejected;
    expect(contents).toEqual(new Uint8Array(2));
    expect(mock.install).not.toHaveBeenCalled();
  });
});

describe('O device-link approval', () => {
  it('distinguishes a Telegram link with no blah parameter before any network or custody access', async() => {
    const h = harness();
    await expect(h.run({action: 'inspect', link: link.split('&blah=')[0]})).rejects.toMatchObject({type: 'BLAH_LINK_REQUIRED'});
    expect(h.invokeApi).not.toHaveBeenCalled();
    expect(mock.identity).not.toHaveBeenCalled();
    expect(parseDeviceLink(link)).toEqual({token, parameter});
  });

  it('refuses a digest mismatch before using or certifying the request', async() => {
    const h = harness();
    mock.inspect.mockRejectedValue(new Error('requestDigestMismatch'));
    await expect(h.run({action: 'inspect', link})).rejects.toThrow('requestDigestMismatch');
    expect(mock.inspect).toHaveBeenCalledWith(parameter, requestBytes);
    expect(mock.identity).not.toHaveBeenCalled();
    expect(mock.certify).not.toHaveBeenCalled();
    expect(mock.respond).not.toHaveBeenCalled();
  });

  it('refuses incompatible algorithms before certification', async() => {
    const h = harness();
    mock.inspect.mockResolvedValue({device: [5], label: 'Native browser', verifies: [2]});
    await expect(h.run({action: 'inspect', link})).rejects.toMatchObject({type: 'BLAH_LINK_ALGORITHM'});
    expect(mock.certify).not.toHaveBeenCalled();
  });

  it('requires the joiner to verify the identity key and every live device of this identity', async() => {
    const now = Date.now() / 1000;
    // An ML-DSA-87 identity with an ML-DSA-65 and a P-384 device, and an expired legacy P-256 one.
    const current = keyCodes(encoding(ML_DSA_87_CODE, 2592), [device(5, 1952), device(7, 97), {key: encoding(2, 65), expiresAt: now - 1}]);
    const legacy = keyCodes(encoding(1, 32), [device(7, 97)]);
    for(const [codes, verifies, accepted] of [
      [current, [ML_DSA_87_CODE, 5, 7], true], [current, [1, 2], false], [current, [5, 7], false],
      [legacy, [1, 7], true], [legacy, [5, 7, ML_DSA_87_CODE], false]
    ] as [number[], number[], boolean][]) {
      mock.identity.mockResolvedValue({id: 'alice', domain: 'alice.example.org', codes});
      mock.inspect.mockResolvedValue({device: [5], label: 'Joiner', verifies});
      const inspected = harness().run({action: 'inspect', link});
      if(accepted) await expect(inspected).resolves.toMatchObject({id: 'alice'});
      else await expect(inspected).rejects.toMatchObject({type: 'BLAH_LINK_ALGORITHM'});
    }
    expect(mock.certify).not.toHaveBeenCalled();
  });

  it('refuses a non-holder before certification', async() => {
    const h = harness();
    mock.identity.mockRejectedValue({type: 'BLAH_LINK_APPROVAL_REQUIRED'});
    await expect(h.run({action: 'inspect', link})).rejects.toMatchObject({type: 'BLAH_LINK_APPROVAL_REQUIRED'});
    expect(mock.certify).not.toHaveBeenCalled();
  });

  it('cannot accept after publication fails', async() => {
    const h = harness();
    await h.run({action: 'inspect', link});
    mock.certify.mockRejectedValue(new Error('Profile publication failed: HTTP 503'));
    await expect(h.run({action: 'prepare', transferIdentity: true})).rejects.toThrow('503');
    await expect(h.run({action: 'accept'})).rejects.toMatchObject({type: 'DEVICE_LINK_INVALID'});
    expect(mock.respond).not.toHaveBeenCalled();
    expect(h.invokeApi.mock.calls.map(([method]) => method)).toEqual(['blah.getDeviceLink']);
  });

  it('waits for manual publication of the exact revision before sealing and accepting', async() => {
    const h = harness();
    mock.certify.mockResolvedValue({identity: info, manualPublication: true});
    await h.run({action: 'inspect', link});
    expect(await h.run({action: 'prepare', transferIdentity: true})).toMatchObject({manualPublication: true});
    mock.publication.mockResolvedValueOnce(true);
    await expect(h.run({action: 'accept'})).rejects.toMatchObject({type: 'DEVICE_LINK_PROFILE_STALE'});
    expect(mock.respond).not.toHaveBeenCalled();
    expect(h.invokeApi).toHaveBeenCalledOnce();
    await h.run({action: 'accept'});
    expect(mock.respond).toHaveBeenCalledOnce();
    expect(h.invokeApi.mock.calls[1][0]).toBe('auth.acceptLoginToken');
  });

  it.each([false, true])('passes the transfer choice (%s) through custody after saving the published revision', async(transferIdentity) => {
    const h = harness();
    await prepare(h, transferIdentity);
    await h.run({action: 'accept'});
    const payload = mock.respond.mock.calls[0][1];
    expect(payload).toMatchObject({code: parameter, request: requestBytes, profile: new Uint8Array(profile),
      domain: secret.domain, seed: transferIdentity ? secret.seed : undefined});
    if(transferIdentity) expect(JSON.parse(new TextDecoder().decode(payload.metadata))).toMatchObject({renewal: secret.renewal});
    else expect(payload.metadata).toBeUndefined();
    expect(mock.save).toHaveBeenCalledWith(info, false);
    expect(mock.save.mock.invocationCallOrder[0]).toBeLessThan(mock.respond.mock.invocationCallOrder[0]);
    expect(h.invokeApi.mock.calls[1][2]).toMatchObject({blahDeviceLink: responseBytes});
  });

  it('retries stale host proofs after 1, 2, 4, 8 and 15 seconds, then returns a terminal clear error', async() => {
    const h = harness();
    await prepare(h);
    const times: number[] = [];
    const start = Date.now();
    h.invokeApi.mockImplementation(async() => { times.push(Date.now() - start); throw {type: 'DEVICE_LINK_PROFILE_STALE'}; });
    const accepting = h.run({action: 'accept'});
    const rejected = expect(accepting).rejects.toMatchObject({type: 'DEVICE_LINK_PROFILE_STALE'});
    await vi.advanceTimersByTimeAsync(30000);
    await rejected;
    expect(times).toEqual([0, 1000, 3000, 7000, 15000, 30000]);
    expect(mock.respond).toHaveBeenCalledOnce();
  });

  it('reseals the response when a retry changes the identity-transfer choice', async() => {
    const h = harness();
    await prepare(h, true);
    h.invokeApi.mockRejectedValue({type: 'DEVICE_LINK_PROFILE_STALE'});
    const stale = expect(h.run({action: 'accept'})).rejects.toMatchObject({type: 'DEVICE_LINK_PROFILE_STALE'});
    await vi.advanceTimersByTimeAsync(30000);
    await stale;
    const replacement = new Uint8Array([19, 2]);
    mock.respond.mockResolvedValueOnce(replacement);
    await h.run({action: 'prepare', transferIdentity: false});
    h.invokeApi.mockResolvedValue({_: 'authorization'});
    await h.run({action: 'accept'});
    expect(mock.respond.mock.calls.map(([, input]) => !!input.seed)).toEqual([true, false]);
    expect(h.invokeApi.mock.lastCall![2]).toMatchObject({blahDeviceLink: replacement});
  });

  it.each(['LOGIN_TOKEN_EXPIRED', 'LOGIN_TOKEN_INVALID'])('does not retry terminal %s', async(type) => {
    const h = harness();
    await prepare(h);
    h.invokeApi.mockRejectedValue({type});
    await expect(h.run({action: 'accept'})).rejects.toMatchObject({type});
    await vi.advanceTimersByTimeAsync(30000);
    expect(h.invokeApi).toHaveBeenCalledTimes(2);
  });

  it('cancels a stale-profile retry without sending another acceptance', async() => {
    const h = harness();
    await prepare(h);
    h.invokeApi.mockRejectedValue({type: 'DEVICE_LINK_PROFILE_STALE'});
    const accepting = h.run({action: 'accept'});
    const rejected = expect(accepting).rejects.toMatchObject({type: 'BLAH_LINK_CANCELLED'});
    await vi.waitFor(() => expect(h.invokeApi).toHaveBeenCalledTimes(2));
    await h.run({action: 'cancel'});
    await vi.advanceTimersByTimeAsync(30000);
    await rejected;
    expect(h.invokeApi).toHaveBeenCalledTimes(2);
  });
});
