import {generateKeyPairSync} from 'node:crypto';
import blahBuildDefines, {BLAH_DIEM_WEB_RELEASE, blahDiemRuntimeURL, parseBlahServerConfig, parseBlahBootstrap} from '../../../scripts/blah-config.mjs';

const {publicKey} = generateKeyPairSync('rsa', {modulusLength: 2048});
const rsaPublicKey = publicKey.export({type: 'pkcs1', format: 'pem'});
const dc = (id = 2) => ({
  id,
  rsaPublicKey,
  endpoints: [
    {ip: '192.0.2.1', port: 1521, wsTlsOnly: false},
    {ip: `dc${id}.example.org`, port: 443, wsTlsOnly: true}
  ]
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Blah release configuration', () => {
  it('prefers TLS, converts public RSA keys and supports the full DC byte', () => {
    const config = parseBlahServerConfig({dcs: [dc(255), dc(6)]});
    expect(config.defaultDcId).toBe(255);
    expect(config.dcs.map(({id}: {id: number}) => id)).toEqual([255, 6]);
    expect(config.dcs[0].url).toBe('wss://dc255.example.org/apiws');
    const jwk = publicKey.export({format: 'jwk'});
    expect(config.dcs[0].rsaKey).toEqual({
      modulus: Buffer.from(jwk.n!, 'base64url').toString('hex'),
      exponent: '010001'
    });
  });

  it('supports IPv6 and nonstandard TLS ports', () => {
    const entry = dc();
    entry.endpoints = [{ip: '2001:db8::1', port: 8443, wsTlsOnly: true}];
    expect(parseBlahServerConfig({dcs: [entry]}).dcs[0].url).toBe('wss://[2001:db8::1]:8443/apiws');
  });

  it.each([0, -1, 256, 1.5, NaN, '2'])('rejects invalid DC id %s', (id) => {
    expect(() => parseBlahServerConfig({dcs: [{...dc(), id}]})).toThrow();
  });

  it('rejects empty, duplicate, keyless and non-TLS configurations', () => {
    for(const dcs of [
      [],
      [dc(), dc()],
      [{...dc(), rsaPublicKey: ''}],
      [{...dc(), endpoints: []}],
      [{...dc(), endpoints: [{ip: '192.0.2.1', port: 1521}]}]
    ]) {
      expect(() => parseBlahServerConfig({dcs})).toThrow();
    }
  });

  it.each(['host/path', 'host@evil.example', 'host?x=1', 'host#x', 'host\n'])('rejects endpoint injection: %s', (ip) => {
    expect(() => parseBlahServerConfig({dcs: [{...dc(), endpoints: [{ip, port: 443}]}]})).toThrow();
  });

  it('does not fetch C3 or override Telegram flags in an ordinary build', async() => {
    vi.stubEnv('VITE_BLAH', '');
    vi.stubEnv('BLAH_DIEM_CDN_HOST', '');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    expect(await blahBuildDefines('test', process.cwd())).toEqual({
      __BLAH_DIEM_RUNTIME_URL__: `"https://bd-cdn.blahim.com/bd-web/${BLAH_DIEM_WEB_RELEASE}/diem.js"`,
      __BLAH_WIDGET__: 'false',
      __BLAH_CONFIG__: 'undefined'
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('builds the support widget without built-in credentials or a Blah config', async() => {
    enableBlah();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const defines = await blahBuildDefines('widget', process.cwd());
    for(const key of ['VITE_MTPROTO_HAS_WS', 'VITE_MTPROTO_HAS_HTTP', 'VITE_MTPROTO_AUTO', 'VITE_MTPROTO_HTTP', 'VITE_MTPROTO_HTTP_UPLOAD']) {
      expect(defines).not.toHaveProperty(`import.meta.env.${key}`);
    }
    expect(defines).toMatchObject({
      __BLAH_WIDGET__: 'true',
      __BLAH_CONFIG__: 'undefined',
      'import.meta.env.VITE_API_ID': '""',
      'import.meta.env.VITE_API_HASH': '""',
      'import.meta.env.VITE_PUSH_SERVER_KEY': '""'
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('uses a configured CDN host for the pinned runtime at build time', async() => {
    enableBlah();
    vi.stubEnv('BLAH_SERVER_CONFIG_URL', '');
    vi.stubEnv('BLAH_BOOTSTRAP_FILE', '');
    vi.stubEnv('BLAH_DIEM_CDN_HOST', 'CDN.Example.org');
    const defines = await blahBuildDefines('test', process.cwd());
    expect(JSON.parse(defines.__BLAH_DIEM_RUNTIME_URL__)).toBe(`https://cdn.example.org/bd-web/${BLAH_DIEM_WEB_RELEASE}/diem.js`);
    expect(blahDiemRuntimeURL()).toBe(`https://bd-cdn.blahim.com/bd-web/${BLAH_DIEM_WEB_RELEASE}/diem.js`);
    expect(blahDiemRuntimeURL('')).toBe(blahDiemRuntimeURL());
  });

  it.each([
    'https://cdn.example.org', 'cdn.example.org/path', 'user@cdn.example.org',
    'cdn.example.org:443', 'cdn..example.org', 'cdn.example.org;script-src *', 'cdn.example.org\n'
  ])('rejects invalid CDN hosts during the build: %s', async(host) => {
    vi.stubEnv('BLAH_DIEM_CDN_HOST', host);
    await expect(blahBuildDefines('test', process.cwd())).rejects.toThrow('BLAH_DIEM_CDN_HOST');
  });

  function enableBlah() {
    vi.stubEnv('VITE_BLAH', '1');
    vi.stubEnv('BLAH_API_ID', '123');
    vi.stubEnv('BLAH_API_HASH', 'test-only-not-a-credential');
    vi.stubEnv('BLAH_SERVER_CONFIG_URL', 'https://c3.example.org/api/dcs');
    vi.stubEnv('BLAH_VAPID_PUBLIC_KEY', '');
    vi.stubEnv('BLAH_APP', '');
    vi.stubEnv('BLAH_APP_VERSION', '');
    vi.stubEnv('VITE_BUILD', '');
  }

  it('enables runtime domain discovery when no operator bootstrap is supplied', async() => {
    enableBlah();
    vi.stubEnv('BLAH_SERVER_CONFIG_URL', '');
    vi.stubEnv('BLAH_BOOTSTRAP_FILE', '');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const defines = await blahBuildDefines('test', process.cwd());
    expect(JSON.parse(defines.__BLAH_CONFIG__)).toEqual({discovery: true, defaultDcId: 1, dcs: [], profileHostingDomain: ''});
    expect(fetch).not.toHaveBeenCalled();
    vi.stubEnv('BLAH_APP', 'app.example.org');
    vi.stubEnv('VITE_BUILD', '687');
    expect(JSON.parse((await blahBuildDefines('test', process.cwd())).__BLAH_CONFIG__).application)
      .toEqual({domain: 'app.example.org', version: '687'});
  });

  it('accepts an optional hosting default without changing the CDN pin', async() => {
    enableBlah();
    vi.stubEnv('BLAH_SERVER_CONFIG_URL', '');
    vi.stubEnv('BLAH_BOOTSTRAP_FILE', '');
    vi.stubEnv('BLAH_PROFILE_HOSTING_DOMAIN', ' ID.Example ');
    const defines = await blahBuildDefines('test', process.cwd());
    expect(JSON.parse(defines.__BLAH_CONFIG__).profileHostingDomain).toBe('id.example');
    expect(JSON.parse(defines.__BLAH_DIEM_RUNTIME_URL__)).toBe(`https://bd-cdn.blahim.com/bd-web/${BLAH_DIEM_WEB_RELEASE}/diem.js`);
    vi.stubEnv('BLAH_PROFILE_HOSTING_DOMAIN', 'https://id.example');
    await expect(blahBuildDefines('test', process.cwd())).rejects.toThrow('BLAH_PROFILE_HOSTING_DOMAIN');
  });

  it('requires explicit Blah credentials instead of the inherited Telegram ones', async() => {
    enableBlah();
    vi.stubEnv('BLAH_API_HASH', '');
    await expect(blahBuildDefines('test', process.cwd())).rejects.toThrow('BLAH_API_ID and BLAH_API_HASH');
  });

  it('fails closed on insecure C3 URLs and HTTP errors', async() => {
    enableBlah();
    vi.stubEnv('BLAH_SERVER_CONFIG_URL', 'http://c3.example.org/api/dcs');
    await expect(blahBuildDefines('test', process.cwd())).rejects.toThrow('HTTPS');
    vi.stubEnv('BLAH_SERVER_CONFIG_URL', 'https://c3.example.org/api/dcs');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ok: false, status: 503}));
    await expect(blahBuildDefines('test', process.cwd())).rejects.toThrow('HTTP 503');
  });

  it('embeds the topology without overriding transports or inheriting the Telegram push key', async() => {
    enableBlah();
    const fetch = vi.fn().mockResolvedValue({ok: true, json: async() => ({dcs: [dc(1)],
      home: {domain: 'dc.example.org', identity: 'ab'.repeat(32), generation: '1'}})});
    vi.stubGlobal('fetch', fetch);
    const defines = await blahBuildDefines('test', process.cwd());
    // C3 responses become trust anchors: never allow a redirect to downgrade HTTPS.
    expect(fetch).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({redirect: 'error'}));
    const value = (key: string) => JSON.parse(defines[`import.meta.env.${key}`]);
    expect(JSON.parse(defines.__BLAH_CONFIG__).defaultDcId).toBe(1);
    expect(value('VITE_API_ID')).toBe('123');
    expect(value('VITE_PUSH_SERVER_KEY')).toBe('');
    for(const key of ['VITE_MTPROTO_HAS_WS', 'VITE_MTPROTO_HAS_HTTP', 'VITE_MTPROTO_AUTO', 'VITE_MTPROTO_HTTP', 'VITE_MTPROTO_HTTP_UPLOAD']) {
      expect(defines).not.toHaveProperty(`import.meta.env.${key}`);
    }
  });
});

describe('independent DC bootstrap', () => {
  const home = {domain: 'dc.example.org', identity: 'ab'.repeat(32), generation: '1'};
  it('pins one independent DC1', () => {
    expect(parseBlahBootstrap({dcs: [dc(1)], home}).home).toEqual(home);
  });
  it.each([
    {dcs: [dc(1)]}, {dcs: [dc(2)], home}, {dcs: [dc(1), dc(2)], home},
    {dcs: [dc(1)], home: {...home, identity: ''}},
    {dcs: [dc(1)], home: {...home, generation: '0'}}
  ])('refuses an unbound or ambiguous topology', (value) => {
    expect(() => parseBlahBootstrap(value)).toThrow();
  });
});
