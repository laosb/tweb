import type {ProfileInfo} from '@blahdiem/diem';
import {blahApplication} from '../../../scripts/blah-config.mjs';

const mocks = vi.hoisted(() => ({
  verify: vi.fn(),
  wirePair: vi.fn(),
  fetch: vi.fn(),
  blah: {defaultDcId: 1, dcs: [], application: {domain: 'app.example.org', version: '687'}} as any,
  app: {id: 123, hash: 'compiled'}
}));
vi.mock('@lib/blah/runtime', () => ({diemClient: async() => ({verifyProfile: mocks.verify, applicationWirePair: mocks.wirePair}), verifySignature: vi.fn()}));
vi.mock('@lib/blah/profile', () => ({fetchProfile: mocks.fetch}));
vi.mock('@config/blah', () => ({default: mocks.blah}));
vi.mock('@config/app', () => ({default: mocks.app}));

const identity = (bytes: number[]) => bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('');
const profile: ProfileInfo = {
  id: identity(Array.from({length: 32}, (_, i) => i)), kind: 'application', generation: '1', revision: '1',
  notBefore: '1', expiresAt: '2', lapsed: false, domains: ['app.example.org'], home: null,
  application: {name: 'App', downloadURL: null, bot: null, oauth: null, push: null, versions: null}, recommendedTraits: null, identityKey: []
};

async function load() {
  vi.resetModules();
  return import('@lib/blah/application');
}

beforeEach(() => {
  mocks.app.id = 123;
  mocks.app.hash = 'compiled';
  mocks.blah.application = {domain: 'app.example.org', version: '687'};
  mocks.fetch.mockReset().mockResolvedValue(new Uint8Array([1]));
  mocks.verify.mockReset().mockResolvedValue(profile);
  mocks.wirePair.mockReset().mockReturnValue({apiID: 1_705_667_788, apiHash: 'b99b5108426a9bfdbcf8dda934047b31'});
});

describe('Blah application wire pair', () => {
  it('resolves the verified profile once and rewrites login pairs built before it', async() => {
    const {resolveBlahApplication, blahApplicationResolved, withApplicationPair} = await load();
    expect(blahApplicationResolved()).toBe(false);
    const login = {api_id: 123, api_hash: 'compiled', phone_number: 'x'};
    await Promise.all([resolveBlahApplication(), resolveBlahApplication()]);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).toHaveBeenCalledWith('app.example.org');
    expect(mocks.wirePair).toHaveBeenCalledWith(profile);
    expect(blahApplicationResolved()).toBe(true);
    expect(mocks.app).toEqual({id: 1_705_667_788, hash: 'b99b5108426a9bfdbcf8dda934047b31'});
    expect(withApplicationPair(login)).toEqual({api_id: 1_705_667_788, api_hash: 'b99b5108426a9bfdbcf8dda934047b31', phone_number: 'x'});
    expect(withApplicationPair({api_id: 5, api_hash: 'other'})).toEqual({api_id: 5, api_hash: 'other'});
  });

  it.each([
    ['another kind', {...profile, kind: 'user'}],
    ['a lapsed profile', {...profile, lapsed: true}],
    ['another domain', {...profile, domains: ['other.example.org']}]
  ])('keeps the compiled pair for %s', async(_, info) => {
    mocks.verify.mockResolvedValue(info);
    const {resolveBlahApplication, blahApplicationResolved} = await load();
    await resolveBlahApplication();
    expect(blahApplicationResolved()).toBe(true);
    expect(mocks.app).toEqual({id: 123, hash: 'compiled'});
  });

  it('keeps the compiled pair when the runtime has no wire pair derivation', async() => {
    mocks.wirePair.mockImplementation(() => { throw new TypeError('applicationWirePair is not a function'); });
    const {resolveBlahApplication, blahApplicationResolved} = await load();
    await resolveBlahApplication();
    expect(blahApplicationResolved()).toBe(true);
    expect(mocks.app).toEqual({id: 123, hash: 'compiled'});
  });

  it('keeps the compiled pair when the profile is missing or the runtime rejects it', async() => {
    mocks.fetch.mockResolvedValueOnce(undefined);
    let module = await load();
    await module.resolveBlahApplication();
    mocks.verify.mockRejectedValueOnce(new Error('unknown profile kind'));
    module = await load();
    await module.resolveBlahApplication();
    expect(mocks.app).toEqual({id: 123, hash: 'compiled'});
  });

  it('needs no resolution without a configured domain', async() => {
    mocks.blah.application = {version: '1'};
    const {blahApplicationResolved} = await load();
    expect(blahApplicationResolved()).toBe(true);
  });
});

describe('Blah initConnection params', () => {
  it('announces the domain and version', async() => {
    const {blahInitConnectionParams} = await load();
    expect(blahInitConnectionParams()).toEqual({_: 'jsonObject', value: [
      {_: 'jsonObjectValue', key: 'blah_app', value: {_: 'jsonString', value: 'app.example.org'}},
      {_: 'jsonObjectValue', key: 'blah_app_version', value: {_: 'jsonNumber', value: 687}}
    ]});
  });

  it('sends versions beyond double precision as decimal strings', async() => {
    mocks.blah.application = {version: '9223372036854775807'};
    const {blahInitConnectionParams} = await load();
    expect(blahInitConnectionParams()).toEqual({_: 'jsonObject', value: [
      {_: 'jsonObjectValue', key: 'blah_app_version', value: {_: 'jsonString', value: '9223372036854775807'}}
    ]});
  });

  it('maps the outdated-app error', async() => {
    const {applicationErrorKey} = await load();
    expect(applicationErrorKey({type: 'UPDATE_APP_TO_LOGIN'})).toBe('BlahUpdateAppToLogin');
    expect(applicationErrorKey({type: 'API_ID_INVALID'})).toBeUndefined();
  });
});

describe('Blah application build configuration', () => {
  it('reads the domain and defaults the version to the build number', () => {
    expect(blahApplication({BLAH_APP: ' App.Example.org ', VITE_BUILD: '687'})).toEqual({domain: 'app.example.org', version: '687'});
    expect(blahApplication({BLAH_APP_VERSION: '-9223372036854775808', VITE_BUILD: '687'})).toEqual({version: '-9223372036854775808'});
    expect(blahApplication({})).toBeUndefined();
  });

  it.each([
    [{BLAH_APP: 'https://app.example.org'}, 'BLAH_APP'],
    [{BLAH_APP_VERSION: '9223372036854775808'}, 'BLAH_APP_VERSION'],
    [{BLAH_APP_VERSION: '1.5'}, 'BLAH_APP_VERSION'],
    [{BLAH_APP_VERSION: '007'}, 'BLAH_APP_VERSION']
  ])('rejects %o', (env, message) => {
    expect(() => blahApplication(env)).toThrow(message);
  });
});
