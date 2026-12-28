// Real tweb UI/worker -> TLS WebSocket or HTTPS -> a throwaway Teleblah DC. No production services.
import assert from 'node:assert/strict';
import {expect} from '@playwright/test';
import {createAccount, origin, serverFixture, testHttp} from '../tests/blah/serverFixture.mjs';
import {checkDeviceLink} from '../tests/blah/deviceLink.mjs';
import {inspectIdentity, sessionDevices, signInWords, checkSessionTermination, logoutAndCheck, checkChatIdentity, checkCommunityIdentity, checkCreateChat} from '../tests/blah/identityIntegration.mjs';
import {checkChatMenus} from '../tests/blah/chatMenus.mjs';
const fixture = await serverFixture({domains: ['dc.example.org', 'other.example.org'],
  mtprotoHosts: ['other-server-test.blahim.com'],
  profileDomains: ['alice.example.org', 'bob.example.org', 'carol.example.org',
    'news.alice.example.org', 'updates.alice.example.org', 'hub.alice.example.org', 'hub2.alice.example.org']});
const {dcs, diagnostics, proxy, publishProfile} = fixture;
try {
  await fixture.start({
    routeHttp(req, res) {
      const other = new URL('https://' + req.headers.host).hostname === 'other-server-test.blahim.com';
      proxy.web(req, res, {target: 'http://127.0.0.1:' + dcs[other ? 'other.example.org' : 'dc.example.org'].port});
    },
    routeSocket(req, socket, head) {
      assert(['/discovered/ws?route=home', '/rotated/ws?route=home', '/other/ws?route=home'].includes(req.url));
      const {port} = dcs[req.url.startsWith('/other/') ? 'other.example.org' : 'dc.example.org'];
      // Teleblah answers at this path alone; the public ones are the proxy's.
      req.url = '/apiws';
      proxy.ws(req, socket, head, {target: 'ws://127.0.0.1:' + port});
    }
  });
  const {browser} = fixture;
  const page = await fixture.openPage();
  const host = new URL(origin).hostname;
  const signedDC = await fixture.setupDC('dc.example.org', page, {host, path: '/discovered/ws?route=home'});
  await fixture.setupDC('other.example.org', page, {host, path: '/other/ws?route=home'});
  await page.reload();
  const words = await createAccount(page, {name: 'alice', firstName: 'Alice'});
  const first = await page.evaluate(() => window.rootScope.managers.appAccountManager.blahIdentity({action: 'inspect'}));
  assert.equal(first.identity.holder, true);
  const identityID = first.identity.id, userId = first.identity.account;
  console.log('PASS seed-based setup, hosted signup with word verification and custody.');
  await page.reload(); await page.locator('#page-chats').waitFor();
  if(process.env.BLAH_TEST_DEVICE_LINK === '1') {
    await checkDeviceLink({browser, page, origin, signedDC, identityID, userId});
    await checkSessionTermination(page);
  }
  if(process.env.BLAH_TEST_MENUS_ONLY === '1') await checkChatMenus({page, expect});
  if(diagnostics.length) {
    const failures = await page.evaluate(async() => (await window.collectLogs())
      .filter((entry) => entry.args?.[0] === 'rpc error' && entry.args?.[1]?.error_message === 'METHOD_NOT_FOUND')
      .map((entry) => ({method: entry.args[2]?.humanReadable, error: entry.args[1].error_message})));
    console.log('Unsupported UI RPCs: ' + JSON.stringify(failures));
  }
  const recovered = await signInWords({browser, origin, domain: 'alice.id.example', words, http: testHttp});
  const restored = await inspectIdentity(recovered.page);
  assert.equal(restored.identity.id, identityID);
  assert.equal(restored.identity.account, userId);
  const retiredDevice = restored.identity.devices.find((device) => device.current).id;
  assert.notEqual(retiredDevice, first.identity.devices.find((device) => device.current).id);
  await logoutAndCheck(recovered.page);
  await expect.poll(async() => (await sessionDevices(page)).length).toBe(1);
  await recovered.context.close();
  const next = await signInWords({browser, origin, domain: 'alice.id.example', words, http: testHttp});
  await expect.poll(async() => (await inspectIdentity(next.page)).identity.devices.some((device) => device.id === retiredDevice)).toBe(false);
  console.log('PASS recovery-word sign-in, ordinary logout custody deletion, and background pruning of the retired device.');
  await checkChatIdentity({page, recovery: next.page, publishProfile});
  await checkCommunityIdentity({page, publishProfile});
  await checkCreateChat({page});
  await next.context.close();
  const operator = await signInWords({browser, origin, domain: 'dc.example.org', words: signedDC.words, http: testHttp});
  const operatorIdentity = (await inspectIdentity(operator.page)).identity;
  assert.equal(operatorIdentity.account, '777000');
  assert.equal(operatorIdentity.id, signedDC.id);
  assert.equal(operatorIdentity.holder, true);
  // The ephemeral setup device never had a session and is not retired. Holders keep it.
  await expect.poll(async() => (await inspectIdentity(operator.page)).identity.devices.length).toBe(2);
  await operator.context.close();
  console.log('PASS DC operator sign-in with words and apex publication.');
  await page.locator('.sidebar-tools-button').click();
  await page.getByRole('menuitem', {name: 'Settings', exact: true}).click();
  await expect(page.getByText('My Stars', {exact: true})).toHaveCount(0);
  await expect(page.getByText('My Grams', {exact: true})).toHaveCount(0);
  console.log('PASS stock Settings without unsupported commerce balance requests.');
  assert.equal(diagnostics.length, 0, diagnostics.join('\n'));
  console.log('PASS seed-based setup, hosted signup with word verification, opaque custody reload, and recovery-word login with a fresh device.');
} catch(error) {
  await fixture.reportFailure();
  throw error;
} finally {
  await fixture.close();
}
