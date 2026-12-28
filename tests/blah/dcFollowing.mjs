import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {routeDiemRuntime} from './localRuntime.mjs';

/**
 * DC following against the loaded runtime (WP2 of the ECC-256 consumer plan), in a fresh browser context: a legacy
 * Ed25519 DC (BlahDiem's Web/tests/succession.js helpers), two slots signed in to it (a seed holder with a chat
 * identity, and a seedless device), then the DC re-keys with `dcSetup({succeed: true})`. Reloading re-pins both slots
 * without a reset, a fresh slot binds the same namespace, a home still naming the old ID proves with the saved DC
 * profile, and the holder, the seedless custody and the chat identity re-point on first use.
 */
export async function checkDCFollowing(browser, origin, localRuntime) {
  const context = await browser.newContext();
  try {
    await routeDiemRuntime(context, localRuntime);
    const served = new Map();
    const cors = {'Access-Control-Allow-Origin': '*'};
    // Later routes win: profiles this test serves, else 404 for every other fixture domain.
    await context.route('https://*.example.org/**', (route) => route.fulfill({status: 404, headers: cors, body: ''}));
    await context.route('https://*.example.org/.well-known/blah/profile.cbor', (route) => {
      const body = served.get(new URL(route.request().url()).hostname);
      return route.fulfill(body ? {contentType: 'application/cbor', headers: cors, body} : {status: 404, headers: cors, body: ''});
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => console.error(error));
    await page.goto(origin);
    const domain = 'dcfollow.example.org';
    const transport = generateKeyPairSync('rsa', {modulusLength: 2048}).publicKey.export({format: 'pem', type: 'pkcs1'}).toString();

    // A DC published before post-quantum identities: a legacy identity and a P-384 content signer.
    const legacyDC = await page.evaluate(async({domain, transport}) => {
      const client = await fixture.diemClient();
      const {legacyIdentity} = await import('/legacy.mjs');
      const {cbor} = await import('/cbor.mjs');
      const bytes = (value) => new Uint8Array(value);
      const sha256 = async(value) => bytes(await crypto.subtle.digest('SHA-256', bytes(value)));
      const p384 = async() => {
        const pair = await crypto.subtle.generateKey({name: 'ECDSA', namedCurve: 'P-384'}, false, ['sign']);
        return {privateKey: pair.privateKey, publicKey: bytes(await crypto.subtle.exportKey('raw', pair.publicKey))};
      };
      // Copied from BlahDiem's Web/tests/succession.js `signProfile`: one device, Blah's map as given.
      async function signProfile({identity, device, domains, blah, notBefore, lifetime = 86_400}) {
        const identityID = await sha256(identity.publicKey);
        const deviceKey = bytes(cbor({0: 'Diem/key', 1: 3, 2: 2, 3: 7, 4: device.publicKey}));
        const certificate = cbor({0: 'Diem/device', 1: 3, 2: identityID, 3: 1, 4: deviceKey, 5: notBefore, 6: notBefore + 30 * 86_400});
        const content = cbor({0: 'Diem/profile-content', 1: 5, 2: identityID, 3: 1, 4: await sha256(deviceKey), 5: 1,
          6: new Uint8Array(), 7: notBefore, 8: notBefore + lifetime, 9: domains, 'com.blahim': blah});
        return bytes(cbor({0: 'Diem/profile', 1: 5, 2: identity.publicKey,
          3: [bytes(cbor({0: bytes(certificate), 1: await fixture.signWith(identity.signer, bytes(certificate))}))],
          4: bytes(cbor({0: bytes(content), 1: await fixture.signWith(device.privateKey, bytes(content))}))}));
      }
      const seed = client.seeds.generate().entropy;
      const legacy = await legacyIdentity(client, seed);
      const blah = {0: 5, 2: [{0: domain, 1: 443, 2: true, 3: 1, 4: '/apiws'}], 3: [{0: domain, 1: 8443, 2: true, 3: 0, 4: null}],
        4: transport, 5: 1, 7: [{0: 'media.example.org', 1: 443, 2: true, 3: 1, 4: '/files'}]};
      const now = Math.floor(Date.now() / 1000);
      const profile = await signProfile({identity: legacy, device: await p384(), domains: [domain], blah, notBefore: now - 60, lifetime: 10 * 86_400});
      window.dcFollowing = {seed, data: bytes(cbor({9: [domain], 'com.blahim': blah})), profile, p384};
      return {id: legacy.id, profile: [...profile]};
    }, {domain, transport});
    served.set(domain, Buffer.from(legacyDC.profile));

    // Slot 1: a seed holder, numbered and bound, with a chat identity. Slot 2: the same identity, seedless.
    const before = await page.evaluate(async(domain) => {
      for(const slot of [1, 2]) fixture.setBlahConfig(slot, await fixture.connectDC(domain, slot));
      const {words} = await fixture.identityAction(1, {action: 'generateWords'});
      const {identity} = await fixture.identityAction(1, {action: 'create', domain: 'carol.example.org', phrase: words.join(' ')});
      await fixture.numberIdentity(1, '42');
      await fixture.bindIdentity(1);
      const chatWords = (await fixture.identityAction(1, {action: 'generateWords'})).words;
      const chat = (await fixture.identityAction(1, {action: 'create', kind: 'channel', domain: 'daily.example.org',
        phrase: chatWords.join(' '), attempt: 'dc-following'})).identity;
      const published = (await fixture.identityAction(1, {action: 'inspect'})).identity.profile;
      return {words, id: identity.id, chat: chat.id, published, home: fixture.getBlahConfig(1).home,
        mediaUrl: fixture.getBlahConfig(1).dcs[0].mediaUrl};
    }, domain);
    assert.equal(before.mediaUrl, 'wss://media.example.org/files');
    assert.deepEqual(before.home, {domain, identity: legacyDC.id, generation: '1', authority: legacyDC.id});
    served.set('carol.example.org', Buffer.from(before.published));
    const seedless = await page.evaluate(async({words}) => {
      await fixture.identityAction(2, {action: 'restore', domain: 'carol.example.org', phrase: words.join(' ')});
      await fixture.identityAction(2, {action: 'removeWords'});
      await fixture.bindIdentity(2);
      return {holder: (await fixture.identityAction(2, {action: 'inspect'})).identity.holder,
        homes: [await fixture.stored('home:1'), await fixture.stored('home:2')], slots: [await fixture.stored('slot:1'), await fixture.stored('slot:2')]};
    }, before);
    assert.equal(seedless.holder, false);
    assert.equal(seedless.homes[0], seedless.homes[1]);

    // The DC re-keys: its seed's post-quantum identity, with the record at key 6.
    const successor = await page.evaluate(async() => {
      const client = await fixture.diemClient();
      const {seed, data, profile, p384} = window.dcFollowing;
      const next = await client.dcSetup({data, seed, now: Math.floor(Date.now() / 1000), device: await p384(), profile, succeed: true});
      // The successor's identity key (envelope key 2) against what the runtime issues to a fresh seed.
      const {decode} = await import('/cbor.mjs');
      const algorithm = fixture.identityAlgorithm(decode(next.profile)[2]);
      const current = fixture.identityAlgorithm((await client.seeds.identity(client.seeds.generate().entropy)).publicKey);
      return {id: next.id, profile: [...next.profile], algorithm, current};
    });
    assert.notEqual(successor.id, legacyDC.id);
    assert.deepEqual(successor.algorithm, successor.current, 'the DC re-keys to the runtime\'s current identity algorithm');
    assert.equal(successor.algorithm.legacy, false);
    served.set(domain, Buffer.from(successor.profile));

    const followed = await page.evaluate(async({domain, before}) => {
      const hex = (text) => Uint8Array.from(text.match(/../g), (pair) => parseInt(pair, 16));
      const configs = [];
      for(const slot of [1, 2]) {
        const config = await fixture.refreshDC(slot);
        fixture.setBlahConfig(slot, config);
        configs.push(config.home);
      }
      const fresh = await fixture.connectDC(domain, 3);
      const state = {homes: [], resets: [], slots: []};
      for(const slot of [1, 2, 3]) {
        state.homes.push(await fixture.stored('home:' + slot));
        state.resets.push(await fixture.stored('reset-slot:' + slot));
        state.slots.push(await fixture.stored('slot:' + slot));
      }
      // Before re-pointing, the seedless custody still names the former ID and proves through the saved DC profile.
      const {cbor} = await import('/cbor.mjs');
      const now = Math.floor(Date.now() / 1000);
      const challenge = new Uint8Array(cbor({0: 4, 1: 1, 2: 'carol.example.org', 3: new Uint8Array(32).fill(7), 4: now + 60,
        5: hex(configs[1].identity), 6: 18446744073709551614n, 7: 18446744073709551613n}));
      const secret = await fixture.openCustody(2);
      const proof = await fixture.diem('prove', secret, {challengeKind: 'invocation', challenge, approvedChallenge: challenge,
        expiresAt: now + 60, keyID: '18446744073709551614', sessionID: '18446744073709551613', query: [1, 2, 3]}, 2);
      const client = await fixture.diemClient();
      const home = async(profile) => (await client.verifyProfile(new Uint8Array(profile), now, {verify: fixture.verifySignature})).home;
      const holder = (await fixture.identityAction(1, {action: 'inspect'})).identity;
      const device = (await fixture.identityAction(2, {action: 'inspect'})).identity;
      const chat = (await fixture.identityAction(1, {action: 'inspect', id: before.chat})).identity;
      return {configs, fresh: fresh.home, state, shared: await fixture.accountsShareHome(1, 3), proof: proof.proof.length,
        holder: {namespace: holder.namespace, home: await home(holder.profile), hosting: holder.hosting},
        device: {namespace: device.namespace, home: await home(device.profile), holder: device.holder},
        chat: {namespace: chat.namespace, home: await home(chat.profile), metadata: await fixture.stored('metadata:' + before.chat)},
        slots: [await fixture.stored('slot:1'), await fixture.stored('slot:2')]};
    }, {domain, before});

    const repinned = {domain, identity: successor.id, generation: '1', authority: legacyDC.id, predecessor: legacyDC.id};
    assert.deepEqual(followed.configs, [repinned, repinned]);
    assert.deepEqual(followed.fresh, repinned, 'a slot that first sees the successor names the same authority');
    assert.deepEqual(followed.state.homes, [seedless.homes[0], seedless.homes[0], seedless.homes[0]], 'the home binding never changes');
    assert.deepEqual(followed.state.resets, [undefined, undefined, undefined], 'nobody is signed out');
    assert.deepEqual(followed.state.slots.slice(0, 2), seedless.slots, 'slot bindings wait for the re-point');
    assert.equal(followed.shared, true);
    assert.ok(followed.proof > 0, 'a home naming the former ID proves with the saved DC profile');
    for(const [name, entry] of [['holder', followed.holder], ['seedless device', followed.device], ['chat identity', followed.chat]]) {
      assert.equal(entry.home.dc, successor.id, `the ${name} re-points to the successor`);
      assert.ok(entry.namespace, `the ${name} has a namespace at the new pin`);
    }
    assert.equal(followed.holder.home.account, '42', 'the account number is kept');
    assert.deepEqual([followed.holder.hosting.current, followed.holder.hosting.repointPending], [true, false]);
    assert.equal(followed.device.holder, false);
    assert.equal(followed.device.namespace, followed.holder.namespace);
    assert.deepEqual(followed.slots, [followed.holder.namespace, followed.holder.namespace]);
    assert.notEqual(followed.slots[0], seedless.slots[0]);
    assert.equal(followed.chat.metadata.namespace, followed.chat.namespace);
    console.log(`PASS DC following: a legacy DC re-keyed with dcSetup({succeed: true}) to ${successor.algorithm.name} (code ${successor.algorithm.code}) re-pins two slots without a reset, a fresh slot binds the same namespace, the old home proves through the saved DC profile, and a holder, a seedless device and a chat identity re-point.`);
  } finally {
    await context.close();
  }
}
