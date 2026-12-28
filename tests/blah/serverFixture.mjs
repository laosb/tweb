// A throwaway Teleblah DC, or several, behind a TLS edge, and a browser that reaches nothing else. No production services.
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {createWriteStream, openSync} from 'node:fs';
import {request} from 'node:http';
import {createServer} from 'node:https';
import {createServer as tcpServer} from 'node:net';
import {mkdtemp, readFile, writeFile, mkdir, rename, rm} from 'node:fs/promises';
import {spawn, execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {Readable} from 'node:stream';
import assert from 'node:assert/strict';
import {loadEnv} from 'vite';
import {blahDiemRuntimeURL} from '../../scripts/blah-config.mjs';
import {localDiemRuntime} from './localRuntime.mjs';
import {saveAndVerifyWords} from './recoveryWords.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(repo + '/package.json');

export const origin = 'https://blah-server-test.blahim.com';
export const testHttp = process.env.BLAH_TEST_HTTP_ONLY === '1';
export const appURL = origin + '/?debug=1&noServiceWorker=1&a11y=1' + (testHttp ? '&http=1' : '');

export const freePort = async() => {
  const s = tcpServer();
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const p = s.address().port;
  await new Promise(r => s.close(r));
  return p;
};

export const stopServer = async server => {
  if(server.exitCode !== null || server.signalCode !== null) return;
  server.kill('SIGTERM');
  const stopTimer = setTimeout(() => server.kill('SIGKILL'), 5000);
  if(server.exitCode === null && server.signalCode === null) await once(server, 'exit');
  clearTimeout(stopTimer);
};

/**
 * `domains`: the DCs, the first one hosting profiles at id.example. `profileDomains`: others whose profiles the edge
 * serves. `mtprotoHosts`: further host names the browser may dial.
 *
 * MTProto goes from the edge through `routeHttp(req, res)` and `routeSocket(req, socket, head)`, which see the requests
 * to `/apiw1` and every WebSocket.
 */
export async function serverFixture({domains, profileDomains = [], mtprotoHosts = [], serverArgs = () => []}) {
  const tele = process.env.BLAH_SERVER_REPO;
  if(!tele) throw new Error('Set BLAH_SERVER_REPO to a Teleblah checkout with a built debug server.');
  const diemRuntimeURL = blahDiemRuntimeURL(loadEnv('blah', repo, '').BLAH_DIEM_CDN_HOST);
  const localRuntime = await localDiemRuntime(diemRuntimeURL);
  const setupKey = randomBytes(32).toString('hex');
  const {chromium} = require('@playwright/test');
  const proxy = require('http-proxy').createProxyServer({ws: true});
  const dir = await mkdtemp(process.env.TMPDIR ? process.env.TMPDIR + '/tweb-e2e-' : '/tmp/tweb-e2e-');
  const log = createWriteStream(dir + '/server.log');
  const diagnostics = [];
  const dcs = {};
  let browser, edge, tlsPort;
  profileDomains = [...domains, ...profileDomains];

  async function publishProfile(domain, bytes) {
    assert(profileDomains.includes(domain) || /^[a-z0-9-]+\.id\.example$/.test(domain));
    // Teleblah's test transport reads <domain>.cbor; replace atomically like its e2e publisher.
    const file = dir + '/profiles/' + domain + '.cbor';
    await writeFile(file + '.tmp', bytes);
    await rename(file + '.tmp', file);
  }

  /** Starts the DC of `domain`, or starts it again on the same ports and data. */
  function startDC(domain) {
    const dc = dcs[domain];
    const server = spawn(process.env.BLAH_SERVER_BIN || tele + '/.build/debug/BlahMTProtoServer', ['--port', String(dc.port), '--web-port', String(dc.web),
      '--bidcom-listen-port', String(dc.bidcom), '--data-dir', dir + '/' + domain,
      '--data-db', dir + '/' + domain + '-data.sqlite', '--auth-db', dir + '/' + domain + '-auth.sqlite',
      '--jobs-db', dir + '/' + domain + '-jobs.sqlite', '--federation-domain', domain,
      // Transport keys survive a restart, as in a `--data-dir` deployment.
      '--db', dir + '/' + domain + '-sessions.sqlite',
      '--setup-key', setupKey,
      '--real-ip-header', 'X-Real-IP', '--real-ip-header-required', 'true',
      '--test-profile-directory', dir + '/profiles', ...serverArgs(domain, dir)], {
      cwd: tele, stdio: ['ignore', 'ignore', 'pipe'],
      env: {...process.env, ...(domain === domains[0] ? {BLAH_PROFILE_HOSTING_CONFIG: dir + '/hosting.json'} : {})}
    });
    server.stderr.pipe(log, {end: false});
    return dc.child = server;
  }

  const readBody = async(req) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return Buffer.concat(chunks);
  };

  async function serve(req, res, routeHttp) {
    try {
      // Host routing also reaches the SharedWorker, unlike Playwright page routes.
      const runtime = localRuntime.get(`https://${req.headers.host}${req.url}`);
      if(runtime) {
        res.writeHead(200, {...runtime.headers, 'Content-Type': runtime.contentType});
        res.end(runtime.body);
        return;
      }
      const path = new URL(req.url, 'https://localhost').pathname;
      if(['POST', 'OPTIONS'].includes(req.method) && /^\/apiw?1?(?:_test)?$/.test(path)) {
        req.headers['x-real-ip'] = req.socket.remoteAddress;
        routeHttp(req, res);
        return;
      }
      const host = new URL('https://' + req.headers.host).hostname;
      if(req.method === 'PUT' && ['/publish', '/publish/bob', '/publish/carol'].includes(path)) {
        await publishProfile((path.split('/')[2] || 'alice') + '.example.org', await readBody(req));
        res.end('ok');
        return;
      }
      if(dcs[host]) {
        const target = 'http://127.0.0.1:' + dcs[host].web;
        if(req.method === 'POST' && path === '/api/v1/renewal') {
          const body = await readBody(req);
          req.fixtureProfile = {host, body: Buffer.from(JSON.parse(body).profile, 'base64')};
          proxy.web(req, res, {target, buffer: Readable.from([body]), selfHandleResponse: true});
        } else if(req.method === 'PUT' && path === '/.well-known/diem/profile.cbor') {
          // The operator's revision is published at the DC apex; mirror it for the test transport.
          const body = await readBody(req);
          req.fixtureProfile = {host, body};
          proxy.web(req, res, {target, buffer: Readable.from([body]), selfHandleResponse: true});
        } else proxy.web(req, res, {target});
        return;
      }
      // Profile hosting for fetches from the shared worker, which page routes do not intercept.
      if(host === 'id.example' || host.endsWith('.id.example')) {
        const target = 'http://127.0.0.1:' + dcs[domains[0]].web;
        if(req.method === 'PUT') {
          const body = await readBody(req);
          req.fixtureProfile = {host, body};
          proxy.web(req, res, {target, buffer: Readable.from([body]), selfHandleResponse: true});
          return;
        }
        proxy.web(req, res, {target});
        return;
      }
      if(req.method === 'GET' && path === '/.well-known/blah/profile.cbor' && profileDomains.includes(host)) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Content-Type', 'application/cbor');
        res.setHeader('Cache-Control', 'no-store');
        res.end(await readFile(dir + '/profiles/' + host + '.cbor'));
        return;
      }
      const relative = path === '/' ? 'index.html' : path.slice(1);
      if(relative.includes('..')) {
        res.writeHead(400);
        res.end();
        return;
      }
      let body;
      try {
        body = await readFile(repo + '/dist/' + relative);
      } catch{
        body = await readFile(repo + '/public/' + relative);
      }
      const mime = {
        js: 'text/javascript',
        css: 'text/css',
        wasm: 'application/wasm',
        html: 'text/html',
        json: 'application/json',
        svg: 'image/svg+xml',
        woff2: 'font/woff2',
        webmanifest: 'application/manifest+json'
      };
      res.setHeader('Content-Type', mime[relative.split('.').at(-1)] || 'application/octet-stream');
      res.end(body);
    } catch(error) {
      if(error.code !== 'ENOENT') console.error('Edge request failed', req.method, req.url, error);
      res.writeHead(404);
      res.end();
    }
  }

  /** Starts the DCs, the edge and the browser, and builds dist/ unless BLAH_TEST_SKIP_BUILD=1. */
  async function start({routeHttp, routeSocket}) {
    await mkdir(dir + '/profiles');
    await writeFile(dir + '/hosting.json', JSON.stringify({domain: 'id.example',
      database: dir + '/hosting.sqlite', maxUpdatesPerIdentityPerHour: 100,
      proofOfWork: {baseBits: 8, bitsPerShorterCharacter: 0, referenceLength: 0}}));
    for(const domain of domains) {
      dcs[domain] = {port: await freePort(), web: await freePort(), bidcom: await freePort()};
      startDC(domain);
    }
    await new Promise(r => setTimeout(r, 2000));
    if(domains.some((domain) => dcs[domain].child.exitCode !== null)) throw Error('Server exited: ' + await readFile(dir + '/server.log', 'utf8'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', dir + '/tls.key', '-out', dir + '/tls.crt', '-days', '1', '-subj', '/CN=localhost'], {
      stdio: 'ignore'
    });
    edge = createServer({
      key: await readFile(dir + '/tls.key'),
      cert: await readFile(dir + '/tls.crt')
    }, (req, res) => serve(req, res, routeHttp));
    edge.on('secureConnection', (socket) => socket.on('error', (error) => {
      if(error.code !== 'ECONNRESET') diagnostics.push('TLS socket: ' + error.message);
    }));
    edge.on('upgrade', (req, socket, head) => {
      req.headers['x-real-ip'] = req.socket.remoteAddress;
      routeSocket(req, socket, head);
    });
    proxy.on('proxyRes', async(response, request, result) => {
      if(!request.fixtureProfile) return;
      const body = await readBody(response);
      if([200, 204].includes(response.statusCode)) await publishProfile(request.fixtureProfile.host, request.fixtureProfile.body);
      result.writeHead(response.statusCode, response.headers);
      result.end(body);
    });
    proxy.on('error', (error) => console.error('Proxy error: ' + error.message));
    edge.listen(0, '127.0.0.1');
    await once(edge, 'listening');
    tlsPort = edge.address().port;
    if(process.env.BLAH_TEST_SKIP_BUILD !== '1') execFileSync(repo + '/node_modules/.bin/vite', ['build', '--mode', 'blah'], {
      cwd: repo,
      env: {
        ...process.env,
        BLAH_BOOTSTRAP_FILE: '',
        BLAH_SERVER_CONFIG_URL: '',
        BLAH_PROFILE_HOSTING_DOMAIN: 'id.example',
        BLAH_API_ID: '12345',
        BLAH_API_HASH: '0123456789abcdef0123456789abcdef'
      },
      stdio: ['ignore', openSync(dir + '/build.log', 'w'), openSync(dir + '/build-errors.log', 'w')]
    });
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.BLAH_BROWSER_EXECUTABLE,
      // SharedWorker requests do not inherit a Playwright context's ignoreHTTPSErrors.
      args: ['--no-sandbox', '--ignore-certificate-errors',
        // Keep the page and worker on an allowed CDN origin while serving everything locally.
        '--host-resolver-rules=' + [new URL(origin).hostname, ...mtprotoHosts, ...profileDomains, 'id.example', '*.id.example'].map(host => `MAP ${host} 127.0.0.1:${tlsPort}`).join(',') +
          (localRuntime.size ? `,MAP ${new URL(diemRuntimeURL).hostname} 127.0.0.1:${tlsPort}` : '')]
    });
  }

  /** A page of a fresh context, its errors going to `diagnostics`. */
  async function openPage(options = {}) {
    const context = await browser.newContext({ignoreHTTPSErrors: true, ...options});
    context.setDefaultTimeout(30000);
    context.setDefaultNavigationTimeout(60000);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', e => diagnostics.push(e.message));
    page.on('console', m => {
      if(m.type() === 'error') {
        diagnostics.push(m.text().slice(0, 350));
        void Promise.all(m.args().map((arg) => arg.evaluate((value) => value && typeof value === 'object' ?
          {type: value.type, message: value.message, cause: value.cause && {type: value.cause.type, message: value.cause.message}} : undefined).catch(() => undefined)))
          .then((details) => console.error('Browser error details: ' + JSON.stringify(details.filter(Boolean))));
      }
    });
    await page.goto(appURL);
    return page;
  }

  /** Installs the DC as its setup page does, with `page` signing. Its clients dial `host` with `path`. */
  async function setupDC(domain, page, {host, path}) {
    async function post(path, body) {
      const response = await fetch(`http://127.0.0.1:${dcs[domain].web}${path}`, {method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + setupKey}, body: JSON.stringify(body)});
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    }
    let context = await post('/setup/context', {});
    context = await post('/setup/endpoints', {
      endpoints: context.endpoints.map((endpoint) => endpoint.transport === 'webSocket' ?
        {...endpoint, host, port: tlsPort, path, tls: true} : endpoint),
      bidcomEndpoints: context.bidcomEndpoints
    });
    const signed = await page.evaluate(async({context, runtimeURL}) => {
      const client = await (await import(runtimeURL)).createDiem();
      const seed = client.seeds.generate();
      try {
        return {...await client.dcSetup({data: Uint8Array.from(atob(context.data), (char) => char.charCodeAt(0)),
          seed: seed.entropy, device: await client.deviceKeys.generate(), now: context.now}), words: seed.words};
      } finally { seed.entropy.fill(0); }
    }, {context, runtimeURL: diemRuntimeURL});
    const {setupCode} = await post('/setup/complete', {profile: Buffer.from(signed.profile).toString('base64'), name: 'Fixture DC'});
    await publishProfile(domain, Buffer.from(signed.profile));
    return {...signed, setupCode};
  }

  /** Signs what the DC now advertises and publishes it, as /setup does, whose own page the runtime's CDN refuses here. */
  async function renewDC(domain, page, words) {
    const web = 'http://127.0.0.1:' + dcs[domain].web;
    const context = await (await fetch(web + '/api/v1/renewal')).json();
    const profile = Buffer.from(await page.evaluate(async({context, words, runtimeURL}) => {
      const client = await (await import(runtimeURL)).createDiem();
      const decode = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
      const {profile} = await client.dcSetup({data: decode(context.data), profile: decode(context.profile), now: context.now,
        seed: await client.seeds.restore(words.join(' ')), device: await client.deviceKeys.generate(),
        removeDevices: context.devices.filter((id) => !context.bound.includes(id)).map(decode), mediaEndpoints: context.mediaEndpoints});
      return [...profile];
    }, {context, words, runtimeURL: diemRuntimeURL}));
    // fetch() cannot name another host than it dials.
    const put = request(web + '/.well-known/diem/profile.cbor', {method: 'PUT', headers: {'Host': domain, 'Content-Type': 'application/cbor'}});
    put.end(profile);
    const [response] = await once(put, 'response');
    assert([200, 204].includes(response.statusCode), `${response.statusCode} ${await readBody(response)}`);
    await publishProfile(domain, profile);
  }

  /** What the browser held when a check failed. */
  async function reportFailure() {
    console.error('Browser diagnostics: ' + diagnostics.join('\n'));
    let shots = 0;
    for(const context of browser?.contexts() || []) for(const page of context.pages()) {
      console.error('Page ' + page.url() + '\n' + await page.locator('body').innerText().catch(() => 'Unavailable'));
      console.error('Public slot state: ' + JSON.stringify(await page.evaluate(async() => {
        const request = indexedDB.open('blah-device-custody-v1');
        const db = await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
        try {
          return await new Promise((resolve) => {
            const tx = db.transaction('vault'); const store = tx.objectStore('vault');
            const keys = store.getAllKeys(); const values = store.getAll();
            tx.oncomplete = () => resolve(keys.result.flatMap((key, i) => /^(home:|slot:|reset-slot:|account-)/.test(String(key)) ? [[key, values.result[i]]] : []));
          });
        } finally { db.close(); }
      }).catch(() => [])));
      await page.screenshot({path: `${dir}/failure${shots++ || ''}.png`}).catch(() => {});
    }
  }

  async function close() {
    await browser?.close(); proxy.close(); edge?.closeAllConnections(); if(edge) edge.close();
    await Promise.all(Object.values(dcs).map((dc) => dc.child).filter(Boolean).map(stopServer));
    log.end();
    if(process.env.BLAH_TEST_KEEP_OUTPUT === '1') console.log('Fixture output: ' + dir);
    else await rm(dir, {recursive: true, force: true});
  }

  return {dir, dcs, diagnostics, diemRuntimeURL, proxy, start, startDC, openPage, setupDC, renewDC, publishProfile, reportFailure, close,
    get browser() { return browser; }, get tlsPort() { return tlsPort; }};
}

/** Creates `name`.id.example on the DC of `domain` through the app's own pages and returns its recovery words. */
export async function createAccount(page, {domain = 'dc.example.org', name, firstName}) {
  await page.getByRole('textbox', {name: 'DC domain', exact: true}).fill(domain);
  await page.getByRole('button', {name: 'Connect to Blah', exact: true}).click();
  await page.getByRole('button', {name: 'Create Account', exact: true}).click();
  await page.getByLabel('Profile address').selectOption('hosted');
  await page.getByRole('textbox', {name: 'Hosting domain', exact: true}).fill('id.example');
  await page.getByRole('textbox', {name: 'Name', exact: true}).fill(name);
  await page.getByRole('button', {name: 'Continue', exact: true}).click();
  const words = await saveAndVerifyWords(page);
  await page.getByRole('button', {name: 'Claim and publish', exact: true}).click();
  await page.getByRole('textbox', {name: /first name/i}).fill(firstName);
  await page.getByRole('button', {name: 'Start Messaging', exact: true}).click();
  await page.locator('#page-chats').waitFor();
  return words;
}
