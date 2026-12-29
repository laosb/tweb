// Real tweb -> TLS edge -> a throwaway Teleblah DC and its media satellite, their files in an S3 bucket. No production
// services. Run as test-blah-server.mjs, with BLAH_SATELLITE_BIN and the bucket's BLAH_S3_* settings too.
import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createWriteStream} from 'node:fs';
import {readFile, writeFile} from 'node:fs/promises';
import {basename} from 'node:path';
import {expect} from '@playwright/test';
import {appURL, createAccount, freePort, origin, serverFixture, stopServer, testHttp} from '../tests/blah/serverFixture.mjs';
import {enterWords, logoutAndCheck} from '../tests/blah/identityIntegration.mjs';
import {linkRelay, mediaEdge} from '../tests/blah/mediaEdge.mjs';

const satelliteBin = process.env.BLAH_SATELLITE_BIN;
const s3 = Object.fromEntries(['ENDPOINT', 'REGION', 'BUCKET', 'ACCESS_KEY', 'SECRET_KEY'].map((name) => [name, process.env['BLAH_S3_' + name]]));
if(!satelliteBin || Object.values(s3).some((value) => !value)) throw new Error('Set BLAH_SATELLITE_BIN, BLAH_S3_ENDPOINT, _REGION, _BUCKET, _ACCESS_KEY and _SECRET_KEY.');

const domain = 'dc.example.org', admin = 'https://' + domain;
const mediaHost = 'media-server-test.blahim.com', mediaPath = '/media/ws?route=home';
const MB = 1 << 20;
const linkPort = await freePort(), satellitePort = await freePort();
const fixture = await serverFixture({domains: [domain], mtprotoHosts: [mediaHost], serverArgs: (_domain, dir) => [
  '--media-link-listen-host', '127.0.0.1', '--media-link-listen-port', String(linkPort),
  // Anything but files under a file connection's key is refused, at the main address as well.
  '--enforce-media-keys', 'true',
  '--s3-endpoint', s3.ENDPOINT, '--s3-region', s3.REGION, '--s3-bucket', s3.BUCKET,
  '--s3-access-key', s3.ACCESS_KEY, '--s3-secret-key', s3.SECRET_KEY,
  '--file-object-prefix', `tweb-media-e2e/${basename(dir)}/`
]});
const {dir, dcs, diagnostics} = fixture;
const link = await linkRelay(linkPort);
const results = [];
const alice = {name: 'alice'}, bob = {name: 'bob'};
let edge, satellite;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, timeout = 60_000) {
  for(const end = Date.now() + timeout; ;) {
    const value = await check();
    if(value) return value;
    if(Date.now() > end) throw new Error(`Timed out after ${timeout / 1000} s: ${what}`);
    await wait(200);
  }
}
const log = (text) => console.log(`${new Date().toISOString().slice(11, 23)} ${text}`);

// The operator's side.

async function startSatellite() {
  satellite = spawn(satelliteBin, ['run', '--config', dir + '/satellite.json'], {stdio: ['ignore', 'pipe', 'pipe']});
  const out = createWriteStream(dir + '/satellite.log', {flags: 'a'});
  satellite.stdout.pipe(out, {end: false});
  satellite.stderr.pipe(out, {end: false});
  await until('the edge finds the satellite healthy', () => edge.media.healthy);
}
async function killSatellite() {
  satellite.kill('SIGKILL');
  if(satellite.signalCode === null) await once(satellite, 'exit');
}

/** `root` signs in at /admin, approving it in tweb. */
async function openAdmin(root) {
  const context = await fixture.browser.newContext({ignoreHTTPSErrors: true});
  const page = await context.newPage();
  await page.goto(admin + '/admin');
  await page.getByLabel('Username or Blah Number').fill(root.username);
  await page.getByRole('button', {name: 'Continue', exact: true}).click();
  const number = (await page.locator('#number').textContent()).trim();
  await root.page.evaluate(async({domain, number}) => {
    const {apiManager} = window.rootScope.managers;
    const {users} = await apiManager.invokeApi('contacts.resolveUsername', {username: domain});
    const service = users.find((user) => +user.id === 777000);
    const peer = {_: 'inputPeerUser', user_id: service.id, access_hash: service.access_hash};
    const history = await apiManager.invokeApi('messages.getHistory', {peer, offset_id: 0, offset_date: 0, add_offset: 0, limit: 10, max_id: 0, min_id: 0, hash: 0});
    const message = history.messages.find((message) => message.message?.includes('Select the number'));
    const button = message.reply_markup.rows.flatMap((row) => row.buttons).find((button) => button.text === number);
    await apiManager.invokeApi('messages.getBotCallbackAnswer', {peer, msg_id: message.id, data: button.data ?? button.type?.data});
  }, {domain, number});
  await page.getByRole('heading', {name: 'Applications', exact: true}).waitFor();
  return page;
}

async function pairSatellite(page) {
  const publicKey = execFileSync(satelliteBin, ['keygen', '--out', dir + '/satellite.key']).toString().trim();
  await page.goto(admin + '/admin/media-satellites');
  await page.locator('[name=name]').fill('Fixture satellite');
  await page.locator('[name=publicKey]').fill(publicKey);
  await page.getByRole('button', {name: 'Pair', exact: true}).click();
  const satelliteID = Number(/paired as number (\d+)/.exec(await page.locator('body').innerText())[1]);
  const {pkcs1Pem} = JSON.parse(await readFile(`${dir}/${domain}/blah-rsa-key.json`, 'utf8'));
  await writeFile(dir + '/dc-public.pem', pkcs1Pem);
  await writeFile(dir + '/satellite.json', JSON.stringify({
    listen: {host: '127.0.0.1', port: satellitePort, clientIP: {webSocketHeader: 'X-Real-IP', webSocketHeaderRequired: true}},
    main: {host: '127.0.0.1', port: link.port, rsaPublicKeyPath: 'dc-public.pem'},
    satelliteID, signingKeyPath: 'satellite.key', logLevel: 'debug',
    s3: {endpoint: s3.ENDPOINT, region: s3.REGION, bucket: s3.BUCKET, accessKey: s3.ACCESS_KEY, secretKey: s3.SECRET_KEY}
  }), {mode: 0o600});
}

/** Stages the DC's media endpoints in /admin, then signs and publishes its profile. */
async function publishMedia(page, words, endpoints) {
  await page.goto(admin + '/admin/settings/federation');
  await page.locator('[name=mediaEndpoints]').fill(JSON.stringify(endpoints));
  await page.getByRole('button', {name: 'Save configuration', exact: true}).click();
  await page.waitForLoadState();
  await fixture.renewDC(domain, alice.page, words);
}

// The users' side.

const loaded = (page) => page.locator('#page-chats').waitFor();
/** Learns `other`'s id and access hash. */
const meet = (user, other) => user.page.evaluate(async(name) =>
  +(await window.rootScope.managers.appUsersManager.resolveUserByUsername(name)).id, other.username);
async function reload(user) {
  await user.page.reload();
  await loaded(user.page);
  await meet(user, user === alice ? bob : alice);
}

/** The session as the browser keeps it and as the DC sees it: the same after a scenario, or the user was signed out. */
const session = (page) => page.evaluate(async() => {
  const {userId, date_created: date, dc1_auth_key: key} = JSON.parse(localStorage.getItem('account1'));
  const {authorizations} = await window.rootScope.managers.apiManager.invokeApi('account.getAuthorizations');
  return {userId, date, key: !!key && key.slice(0, 16), created: authorizations.find((entry) => entry.pFlags.current).date_created};
});

/** Random bytes made in the page, or a picture, as a File kept there; returns their SHA-256. */
const makeFile = (page, name, size) => page.evaluate(async({name, size}) => {
  const hex = async(bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  let blob;
  if(name.endsWith('.jpg')) {
    const canvas = new OffscreenCanvas(1280, 960), context = canvas.getContext('2d');
    for(let i = 0; i < 4000; ++i) {
      context.fillStyle = `hsl(${Math.random() * 360} 80% 50%)`;
      context.fillRect(Math.random() * 1280, Math.random() * 960, 40, 40);
    }
    blob = await canvas.convertToBlob({type: 'image/jpeg', quality: .85});
  } else {
    const key = await crypto.subtle.generateKey({name: 'AES-CTR', length: 128}, false, ['encrypt']);
    blob = new Blob([await crypto.subtle.encrypt({name: 'AES-CTR', counter: new Uint8Array(16), length: 64}, key, new Uint8Array(size))]);
  }
  const file = new File([blob], name, {type: name.endsWith('.jpg') ? 'image/jpeg' : 'application/octet-stream'});
  (window.fixtureFiles ??= {})[name] = file;
  return {name, size: file.size, hash: await hex(await file.arrayBuffer())};
}, {name, size});

const openChat = async(user, peer) => {
  await user.page.evaluate((peerId) => window.appImManager.setInnerPeer({peerId}), peer.id);
  await expect.poll(() => user.page.evaluate(() => window.appImManager.chat?.peerId)).toBe(peer.id);
};

/** Through the app's sending code, as the attach popup calls it. */
const send = (user, peer, {name}) => user.page.evaluate(({peerId, name}) => {
  void window.rootScope.managers.appMessagesManager.sendFile({peerId, file: window.fixtureFiles[name], isMedia: name.endsWith('.jpg') || undefined,
    ...(name.endsWith('.jpg') ? {width: 1280, height: 960} : {})});
}, {peerId: peer.id, name});

/** Through the attach menu itself. */
async function attach(user, item, {name}) {
  const {page} = user;
  const bytes = await page.evaluate(async(name) => {
    let text = '';
    for(const byte of new Uint8Array(await window.fixtureFiles[name].arrayBuffer())) text += String.fromCharCode(byte);
    return btoa(text);
  }, name);
  await page.locator('.chat.active .attach-file').first().click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.btn-menu-item', {hasText: item}).first().click()]);
  await chooser.setFiles({name, mimeType: name.endsWith('.jpg') ? 'image/jpeg' : 'application/octet-stream', buffer: Buffer.from(bytes, 'base64')});
  await page.locator('.popup-new-media .btn-primary.btn-color-primary').click();
}

/** The media of a message in `peer`'s chat as `user` sees it: a document by its name, the picture otherwise. */
const received = (user, peer, {name}) => user.page.evaluate(async({peerId, name}) => {
  const {apiManager, appDocsManager, appPhotosManager, appUsersManager} = window.rootScope.managers;
  const history = await apiManager.invokeApi('messages.getHistory', {peer: await appUsersManager.getUserInputPeer(peerId),
    offset_id: 0, offset_date: 0, add_offset: 0, limit: 30, max_id: 0, min_id: 0, hash: 0});
  const message = history.messages.find(({media}) => name.endsWith('.jpg') ? media?.photo :
    media?.document?.attributes.some((attribute) => attribute.file_name === name));
  if(!message) return false;
  const {photo, document} = message.media;
  (window.fixtureMedia ??= {})[name] = photo ? await appPhotosManager.savePhoto(photo) : await appDocsManager.saveDoc(document);
  return true;
}, {peerId: peer.id, name});

/** Downloads what `received` found; returns size and SHA-256. */
const download = (user, {name}) => user.page.evaluate(async(name) => {
  const media = window.fixtureMedia[name];
  const thumb = media._ === 'photo' ? media.sizes.filter((size) => size.w).sort((a, b) => b.w - a.w)[0] : undefined;
  const blob = await window.rootScope.managers.apiFileManager.downloadMedia({media, thumb});
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return {size: blob.size, hash: [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')};
}, name);

let failedBubbles = 0;
/** Waits until the file arrives at `to`; a message Alice's app gave up fails at once. */
async function arrival(from, to, file, timeout = 180_000) {
  const start = Date.now();
  await until(`${file.name} arrives`, async() => {
    if(await from.page.locator('.bubble.is-error').count() > failedBubbles) throw new Error(`${file.name}: the message failed after ${Math.round((Date.now() - start) / 1000)} s`);
    return received(to, from, file);
  }, timeout);
}

const same = (got, file) => assert.deepEqual(got, {size: file.size, hash: file.hash}, file.name + ' arrived with other bytes');

/** What passed through the edge while `work` ran, by address and upstream; `link` is the satellite's own connection. */
async function traffic(work) {
  const before = {...edge.total(), link: {up: link.up, down: link.down}};
  await work();
  const after = {...edge.total(), link: {up: link.up, down: link.down}};
  return Object.fromEntries(Object.entries(after).map(([route, entry]) => [route, Object.fromEntries(Object.entries(entry)
    .map(([name, value]) => [name, value - (before[route]?.[name] ?? 0)]))]));
}
const moved = (sums, route) => (sums[route]?.up ?? 0) + (sums[route]?.down ?? 0);

/** BLAH_TEST_SCENARIOS: a pattern that chooses among the names. */
const chosen = new RegExp(process.env.BLAH_TEST_SCENARIOS || '');

async function scenario(name, users, work) {
  if(!chosen.test(name)) return;
  log('---- ' + name);
  const start = Date.now();
  let failure;
  try {
    const before = await Promise.all(users.map((user) => session(user.page)));
    try {
      await work();
    } finally {
      // The rule above all others, looked at even if the transfer failed.
      for(const [i, user] of users.entries()) {
        assert.deepEqual(await session(user.page), before[i], user.name + ' was signed out');
        assert(await user.page.locator('#page-chats').isVisible());
      }
      log('signed in as before: ' + users.map((user) => user.name).join(', '));
    }
  } catch(error) {
    failure = error;
  }
  if(edge) edge.media.bytesPerSecond = 0;
  const seconds = Math.round((Date.now() - start) / 1000);
  results.push({name, seconds, failure});
  log(failure ? `FAIL ${name} (${seconds} s): ${failure.message.slice(0, 600)}` : `PASS ${name} (${seconds} s)`);
  failedBubbles = await alice.page.locator('.bubble.is-error').count();
  for(const user of users) {
    const file = `${dir}/${results.length}-${user.name}`;
    if(failure) await user.page.screenshot({path: file + '.png'}).catch(() => {});
    const entries = await user.page.evaluate(() => window.collectLogs?.()).catch(() => []);
    await writeFile(file + '.log', (entries ?? []).map((entry) => JSON.stringify(entry)).join('\n'));
  }
}

try {
  edge = mediaEdge({mainPort: () => dcs[domain].port, satellitePort, mediaHost});
  await fixture.start({routeHttp: (...args) => edge.routeHttp(...args), routeSocket: (...args) => edge.routeSocket(...args)});
  alice.page = await fixture.openPage();
  const signedDC = await fixture.setupDC(domain, alice.page, {host: new URL(origin).hostname, path: '/discovered/ws?route=home'});
  await alice.page.reload();
  await createAccount(alice.page, {name: 'alice', firstName: 'Alice'});
  bob.page = await fixture.openPage();
  bob.words = await createAccount(bob.page, {name: 'bob', firstName: 'Bob'});
  for(const user of [alice, bob]) {
    user.username = user.name + '.id.example';
    await user.page.evaluate((username) => window.rootScope.managers.apiManager.invokeApi('account.toggleUsername', {username, active: true}), user.username);
  }
  bob.id = await meet(alice, bob);
  alice.id = await meet(bob, alice);
  await openChat(alice, bob);
  log('Alice and Bob signed in to a DC without a media address.');

  let count = 0;
  const transfer = async(size, from = alice, to = bob) => {
    const file = await makeFile(from.page, `file-${++count}.bin`, size);
    await send(from, to, file);
    await arrival(from, to, file);
    same(await download(to, file), file);
    return file;
  };
  const onlyMain = async() => {
    const sums = await traffic(() => transfer(2 * MB));
    log(JSON.stringify(sums));
    assert(moved(sums, 'media>satellite') + moved(sums, 'media>main') === 0, 'something went to the media address');
    assert(sums['main>main'].up > 2 * MB && sums['main>main'].down > 2 * MB);
  };

  await scenario('a DC without a media address', [alice, bob], onlyMain);
  await scenario('a reload with cached state, still without one', [alice, bob], async() => {
    await reload(alice);
    await reload(bob);
    await openChat(alice, bob);
    await onlyMain();
  });

  // The setup code makes Alice the owner, and her group the DC's administrators.
  await alice.page.evaluate(async({domain, code}) => {
    const {appUsersManager, appMessagesManager, appChatsManager} = window.rootScope.managers;
    const service = await appUsersManager.resolveUserByUsername(domain);
    await appMessagesManager.sendText({peerId: +service.id, text: code});
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await appChatsManager.createChat('Operators', [service.id]);
  }, {domain, code: signedDC.setupCode});
  const console_ = await openAdmin(alice);
  await pairSatellite(console_);
  await startSatellite();
  await publishMedia(console_, signedDC.words, [{host: mediaHost, port: fixture.tlsPort, tls: true, transport: 'webSocket', path: mediaPath}]);
  log('Satellite paired and the media address published.');

  await scenario('tabs that still have the profile without a media address', [alice, bob], onlyMain);
  const reloadBoth = async() => {
    await reload(alice);
    await reload(bob);
    await openChat(alice, bob);
  };
  await reloadBoth();

  await scenario('files over the media address, and nothing else', [alice, bob], async() => {
    // A reload fetches the last files of the chat again; on a slow machine that would be counted here too.
    let last = -1, since = Date.now();
    await until('the downloads of the reload end', () => {
      const now = moved(edge.total(), 'media>satellite');
      if(now !== last) [last, since] = [now, Date.now()];
      return Date.now() - since > 2000;
    });
    let size = 0;
    const sums = await traffic(async() => {
      const picture = await makeFile(alice.page, 'picture.jpg'), small = await makeFile(alice.page, 'small.bin', 300_000);
      const big = await makeFile(alice.page, 'big.bin', 12 * MB + 12_345);
      await send(alice, bob, picture);
      await arrival(alice, bob, picture);
      const got = await download(bob, picture);
      log(`picture: ${picture.size} bytes sent, ${got.size} received, ${got.hash === picture.hash ? 'the same' : 'others'}`);
      same(got, picture);
      await attach(alice, 'Document', small);
      await send(alice, bob, big);
      for(const file of [small, big]) {
        await arrival(alice, bob, file);
        same(await download(bob, file), file);
      }
      // The other way, so that both users do both.
      size = picture.size + small.size + big.size + (await transfer(3 * MB, bob, alice)).size;
    });
    log(`${size} bytes of files each way: ${JSON.stringify(sums)}`);
    const media = sums['media>satellite'];
    assert(media[testHttp ? 'websocket' : 'http'] < MB, 'files went over the other transport');
    assert(media.up > size && media.down > size, 'files went past the satellite');
    assert(media.up < size * 1.1 + MB && media.down < size * 1.1 + MB, 'more than files went to the media address');
    assert.equal(moved(sums, 'media>main'), 0);
    assert(moved(sums, 'main>main') < MB, 'the main address carried file bytes');
    assert(moved(sums, 'link') < MB, 'the media link carried file bytes');
  });

  /** Uploads and then downloads `size` bytes, calling `fail` once a third of each has passed the media address. */
  const interrupted = async(size, fail, restore, {pause = 0, limit = 240_000} = {}) => {
    for(const way of ['up', 'down']) {
      const file = await makeFile(alice.page, `file-${++count}.bin`, size);
      if(way === 'down') {
        await send(alice, bob, file);
        await arrival(alice, bob, file);
        // What connected during the first half may still be with the DC.
        await reloadBoth();
        await arrival(alice, bob, file);
      }
      edge.media.bytesPerSecond = 2 * MB;
      const start = Date.now();
      const sums = await traffic(async() => {
        const before = edge.total()['media>satellite']?.[way] ?? 0;
        const work = way === 'up' ? send(alice, bob, file) : download(bob, file);
        let failure;
        work.catch((error) => { failure = error; });
        await until('a third of the file has passed', () => {
          if(failure) throw failure;
          return (edge.total()['media>satellite']?.[way] ?? 0) - before > size / 3;
        });
        await fail();
        log(`${way}: interrupted after ${Math.round((Date.now() - start) / 1000)} s`);
        const restoring = pause && wait(pause).then(restore);
        try {
          if(way === 'up') await arrival(alice, bob, file, limit);
          else {
            let timer;
            const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('the download did not end')), limit); });
            same(await Promise.race([work, late]).finally(() => clearTimeout(timer)), file);
          }
          log(`${way}: finished after ${Math.round((Date.now() - start) / 1000)} s`);
        } finally {
          edge.media.bytesPerSecond = 0;
          await (restoring || restore());
        }
      });
      log(`${way}: ${JSON.stringify(sums)}`);
      if(way === 'up') same(await download(bob, file), file);
    }
  };

  await scenario('the satellite killed while files move, the edge switching to the DC', [alice, bob],
    () => interrupted(18 * MB, killSatellite, startSatellite));
  await reloadBoth();
  await scenario('a reload while the satellite is gone', [alice, bob], async() => {
    await killSatellite();
    await until('the edge notices', () => !edge.media.healthy);
    await reloadBoth();
    const sums = await traffic(() => transfer(12 * MB));
    log(JSON.stringify(sums));
    assert(sums['media>main'].up > 12 * MB && moved(sums, 'main>main') < MB);
    await startSatellite();
  });
  await reloadBoth();
  // For its first 10 seconds without the link the satellite still serves clients, so its health does not tell.
  const linksMade = async() => (await readFile(dir + '/satellite.log', 'utf8')).split('media link is up').length;
  const linkedAgain = async(made) => {
    await until('the satellite has its link again', async() => await linksMade() > made);
    await until('the edge finds the satellite healthy', () => edge.media.healthy);
  };
  const mendLink = async() => {
    const made = await linksMade();
    link.set(true);
    await linkedAgain(made);
  };
  await scenario('the media link cut for 5 seconds', [alice, bob], () => interrupted(18 * MB, async() => link.set(false), mendLink, {pause: 5000}));
  await reloadBoth();
  await scenario('the media link cut while files move', [alice, bob], () => interrupted(18 * MB, async() => link.set(false), mendLink));
  await reloadBoth();
  let made;
  await scenario('the DC restarted while files move', [alice, bob], () => interrupted(18 * MB, async() => {
    made = await linksMade();
    const {child} = dcs[domain];
    child.kill('SIGKILL');
    await once(child, 'exit');
    fixture.startDC(domain);
  }, () => linkedAgain(made)));
  await reloadBoth();
  await scenario('the media address away for 10 seconds', [alice, bob],
    () => interrupted(18 * MB, async() => edge.setReachable(false), async() => edge.setReachable(true), {pause: 10_000}));
  await reloadBoth();
  await scenario('the media address away for good', [alice, bob], async() => {
    const file = await transfer(12 * MB);
    edge.media.bytesPerSecond = 2 * MB;
    const next = await makeFile(alice.page, `file-${++count}.bin`, 18 * MB);
    const sums = await traffic(async() => {
      const before = edge.total()['media>satellite'].up;
      await send(alice, bob, next);
      await until('a third of the file has passed', () => edge.total()['media>satellite'].up - before > 6 * MB);
      edge.setReachable(false);
      await arrival(alice, bob, next);
      same(await download(bob, next), next);
    });
    log(`${file.name}, then ${next.name}: ${JSON.stringify(sums)}`);
    assert(sums['main>main'].up > 0 && sums['main>main'].down > next.size);
    edge.media.bytesPerSecond = 0;
    edge.setReachable(true);
    await transfer(2 * MB);
    await reloadBoth();
    const back = await traffic(() => transfer(2 * MB));
    assert(back['media>satellite'].up > 2 * MB && moved(back, 'main>main') < MB, 'a reload does not go back to the media address');
  });

  await scenario('a logout with a media connection open, then a new sign-in', [alice], async() => {
    const file = await makeFile(alice.page, `file-${++count}.bin`, 18 * MB);
    await send(alice, bob, file);
    await arrival(alice, bob, file);
    edge.media.bytesPerSecond = 2 * MB;
    const before = edge.total()['media>satellite'].down;
    download(bob, file).catch(() => {});
    await until('the download is under way', () => edge.total()['media>satellite'].down - before > 4 * MB);
    await logoutAndCheck(bob.page);
    edge.media.bytesPerSecond = 0;
    // The app reloads itself once it is signed out, without the query that chooses the transport.
    await until('the signed-out app reloads', () => bob.page.evaluate(() => !location.search).catch(() => false));
    await bob.page.goto(appURL);
    await enterWords(bob.page, {domain: bob.username, words: bob.words});
    await meet(bob, alice);
    const sums = await traffic(async() => {
      assert(await received(bob, alice, file));
      same(await download(bob, file), file);
      await transfer(12 * MB);
      await transfer(3 * MB, bob, alice);
    });
    log(JSON.stringify(sums));
    assert(sums['media>satellite'].down > 33 * MB && moved(sums, 'main>main') < MB);
  });

  // The first sign-in there ended with the DC's restart.
  await publishMedia(await openAdmin(alice), signedDC.words, []);
  await reloadBoth();
  await scenario('the media address taken out of the profile', [alice, bob], onlyMain);

  // A media key that was used for anything but files would have been refused with this.
  for(const file of ['server.log', 'satellite.log']) assert(!(await readFile(`${dir}/${file}`, 'utf8')).includes('MEDIA_SESSION_ONLY'), file);
  for(const {page} of [alice, bob]) {
    assert(!JSON.stringify(await page.evaluate(() => window.collectLogs())).includes('MEDIA_SESSION_ONLY'));
  }
  const failed = results.filter((result) => result.failure);
  for(const {name, seconds, failure} of results) console.log(`${failure ? 'FAIL' : 'PASS'} ${name} (${seconds} s, ${testHttp ? 'HTTPS' : 'WebSocket'})`);
  if(failed.length) throw new AggregateError(failed.map((result) => result.failure), `${failed.length} scenarios failed`);
} catch(error) {
  await fixture.reportFailure();
  throw error;
} finally {
  if(edge) await writeFile(dir + '/connections.json', edge.connections.map((connection) => JSON.stringify(connection)).join('\n'));
  edge?.close();
  if(satellite) await stopServer(satellite);
  link.close();
  await fixture.close();
}
