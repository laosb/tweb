import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decode} from './cbor.mjs';

/**
 * Identity succession (WP3 of the ECC-256 consumer plan) against the loaded runtime: a legacy Ed25519 user
 * identity and a legacy chat identity held in `slot` move to the seed's current identity through tweb's
 * successionAction: `start` signs with the real `seeds.succession` and `succeed`, `transfer` moves a hosted
 * name with the real `hosting.transfer` (a host without `"succession": true` is refused first), and `commit`
 * proves `blah.succeedIdentity` with the successor's new device through the real `prove` against a fake DC.
 *
 * With BLAH_DIEM_LEGACY_DIST (an older BlahDiem web build, Ed25519 by default) the legacy profiles and their P-256
 * devices are made by that runtime, as an older tweb made them; otherwise by BlahDiem's own legacyIdentity helper.
 * Algorithms are compared with what the loaded runtime derives, never with literals.
 */
export async function checkSuccession(page, slot) {
  const legacyDist = process.env.BLAH_DIEM_LEGACY_DIST;
  if(legacyDist) {
    for(const [name, contentType] of [['diem.js', 'text/javascript'], ['diem.wasm', 'application/wasm']]) {
      const body = await readFile(join(legacyDist, name));
      await page.route(`**/old-runtime/${name}`, (route) => route.fulfill({contentType, body}));
    }
  }
  // A name host for the user's name, and the domains' served profiles, as the test sets them.
  const served = new Map();
  const host = {succession: false, transfers: []};
  await page.route(/^https:\/\/(legacy|oldnews)\.example\.org\/\.well-known\/blah\/profile\.cbor$/, (route) => {
    const body = served.get(new URL(route.request().url()).hostname);
    return body ? route.fulfill({contentType: 'application/cbor', body: Buffer.from(body)}) : route.fulfill({status: 404});
  });
  await page.route('https://example.org/.well-known/diem/hosting', (route) => route.fulfill({contentType: 'application/json',
    body: JSON.stringify({domain: 'example.org', apex: false, labelPattern: '[a-z0-9-]+', maxClaimsPerIdentity: 3,
      maxUpdatesPerIdentityPerHour: 12, claimGraceAfterExpiry: 2592000, ...(host.succession ? {succession: true} : {}),
      proofOfWork: {algorithm: 'sha256-leading-zero-bits-v1', baseBits: 4, bitsPerShorterCharacter: 0, referenceLength: 8}})}));
  await page.route('https://legacy.example.org/.well-known/diem/hosting/succession', async(route) => {
    const request = route.request();
    assert.equal(request.method(), 'PUT');
    const body = decode([...request.postDataBuffer()]);
    host.transfers.push(body);
    // The host verifies the record; from then on the name serves the successor.
    const info = await page.evaluate(async({record, profile}) => {
      const client = await fixture.diemClient();
      const succession = await client.verifyIdentitySuccession(new Uint8Array(record), {verify: fixture.verifySignature});
      const next = await client.verifyProfile(new Uint8Array(profile), Math.floor(Date.now() / 1000), {verify: fixture.verifySignature});
      return {succession, id: next.id, revision: next.revision, domains: next.domains};
    }, {record: [...body[2]], profile: [...body[3]]});
    assert.equal(info.succession.successor, info.id);
    served.set('legacy.example.org', [...body[3]]);
    await route.fulfill({contentType: 'application/json', body: JSON.stringify({
      identity: Buffer.from(info.id, 'hex').toString('base64url'), revision: Number(info.revision), domains: info.domains})});
  });

  const made = await page.evaluate(async({slot, legacyRuntime}) => {
    const client = await fixture.diemClient();
    const {legacyIdentity} = await import('/legacy.mjs');
    const old = legacyRuntime && await (await import(legacyRuntime + 'diem.js')).createDiem(new URL(legacyRuntime + 'diem.wasm', location.href));
    const home = fixture.getBlahConfig(slot).home;
    const hex = (text) => Uint8Array.from(text.match(/../g), (pair) => parseInt(pair, 16));
    const backend = (identity, device) => ({
      random: (length) => crypto.getRandomValues(new Uint8Array(length)),
      publicKey: (role) => role === 'identity' ? fixture.rawIdentityKey(identity.publicKey) : device.publicKey,
      sign: (role, data) => fixture.signWith(role === 'identity' ? identity.signer : device.privateKey, new Uint8Array(data)),
      verify: fixture.verifySignature
    });
    const runtime = old || client;
    const operation = (operation, kind, domain, signer, extra = {}) => runtime.identityOperation({operation, kind, domain, profile: [],
      now: Math.floor(Date.now() / 1000), dc: hex(home.identity), dcDomain: home.domain, generation: home.generation, ...extra}, signer);
    // A legacy identity as a build before the post-quantum default made it: Ed25519 and a P-256 device.
    async function legacy(kind, domain, account) {
      const seed = client.seeds.generate().entropy;
      const identity = old ? await old.seeds.identity(seed) : await legacyIdentity(client, seed);
      const device = await runtime.deviceKeys.generate();
      const signer = backend(identity, device);
      const created = await operation('create', kind, domain, signer);
      const numbered = await operation('account', kind, domain, signer, {profile: created.profile, account});
      return {seed, device, info: numbered, words: client.seeds.words(seed)};
    }
    const user = await legacy('user', 'legacy.example.org', '1000001');
    const chat = await legacy('channel', 'oldnews.example.org', '1000000001');
    const identityHome = `${home.identity}:${home.generation}`;
    const custody = async({seed, device, info}, domain) => fixture.sealCustody({domain, profile: fixture.encode(new Uint8Array(info.profile)),
      device, seed, publicationPending: false}, info.id);
    await fixture.storeEntries([
      [fixture.custodyKey(slot), await custody(user, 'legacy.example.org')], ['domain:' + user.info.id, 'legacy.example.org'],
      ['metadata:' + user.info.id, {kind: 'user', namespace: user.info.namespace, home: identityHome}], ['slot:' + slot, user.info.namespace],
      ['hosting:' + user.info.id, {domain: 'example.org', held: ['legacy'], proofs: {}}],
      [fixture.custodyKey(slot, chat.info.id), await custody(chat, 'oldnews.example.org')], ['domain:' + chat.info.id, 'oldnews.example.org'],
      ['metadata:' + chat.info.id, {kind: 'channel', namespace: chat.info.namespace, home: identityHome, chatId: 1000000001}]]);
    user.seed.fill(0); chat.seed.fill(0);
    const deviceName = (device) => fixture.deviceAlgorithm(device.publicKey)?.name;
    return {user: {id: user.info.id, profile: user.info.profile, words: user.words, device: deviceName(user.device)},
      chat: {id: chat.info.id, profile: chat.info.profile, words: chat.words}};
  }, {slot, legacyRuntime: legacyDist ? '/old-runtime/' : null});
  served.set('legacy.example.org', made.user.profile);
  served.set('oldnews.example.org', made.chat.profile);

  /** successionAction with a fake DC: real challenges for this slot's DC and binding, the proven query recorded. */
  async function run(request) {
    return page.evaluate(async({slot, request}) => {
      const home = fixture.getBlahConfig(slot).home;
      const binding = {keyID: '18446744073709551614', sessionID: '18446744073709551613'};
      const {cbor} = await import('/cbor.mjs');
      globalThis.dcCalls ??= [];
      const networker = {dcId: 1, getIdentityBinding: () => binding, isStopped: () => false,
        wrapApiCall: async(method, params) => {
          if(method === 'blah.requestIdentityChallenge') {
            const expiresAt = Math.floor(Date.now() / 1000) + 60;
            const data = cbor({0: 4, 1: 1, 2: params.domain, 3: crypto.getRandomValues(new Uint8Array(32)), 4: expiresAt,
              5: Uint8Array.from(home.identity.match(/../g), (pair) => parseInt(pair, 16)), 6: BigInt(binding.keyID), 7: BigInt(binding.sessionID)});
            return {data, expires_at: expiresAt};
          }
          let query;
          params.query({storeRawBytes: (bytes) => { query = Array.from(bytes); }});
          globalThis.dcCalls.push({method, proof: Array.from(params.proof), query});
          return true;
        }};
      const api = {getBaseDcId: async() => 1, getNetworker: async() => networker,
        invokeApi: async() => { throw new Error('Unexpected RPC'); }};
      try { return await fixture.successionAction(slot, api, request); }
      catch(error) { return {error: error.type || error.message || String(error)}; }
    }, {slot, request});
  }

  // The account: start, a host without succession refused, then the transfer and the DC's acceptance.
  const status = await run({action: 'status'});
  assert.deepEqual([status.legacy, status.holder, status.chats], [true, true, [made.chat.id]]);
  const started = await run({action: 'start'});
  assert.equal(started.phase, 'signed', JSON.stringify(started));
  assert.deepEqual(await run({action: 'transfer'}), {error: 'successionUnsupported'});
  assert.equal(host.transfers.length, 0, 'a host without succession is sent nothing');
  host.succession = true;
  const transferred = await run({action: 'transfer'});
  assert.deepEqual([transferred.phase, transferred.moved, transferred.publish], ['transferred', true, []]);
  assert.equal(host.transfers.length, 1);
  const done = await run({action: 'commit'});
  assert.equal(done.done, true, JSON.stringify(done));

  // The chat: its own domain serves the successor only once published by hand.
  await run({action: 'start', id: made.chat.id});
  const waiting = await run({action: 'transfer', id: made.chat.id});
  assert.deepEqual([waiting.phase, waiting.publish], ['signed', ['oldnews.example.org']]);
  served.set('oldnews.example.org', waiting.profile);
  assert.equal((await run({action: 'transfer', id: made.chat.id})).phase, 'transferred');
  assert.equal((await run({action: 'commit', id: made.chat.id})).done, true);

  const result = await page.evaluate(async({slot, user, chat}) => {
    const client = await fixture.diemClient();
    const now = Math.floor(Date.now() / 1000);
    const verify = (bytes) => client.verifyProfile(new Uint8Array(bytes), now, {verify: fixture.verifySignature});
    const calls = globalThis.dcCalls;
    const {identity} = await fixture.identityAction(slot, {action: 'inspect'});
    // blah.succeedIdentity: constructor, flags, then the record as TL bytes (short or long length).
    const query = calls[0].query, long = query[8] === 254;
    const length = long ? query[9] | query[10] << 8 | query[11] << 16 : query[8];
    const record = new Uint8Array(query.slice(long ? 12 : 9, (long ? 12 : 9) + length));
    // The same words derive the successor, as recovery-word sign-in does from the served profile.
    const seed = client.seeds.restore(user.words.join(' '));
    const fresh = await client.seeds.identity(seed);
    const fromProfile = await client.seeds.identity(seed, (await verify(identity.profile)).identityKey);
    const chatSeed = client.seeds.restore(chat.words.join(' '));
    const chats = (await fixture.identityAction(slot, {action: 'list', kind: 'channel'})).identities;
    const moved = chats.find((entry) => entry.domain === 'oldnews.example.org');
    const {identity: chatView} = await fixture.identityAction(slot, {action: 'inspect', id: moved.id, kind: 'channel'});
    const chatFresh = await client.seeds.identity(chatSeed);
    seed.fill(0); chatSeed.fill(0);
    return {
      calls: calls.map(({method, query}) => ({method, constructor: new DataView(new Uint8Array(query).buffer).getUint32(0, true)})),
      user: {view: identity, verified: await verify(identity.profile), fresh: {id: fresh.id, name: fixture.identityAlgorithm(fresh.publicKey)?.name, code: fixture.identityAlgorithm(fresh.publicKey)?.code},
        fromProfile: fromProfile.id, binding: await fixture.stored('slot:' + slot), refetch: await fixture.stored('refetch-slot:' + slot),
        old: await fixture.stored('metadata:' + user.id), hosting: await fixture.stored('hosting:' + identity.id)},
      record: await client.verifyIdentitySuccession(record, {verify: fixture.verifySignature}),
      chat: {view: chatView, fresh: chatFresh.id, oldCustody: await fixture.stored(fixture.custodyKey(slot, chat.id)), held: chats.map((entry) => entry.id)},
      after: await fixture.successionAction(slot, {}, {action: 'status'})
    };
  }, {slot, user: made.user, chat: made.chat});

  const {user, chat, record} = result;
  assert.deepEqual(result.calls, [{method: 'blah.invokeWithIdentityProof', constructor: 0xacbe87c2},
    {method: 'blah.invokeWithIdentityProof', constructor: 0xacbe87c2}]);
  // The DC's record names this predecessor and the custody's successor, the seed's current identity.
  assert.deepEqual([record.predecessor, record.successor], [made.user.id, user.view.id]);
  assert.equal(user.view.id, user.fresh.id);
  assert.equal(user.fromProfile, user.view.id);
  assert.deepEqual([user.view.identityAlgorithm, user.view.legacy, user.view.holder], [user.fresh.name, false, true]);
  assert.equal(user.view.devices.length, 1, 'the successor certifies only its new device');
  assert.equal(user.view.deviceLegacy, false);
  assert.deepEqual([user.verified.home.account, user.verified.kind, user.verified.domains], ['1000001', 'user', ['legacy.example.org']]);
  assert.equal(user.binding, user.view.namespace);
  assert.ok(user.view.namespace);
  assert.equal(user.refetch, true);
  assert.equal(user.old, undefined);
  assert.deepEqual(user.hosting, {domain: 'example.org', held: ['legacy'], proofs: {}});
  assert.equal(chat.view.id, chat.fresh);
  assert.deepEqual([chat.view.kind, chat.view.legacy, chat.view.account], ['channel', false, '1000000001']);
  assert.equal(chat.oldCustody, undefined);
  assert.ok(!chat.held.includes(made.chat.id));
  assert.deepEqual([result.after.legacy, result.after.chats], [false, []]);
  console.log(`PASS identity succession on the real runtime: legacy ${legacyDist ? 'older-runtime ' : ''}Ed25519 user (${made.user.device} device) and chat ` +
    `to ${user.fresh.name} (code ${user.fresh.code}), hosted-name transfer (refused without host succession), own-domain publication, ` +
    'proofs by the successor\'s new device, custody moved and derived again from the same words.');
}
