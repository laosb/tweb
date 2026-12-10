import assert from 'node:assert/strict';

/**
 * Key types against the loaded runtime (WP1 of the ECC-256 consumer plan): a legacy Ed25519 user
 * custody in `slot` beside the current-default identity of slot 1, their key types in Blah Identity,
 * the QR approver's algorithm check for both, and an application profile's wire pair. Names are
 * compared with what the runtime's own keys resolve to in tweb's table, never with literals.
 */
export async function checkKeyTypes(page, slot) {
  const result = await page.evaluate(async(slot) => {
    const client = await fixture.diemClient();
    const {legacyIdentity} = await import('/legacy.mjs');
    const home = fixture.getBlahConfig(slot).home;
    const hex = (text) => Uint8Array.from(text.match(/../g), (pair) => parseInt(pair, 16));
    const backend = (identity, device) => ({
      random: (length) => crypto.getRandomValues(new Uint8Array(length)),
      publicKey: (role) => role === 'identity' ? fixture.rawIdentityKey(identity.publicKey) : device.publicKey,
      sign: (role, data) => fixture.signWith(role === 'identity' ? identity.signer : device.privateKey, new Uint8Array(data)),
      verify: fixture.verifySignature
    });
    const request = (operation, kind, domain, extra = {}) => ({operation, kind, domain, profile: [], now: Math.floor(Date.now() / 1000),
      dc: hex(home.identity), dcDomain: home.domain, generation: home.generation, ...extra});

    // A legacy user custody: the seed's Ed25519 identity, as an account made before the new default.
    const seed = client.seeds.generate().entropy;
    const legacy = await legacyIdentity(client, seed);
    const current = await client.seeds.identity(seed);
    const device = await client.deviceKeys.generate();
    const created = await client.identityOperation(request('create', 'user', 'legacy.example.org'), backend(legacy, device));
    const secret = {domain: 'legacy.example.org', profile: fixture.encode(new Uint8Array(created.profile)), device, seed,
      publicationPending: false};
    await fixture.storeEntries([[fixture.custodyKey(slot), await fixture.sealCustody(secret, created.id)],
      ['domain:' + created.id, secret.domain], ['slot:' + slot, created.namespace]]);
    const legacyView = (await fixture.identityAction(slot, {action: 'inspect'})).identity;
    const currentView = (await fixture.identityAction(1, {action: 'inspect'})).identity;
    const currentKey = (await client.verifyProfile(new Uint8Array(currentView.profile), Math.floor(Date.now() / 1000),
      {verify: fixture.verifySignature})).identityKey;

    // The QR approver, with a real joiner from this runtime, for both identities.
    const approvals = [];
    for(const approver of [slot, 1]) {
      const begun = await client.deviceLink.begin('Key types joiner');
      try {
        const token = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
          .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        const link = `tg://login?token=${token}&blah=${begun.parameter}`;
        const inspected = await client.deviceLink.inspect(begun.parameter, begun.request);
        const api = {invokeApi: async(method) => {
          if(method === 'blah.getDeviceLink') return {_: 'blah.deviceLink', request: begun.request};
          throw new Error('Unexpected RPC ' + method);
        }};
        const attempt = 'key-types-' + approver;
        const shown = await fixture.deviceLinkAction(approver, api, {action: 'inspect', attempt, link});
        await fixture.deviceLinkAction(approver, api, {action: 'cancel', attempt});
        const {codes} = await fixture.linkedAccountIdentity(approver);
        approvals.push({id: shown.id, codes, verifies: inspected.verifies, linkLength: link.length});
      } finally { begun.session.destroy(); }
    }

    // An application profile: a user profile made by this runtime, its content re-signed by its device
    // as an application's (as BlahDiem's Web/tests/profiles.js does; identityOperation makes no applications).
    const {cbor, decode} = await import('/cbor.mjs');
    const appSeed = client.seeds.generate().entropy;
    const appSigner = backend(await client.seeds.identity(appSeed), await client.deviceKeys.generate());
    const appUser = await client.identityOperation(request('create', 'user', 'app.example.org'), appSigner);
    const envelope = decode(appUser.profile), signed = decode(envelope[4]), fields = decode(signed[0]);
    fields[9] = ['app.example.org'];
    fields['com.blahim'] = {0: 6, 2: 'tweb fixture', 3: null, 4: null, 5: null, 6: null, 7: null};
    signed[0] = new Uint8Array(cbor(fields));
    signed[1] = await appSigner.sign('device', Array.from(signed[0]));
    envelope[4] = new Uint8Array(cbor(signed));
    const application = {profile: cbor(envelope)};
    seed.fill(0); appSeed.fill(0);
    return {
      legacy: {view: legacyView, table: fixture.identityAlgorithm(legacy.publicKey), id: legacy.id},
      current: {view: currentView, table: fixture.identityAlgorithm(currentKey), seedTable: fixture.identityAlgorithm(current.publicKey)},
      deviceTable: fixture.deviceAlgorithm(device.publicKey),
      cutoff: client.legacyCutoff, approvals, application: application.profile
    };
  }, slot);

  const {legacy, current, deviceTable, cutoff, approvals} = result;
  assert.equal(legacy.view.id, legacy.id);
  assert.ok(legacy.table?.legacy, 'the restored identity is a legacy one');
  assert.deepEqual([legacy.view.identityAlgorithm, legacy.view.legacy], [legacy.table.name, true]);
  assert.ok(current.table && !current.table.legacy, 'new identities use a post-quantum key');
  assert.equal(current.table.name, current.seedTable.name, 'slot 1 holds the runtime\'s default identity algorithm');
  assert.deepEqual([current.view.identityAlgorithm, current.view.legacy], [current.table.name, false]);
  assert.deepEqual([legacy.view.deviceAlgorithm, legacy.view.deviceLegacy], [deviceTable.name, deviceTable.legacy]);
  assert.equal(legacy.view.cutoff, cutoff);
  assert.equal(current.view.cutoff, cutoff);
  for(const [approval, table] of [[approvals[0], legacy.table], [approvals[1], current.table]]) {
    assert.ok(approval.codes.includes(table.code) && approval.codes.includes(deviceTable.code));
    assert.ok(approval.codes.every((code) => approval.verifies.includes(code)), 'the runtime\'s joiner verifies every code');
    assert.ok(approval.linkLength <= 8192);
  }
  assert.equal(approvals[0].id, legacy.id);
  assert.equal(approvals[1].id, current.view.id);
  console.log(`PASS key types: legacy ${legacy.table.name} and current ${current.table.name} identities, ${deviceTable.name} devices, approver codes ${approvals.map(({codes}) => codes.join('+')).join(' / ')}.`);

  // The application pair resolves from the served profile exactly as the runtime derives it.
  const profile = Buffer.from(result.application);
  await page.route('https://app.example.org/.well-known/blah/profile.cbor', (route) => route.fulfill({contentType: 'application/cbor', body: profile}));
  const pair = await page.evaluate(async(bytes) => {
    const client = await fixture.diemClient();
    const info = await client.verifyProfile(new Uint8Array(bytes), Math.floor(Date.now() / 1000), {verify: fixture.verifySignature});
    const {apiID, apiHash} = client.applicationWirePair(info);
    return {kind: info.kind, derived: {id: apiID, hash: apiHash}, fetched: await fixture.fetchApplicationPair('app.example.org')};
  }, [...profile]);
  assert.equal(pair.kind, 'application');
  assert.deepEqual(pair.fetched, pair.derived);
  console.log('PASS application profile from the runtime resolves to the wire pair it derives.');
}
