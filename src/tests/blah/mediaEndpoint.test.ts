// @vitest-environment jsdom
import type {BlahConfig} from '@config/blah';
import type {ConnectionType} from '@lib/mtproto/dcConfigurator';

const accounts = vi.hoisted(() => ({data: {} as Record<string, any>}));
vi.mock('@lib/accounts/accountController', () => ({default: {
  shifting: false,
  get: async() => accounts.data,
  update: async(_slot: number, patch: any) => Object.assign(accounts.data, typeof(patch) === 'function' ? patch(accounts.data) : patch)
}}));
vi.mock('@lib/mtproto/transports/websocket', async() => ({default: (await import('@/tests/helpers/fakeConnection')).default}));
vi.mock('@lib/mtproto/transports/controller', () => ({default: {
  setTransportOpened: () => {}, setTransportClosed: () => {}, setTransportValue: () => {}, addEventListener: () => {}
}}));

import '@/lib/crypto/crypto.worker';
import bytesToHex from '@helpers/bytes/bytesToHex';
import {randomBytes} from '@helpers/random';
import apiError from '@/tests/helpers/apiError';

const main = 'wss://dc.example.org/apiws';
const media = 'wss://media.example.org:8443/files/ws?x=1';
const mainHttp = 'https://dc.example.org/apiw1';
const mediaHttp = 'https://media.example.org:8443/apiw1';
const types: ConnectionType[] = ['client', 'download', 'upload'];

function config(mediaUrl?: string, url = main): BlahConfig {
  return {discovery: true, defaultDcId: 1, expiresAt: '9999999999',
    home: {domain: 'dc.example.org', identity: 'ab'.repeat(32), generation: '1'},
    dcs: [{id: 1, url, ...(mediaUrl ? {mediaUrl} : {}), rsaKey: {modulus: '', exponent: ''}}]};
}

async function load(...slots: BlahConfig[]) {
  const {setBlahConfig} = await import('@config/blah');
  slots.forEach((config, i) => setBlahConfig(i + 1, config));
  const {DcConfigurator} = await import('@lib/mtproto/dcConfigurator');
  return (slot = 1) => new DcConfigurator(slot);
}

const urlOf = (transport: unknown) => (transport as {url: string}).url;

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('__BLAH_CONFIG__', {discovery: true, defaultDcId: 1, dcs: []});
  vi.stubEnv('VITE_MTPROTO_HAS_WS', '1');
  vi.stubEnv('VITE_MTPROTO_HAS_HTTP', '1');
  for(const key in accounts.data) delete accounts.data[key];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the address of a connection', () => {
  const addresses = async(configurator: Awaited<ReturnType<typeof load>>, slot = 1) => types.map((type) =>
    (['websocket', 'https'] as const).map((transport) => urlOf(configurator(slot).chooseServer(1, type, transport, false))));

  it('is the media one for downloads and uploads only, over WebSocket and HTTP', async() => {
    expect(await addresses(await load(config(media)))).toEqual([[main, mainHttp], [media, mediaHttp], [media, mediaHttp]]);
  });

  it('is the main one for everything without a media endpoint, and by account', async() => {
    const configurator = await load(config(), config(media));
    expect(await addresses(configurator, 1)).toEqual(types.map(() => [main, mainHttp]));
    expect(await addresses(configurator, 2)).toEqual([[main, mainHttp], [media, mediaHttp], [media, mediaHttp]]);
  });

  it('is the main one for everything without temporary keys: the media address takes no permanent key', async() => {
    const configurator = await load(config(media));
    const {default: Modes} = await import('@config/modes');
    Modes.pfs = false;
    expect(await addresses(configurator)).toEqual(types.map(() => [main, mainHttp]));
  });
});

/** An account signed in over the slot's configuration; `answer` is the server at the address a request goes to. */
async function account(slotConfig: BlahConfig, answer: (method: string, url: string) => Promise<any>, transportType: 'websocket' | 'https' = 'websocket') {
  const configurator = await load(slotConfig);
  const {default: makeAccountApiManager} = await import('@/tests/helpers/accountApiManager');
  const calls: string[] = [];
  const {apiManager} = await makeAccountApiManager(1, {
    dcConfigurator: configurator(),
    transportType,
    rootScope: {premium: false, dispatchEvent: () => {}},
    baseDcId: 1
  });
  delete (apiManager as any).chooseServer;
  const logOut = apiManager.logOut = vi.fn(async() => {}) as any;
  const invalidate = vi.fn();
  (apiManager as any).tempAuthKeys = {'1': {invalidateCurrent: () => { throw new Error('not the client\'s key'); }}, '1-media': {invalidateCurrent: invalidate}};

  const {default: noop} = await import('@helpers/noop');
  const networkers = Object.fromEntries(types.map((type) => {
    const networker = {
      dcId: 1,
      isFileNetworker: type !== 'client',
      transport: (apiManager as any).chooseServer(1, type, transportType, false),
      changeTransport: (transport: any) => { networker.transport = transport; },
      isStopped: () => false,
      attachPromise: noop,
      wrapApiCall: (method: string) => {
        calls.push(`${method} ${urlOf(networker.transport)}`);
        return answer(method, urlOf(networker.transport));
      }
    };
    return [type, networker];
  }));
  (apiManager as any).cachedNetworkers = {[transportType]: Object.fromEntries(types.map((type) => [type, {1: [networkers[type]]}]))};
  (apiManager as any).getNetworker = async(_dcId: number, options: any) =>
    networkers[options?.fileDownload ? 'download' : options?.fileUpload ? 'upload' : 'client'];

  const getFile = () => apiManager.invokeApi('upload.getFile', {} as any, {fileDownload: true});
  const savePart = () => apiManager.invokeApi('upload.saveFilePart', {} as any, {fileUpload: true});
  const urls = () => types.map((type) => urlOf(networkers[type].transport));
  return {apiManager, getFile, savePart, calls, logOut, invalidate, urls, configurator};
}

const unanswered = () => new Promise<never>(() => {});

describe('a media address that cannot be reached', () => {
  const setup = async(...args: Parameters<typeof account>) => {
    const {MEDIA_AWAY, MEDIA_SILENCE} = await import('@lib/blah/mediaEndpoint');
    vi.useFakeTimers();
    return {...await account(...args), MEDIA_AWAY, MEDIA_SILENCE};
  };

  it.each([['websocket', main, media], ['https', mainHttp, mediaHttp]] as const)('is left for the main one after a silence, then tried again (%s)', async(transport, main, media) => {
    const {getFile, savePart, urls, configurator, invalidate, MEDIA_AWAY, MEDIA_SILENCE} = await setup(config(media === mediaHttp ? 'wss://media.example.org:8443/x' : media), unanswered, transport);
    expect(urls()).toEqual([main, media, media]);
    getFile();
    await vi.advanceTimersByTimeAsync(MEDIA_SILENCE / 2);
    savePart();
    await vi.advanceTimersByTimeAsync(MEDIA_SILENCE / 2 - 1);
    expect(urls()).toEqual([main, media, media]);
    await vi.advanceTimersByTimeAsync(1);
    // all of the account's file connections at once, over a key made at the address they go to
    expect(urls()).toEqual([main, main, main]);
    expect(invalidate).toHaveBeenCalled();
    const chosen = () => urlOf(configurator().chooseServer(1, 'upload', transport, false));
    expect(chosen()).toBe(main);

    // the silence of the main address changes nothing, nor how long the media one is left alone
    await vi.advanceTimersByTimeAsync(MEDIA_AWAY - 1);
    expect(chosen()).toBe(main);
    await vi.advanceTimersByTimeAsync(1);
    expect(chosen()).toBe(media);
    expect(urls()).toEqual([main, main, main]);
  });

  it('is kept while it answers, errors too, and while nothing is asked of it', async() => {
    let settle: (() => void)[] = [];
    const {getFile, urls, MEDIA_SILENCE} = await setup(config(media), () => new Promise((resolve, reject) => {
      settle.push(settle.length % 2 ? () => resolve({}) : () => reject(apiError('FILE_ID_INVALID', 400)));
    }));
    for(let i = 0; i < 6; ++i) getFile().catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    const all = settle;
    settle = [];
    for(const answer of all) {
      await vi.advanceTimersByTimeAsync(MEDIA_SILENCE - 1);
      answer();
      await vi.advanceTimersByTimeAsync(0);
    }
    await vi.advanceTimersByTimeAsync(MEDIA_SILENCE * 4);
    expect(urls()).toEqual([main, media, media]);
  });

  it('is kept while the browser is offline', async() => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const {getFile, urls, MEDIA_SILENCE} = await setup(config(media), unanswered);
    getFile();
    await vi.advanceTimersByTimeAsync(MEDIA_SILENCE * 3);
    expect(urls()).toEqual([main, media, media]);
    online.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(MEDIA_SILENCE);
    expect(urls()).toEqual([main, main, main]);
    online.mockRestore();
  });
});

describe('a session refused at the media address', () => {
  // past the pause after which an unhandled 401 signs the account out
  const settled = () => new Promise((resolve) => setTimeout(resolve, 150));
  const refusals = [['AUTH_KEY_UNREGISTERED', 401], ['SESSION_REVOKED', 401], ['AUTH_KEY_DUPLICATED', 406]] as const;

  it.each(refusals)('stands on what the client connection says: %s with the session alive', async(type, code) => {
    const {getFile, savePart, calls, logOut, urls} = await account(config(media), async(_method, url) => {
      if(url === media) throw apiError(type, code);
      return {_: 'ok'};
    });
    // both connections, and requests refused after the first has left
    expect(await Promise.all([getFile(), getFile(), savePart()])).toEqual([{_: 'ok'}, {_: 'ok'}, {_: 'ok'}]);
    await settled();
    expect(logOut).not.toHaveBeenCalled();
    expect(accounts.data).toEqual({});
    expect(urls()).toEqual([main, main, main]);
    expect(calls.filter((call) => call.startsWith('updates.getState'))).toEqual([`updates.getState ${main}`]);
  });

  it.each(refusals)('signs out as before when the client connection is refused too: %s', async(type, code) => {
    const {getFile, logOut, urls} = await account(config(media), async() => { throw apiError(type, code); });
    await expect(getFile()).rejects.toMatchObject({type, code});
    await settled();
    expect(logOut).toHaveBeenCalled();
    expect(urls()).toEqual([main, media, media]);
  });

  it('fails the request alone when files are refused at the main address too, or the client connection says neither', async() => {
    const refused = await account(config(media), async(method) => {
      if(method !== 'updates.getState') throw apiError('AUTH_KEY_UNREGISTERED', 401);
      return {};
    });
    await expect(refused.getFile()).rejects.toMatchObject({type: 'MEDIA_SESSION_REFUSED'});
    expect(refused.calls).toEqual([`upload.getFile ${media}`, `updates.getState ${main}`, `upload.getFile ${main}`]);
    const unknown = await account(config(media), async(method) => {
      throw method === 'updates.getState' ? apiError('CHANNEL_PRIVATE', 400) : apiError('AUTH_KEY_UNREGISTERED', 401);
    });
    await expect(unknown.getFile()).rejects.toMatchObject({type: 'MEDIA_SESSION_REFUSED'});
    await settled();
    expect(refused.logOut).not.toHaveBeenCalled();
    expect(unknown.logOut).not.toHaveBeenCalled();
  });

  it('signs out at once without a media endpoint, and on the client connection with one', async() => {
    const refuse = async() => { throw apiError('AUTH_KEY_UNREGISTERED', 401); };
    const plain = await account(config(), refuse);
    await expect(plain.getFile()).rejects.toMatchObject({code: 401});
    expect(plain.calls).toEqual([`upload.getFile ${main}`]);
    const client = await account(config(media), refuse);
    await expect(client.apiManager.invokeApi('help.getConfig')).rejects.toMatchObject({code: 401});
    expect(client.calls).toEqual([`help.getConfig ${main}`]);
    await settled();
    expect(plain.logOut).toHaveBeenCalled();
    expect(client.logOut).toHaveBeenCalled();
  });
});

describe('an upload lost at the media address', () => {
  const send = async(slotConfig: BlahConfig, type = 'FILE_PARTS_INVALID') => {
    const used: string[] = [];
    const {apiManager} = await account(slotConfig, async() => { throw apiError(type, 400); });
    const networker = await (apiManager as any).getNetworker(1, {});
    networker.wrapApiCall = async(_method: string, params: any) => {
      const {id, parts, name} = params.media.file;
      used.push(`${id} ${parts} ${name}`);
      if(id === 'lost') throw apiError(type, 400);
      return {_: 'updates'};
    };
    const {rememberUpload} = await import('@lib/blah/mediaEndpoint');
    const file = {_: 'inputFile', id: 'lost', parts: 3, name: 'a.bin', md5_checksum: ''} as const;
    const again = vi.fn(async() => ({...file, id: 'again', name: 'other'}));
    const sendMedia = (remembered: boolean) => {
      const input = {...file};
      if(remembered) rememberUpload(input, again);
      return apiManager.invokeApi('messages.sendMedia', {media: {_: 'inputMediaUploadedDocument', file: input}, message: ''} as any);
    };
    return {sendMedia, again, used};
  };

  it.each(['FILE_PARTS_INVALID', 'FILE_ID_INVALID', 'FILE_PART_2_MISSING'])('is made again and the request sent once more: %s', async(type) => {
    const {sendMedia, again, used} = await send(config(media), type);
    await expect(sendMedia(true)).resolves.toEqual({_: 'updates'});
    expect(again).toHaveBeenCalledTimes(1);
    expect(used).toEqual(['lost 3 a.bin', 'again 3 a.bin']);
  });

  it('is made again once only', async() => {
    const {sendMedia, again} = await send(config(media));
    again.mockResolvedValue({_: 'inputFile', id: 'lost', parts: 3, name: '', md5_checksum: ''} as any);
    await expect(sendMedia(true)).rejects.toMatchObject({type: 'FILE_PARTS_INVALID'});
    expect(again).toHaveBeenCalledTimes(1);
  });

  it('fails the request as before for another error, a file this worker did not upload, or a DC without a media address', async() => {
    for(const [slotConfig, type, remembered] of [
      [config(media), 'FILE_REFERENCE_INVALID', true], [config(media), 'FILE_PARTS_INVALID', false], [config(), 'FILE_PARTS_INVALID', true]
    ] as const) {
      const {sendMedia, again} = await send(slotConfig, type);
      await expect(sendMedia(remembered)).rejects.toMatchObject({type});
      expect(again).not.toHaveBeenCalled();
    }
  });
});

describe('the permanent key', () => {
  /** The keys of an account whose DC knows its permanent key; at the media address `bind` answers for the server. */
  async function keys(bind: () => Promise<boolean>) {
    const configurator = await load(config(media));
    const {MTAuthKey} = await import('@lib/mtproto/authKey');
    const {logger} = await import('@lib/logger');
    const {default: makeAccountApiManager} = await import('@/tests/helpers/accountApiManager');
    const permAuthKey = new MTAuthKey(randomBytes(256), randomBytes(8));
    const permHex = bytesToHex(permAuthKey.key);
    Object.assign(accounts.data, {dc1_auth_key: permHex, dc1_server_salt: bytesToHex(randomBytes(8))});
    const auth = vi.fn();
    const handshakes: string[] = [], binds: string[] = [], checks: string[] = [];
    const {apiManager} = await makeAccountApiManager(1, {
      dcConfigurator: configurator(),
      transportType: 'websocket',
      rootScope: {premium: false, dispatchEvent: () => {}},
      createLogger: (prefix: string) => logger(prefix),
      authorizer: {auth, authTemp: async(_dcId: number, _media: boolean, transport: unknown) => {
        handshakes.push(urlOf(transport));
        return {authKey: new MTAuthKey(randomBytes(256), randomBytes(8), 4e9), serverSalt: randomBytes(8)};
      }},
      networkerFactory: {getHelperNetworker: (options: any) => {
        let url: string;
        return {
          changeTransport: (transport: unknown) => { url = urlOf(transport); },
          destroy: () => {},
          bindTempAuthKey: async() => {
            binds.push(url);
            return url === media ? bind() : true;
          },
          wrapApiCall: async() => {
            if(options.authKey === options.permAuthKey) checks.push(url);
            return {_: 'nearestDc'};
          }
        };
      }}
    });
    delete (apiManager as any).chooseServer;
    (apiManager as any).permAuthKeysInUse.set(1, permHex);
    (apiManager as any).baseDcId = 1;
    const tempAuthKeys = (media: boolean) => (apiManager as any).getTempAuthKeys(1, media, permAuthKey);
    return {apiManager, tempAuthKeys, permAuthKey, permHex, auth, handshakes, binds, checks};
  }

  it('binds each temporary key over the address its connections go to', async() => {
    const {tempAuthKeys, handshakes, binds} = await keys(async() => true);
    for(const isMedia of [false, true]) {
      const own = tempAuthKeys(isMedia);
      own.getAuthKey();
      await vi.waitFor(() => expect(own.getAuthKey()).toBeDefined());
    }
    expect(handshakes).toEqual([main, media]);
    expect(binds).toEqual([main, media]);
  });

  it('is checked over the main address and kept when the media one refuses a binding', async() => {
    const {tempAuthKeys, permHex, auth, checks, binds} = await keys(async() => { throw apiError('ENCRYPTED_MESSAGE_INVALID', 400); });
    vi.useFakeTimers();
    tempAuthKeys(true).getAuthKey();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(binds.length).toBeGreaterThan(1);
    expect(checks.length).toBe(binds.length);
    expect(new Set(checks)).toEqual(new Set([main]));
    expect(auth).not.toHaveBeenCalled();
    expect(accounts.data.dc1_auth_key).toBe(permHex);
  });

  it('stays when the media address forgets a temporary key (-404), which alone is made again there', async() => {
    const {tempAuthKeys, permAuthKey, permHex, auth, handshakes, checks} = await keys(async() => true);
    const {makeNetworker} = await import('@/tests/networkerHarness');
    const own = tempAuthKeys(true);
    own.getAuthKey();
    await vi.waitFor(() => expect(own.getAuthKey()).toBeDefined());
    const forgotten = own.getAuthKey();
    const networker = makeNetworker({dcId: 1, permAuthKey, tempAuthKeys: own, isFileDownload: true});
    expect((networker as any).hasAuthKey()).toBe(true);
    await networker.onTransportData(new Uint8Array(new Int32Array([-404]).buffer));
    expect(forgotten.invalid).toBe(true);
    await vi.waitFor(() => expect(own.getAuthKey()).toBeDefined());
    expect(own.getAuthKey()).not.toBe(forgotten);
    expect(handshakes).toEqual([media, media]);
    expect(checks).toEqual([]);
    expect(auth).not.toHaveBeenCalled();
    expect(accounts.data.dc1_auth_key).toBe(permHex);
  });
});
