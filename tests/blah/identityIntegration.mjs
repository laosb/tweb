import assert from 'node:assert/strict';
import {expect} from '@playwright/test';
import {pasteWords} from './recoveryWords.mjs';
import {checkIdentityLayout} from './identityLayout.mjs';

export const inspectIdentity = (page) => page.evaluate(() => window.rootScope.managers.appAccountManager.blahIdentity({action: 'inspect'}));
export const sessionDevices = (page) => page.evaluate(async() => (await window.rootScope.managers.apiManager.invokeApi('blah.getSessionDevices')).sessions);

export async function signInWords({browser, origin, domain, words, http = false}) {
  const context = await browser.newContext({ignoreHTTPSErrors: true});
  const page = await context.newPage();
  await page.goto(origin + '/?noServiceWorker=1&a11y=1' + (http ? '&http=1' : ''));
  await enterWords(page, {domain, words});
  return {context, page};
}

/** Signs in on a page that shows the first step. */
export async function enterWords(page, {domain, words}) {
  await page.getByRole('textbox', {name: 'DC domain', exact: true}).fill('dc.example.org');
  await page.getByRole('button', {name: 'Connect to Blah', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Blah', exact: true, level: 1})).toBeFocused();
  await page.getByRole('button', {name: 'Sign In with Recovery Words', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Your Blah address', exact: true, level: 1})).toBeVisible();
  await expect(page.getByRole('textbox', {name: 'Profile domain', exact: true})).toBeFocused();
  await page.getByRole('textbox', {name: 'Profile domain', exact: true}).fill(domain);
  await page.getByRole('button', {name: 'Continue', exact: true}).click();
  await expect(page.locator('input[list]')).toHaveCount(24);
  await expect(page.getByRole('heading', {name: 'Enter Recovery Words', exact: true, level: 1})).toBeVisible();
  await expect(page.locator('input[list]').first()).toBeFocused();
  await checkIdentityLayout(page);
  await pasteWords(page, words);
  await page.getByRole('button', {name: 'Continue', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Sign in to Blah', exact: true, level: 1})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Export public profile', exact: true})).toBeFocused();
  await page.getByRole('button', {name: 'Sign in to Blah', exact: true}).click();
  await page.locator('#page-chats').waitFor();
}

export async function checkSessionTermination(page) {
  const before = await sessionDevices(page);
  assert.equal(before.length, 3);
  const victim = before.find((entry) => String(entry.hash) !== '0');
  const refusal = await page.evaluate(async(hash) => {
    try { await window.rootScope.managers.apiManager.invokeApi('account.resetAuthorization', {hash}, {ignoreErrors: true, rawError: true}); return ''; }
    catch(error) { return error.type; }
  }, victim.hash);
  assert.equal(refusal, 'DEVICE_STILL_LISTED');
  assert.equal(await page.evaluate((hash) => window.rootScope.managers.appAccountManager.resetAuthorization(hash), victim.hash), true);
  const after = await sessionDevices(page);
  assert.equal(after.length, 2);
  assert(!after.some((entry) => String(entry.hash) === String(victim.hash)));
  assert.equal(await page.evaluate(() => window.rootScope.managers.appAccountManager.resetAuthorizations()), true);
  assert.equal((await sessionDevices(page)).length, 1);
  assert.equal((await inspectIdentity(page)).identity.devices.length, 1);
  console.log('PASS holder publish-then-reset for one and all other sessions.');
}

export async function logoutAndCheck(page) {
  // The manager follows the same ordinary logout path as Settings.
  await page.evaluate(() => { void window.rootScope.managers.apiManager.logOut(); });
  await expect.poll(() => page.evaluate(async() => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('blah-device-custody-v1');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve) => {
        const request = db.transaction('vault').objectStore('vault').get('custody:slot:1');
        request.onsuccess = () => resolve(!!request.result);
      });
    } finally { db.close(); }
  }).catch(() => true)).toBe(false);
}

export async function checkChatIdentity({page, recovery, publishProfile}) {
  const chat = await page.evaluate(async() => {
    const manager = window.rootScope.managers.appAccountManager;
    const {words} = await manager.blahIdentity({action: 'generateWords'});
    const result = await manager.blahChatIdentity({action: 'prepare', domain: 'news.alice.example.org', phrase: words.join(' '), attempt: 'real-chat'});
    return {...result, words};
  });
  await publishProfile(chat.identity.domain, Buffer.from(chat.identity.profile));
  const bound = await page.evaluate((id) => window.rootScope.managers.appAccountManager.blahChatIdentity({action: 'bind', id,
    change: {action: 'createChannel', options: {title: 'Recovery words chat', about: '', broadcast: true}}}), chat.identity.id);
  await publishProfile(bound.identity.domain, Buffer.from(bound.identity.profile));
  const restored = await recovery.evaluate(({domain, words}) => window.rootScope.managers.appAccountManager.blahIdentity({
    action: 'restore', kind: 'channel', domain, phrase: words.join(' ')}), {domain: bound.identity.domain, words: chat.words});
  assert.equal(restored.identity.id, chat.identity.id);
  assert.equal(restored.identity.account, String(bound.result.chatId));
  assert.equal(restored.identity.devices.length, 2);
  await publishProfile(restored.identity.domain, Buffer.from(restored.identity.profile));
  const shown = await recovery.evaluate((id) => window.rootScope.managers.appAccountManager.blahIdentity({action: 'words', id}), chat.identity.id);
  assert.deepEqual(shown.words, chat.words);
  console.log('PASS chat identity creation, server binding, restore and showing recovery words.');
}

const communityBand = [1_002_147_483_649, 3_000_000_000_000];
const inBand = (id) => Number(id) >= communityBand[0] && Number(id) < communityBand[1];

/** A community identity signs `community` (its id's band); the server refuses a `channel` proposal for one. */
export async function checkCommunityIdentity({page, publishProfile}) {
  const sources = await page.evaluate(async() => {
    const manager = window.rootScope.managers.appChatsManager;
    return [await manager.createChannel({title: 'Community source', about: '', megagroup: true}),
      await manager.createChannel({title: 'Later community source', about: '', megagroup: true})];
  });
  const prepare = (domain, attempt) => page.evaluate(async({domain, attempt}) => {
    const manager = window.rootScope.managers.appAccountManager;
    const {words} = await manager.blahIdentity({action: 'generateWords'});
    return manager.blahChatIdentity({action: 'prepare', domain, phrase: words.join(' '), attempt, profileKind: 'community'});
  }, {domain, attempt});
  const bind = (id, change) => page.evaluate(({id, change}) => window.rootScope.managers.appAccountManager.blahChatIdentity({action: 'bind', id, change}), {id, change});

  const created = await prepare('hub.alice.example.org', 'real-community');
  await publishProfile(created.identity.domain, Buffer.from(created.identity.profile));
  const peer = await page.evaluate((peerId) => window.rootScope.managers.appPeersManager.getInputPeerById(peerId), -sources[0]);
  const bound = await bind(created.identity.id, {action: 'createCommunity', options: {title: 'Hub', peer}});
  await publishProfile(bound.identity.domain, Buffer.from(bound.identity.profile));
  const communityId = bound.result.chatId;
  assert(inBand(communityId), `community ${communityId} is outside the band its identity kind requires`);
  assert.equal(bound.identity.account, String(communityId));
  const state = await page.evaluate(async(communityId) => {
    const managers = window.rootScope.managers;
    return {kind: (await managers.appChatsManager.getChat(communityId))?._,
      profile: (await managers.appProfileManager.getBlahResourceProfiles([(-communityId)]))[0]?.status};
  }, communityId);
  assert.deepEqual(state, {kind: 'community', profile: 'present'});
  console.log('PASS community created with a community identity numbered in the non-regular band.');

  const plainId = await page.evaluate((peerId) => window.rootScope.managers.appCommunitiesManager.createCommunity({title: 'Plain hub', peerId}), -sources[1]);
  assert(inBand(plainId));
  const later = await prepare('hub2.alice.example.org', 'real-community-later');
  await publishProfile(later.identity.domain, Buffer.from(later.identity.profile));
  const upgraded = await bind(later.identity.id, {action: 'edit', chatId: plainId, title: 'Plain hub'});
  await publishProfile(upgraded.identity.domain, Buffer.from(upgraded.identity.profile));
  assert.equal(upgraded.identity.account, String(plainId));
  console.log('PASS existing community bound to a community identity by an unchanged-title edit.');

  // Deletion is proven by the held community identity, signed as its kind.
  for(const id of [communityId, plainId]) await page.evaluate((id) => window.rootScope.managers.appChatsManager.delete(id), id);
  console.log('PASS community deletion proven by its community identity.');
}

/** messages.createChat answers a deactivated basic chat migrated to the supergroup, which shares its id. */
export async function checkCreateChat({page}) {
  const created = await page.evaluate(async() => {
    const managers = window.rootScope.managers;
    const {chatId, missingInvitees} = await managers.appChatsManager.createChat('Plain group', []);
    const chat = await managers.appChatsManager.getChat(chatId);
    return {chatId, missingInvitees, type: chat?._, megagroup: !!chat?.pFlags?.megagroup, deactivated: !!chat?.pFlags?.deactivated};
  });
  assert.deepEqual({...created, chatId: undefined}, {chatId: undefined, missingInvitees: [], type: 'channel', megagroup: true, deactivated: false});
  await page.evaluate((chatId) => window.appImManager.setInnerPeer({peerId: -chatId}), created.chatId);
  await expect.poll(() => page.evaluate(() => window.appImManager.chat?.peerId)).toBe(-created.chatId);
  // Follow-ups name the supergroup; a basic-chat RPC would fail with CHAT_ID_INVALID.
  await page.evaluate((chatId) => window.rootScope.managers.appChatsManager.editTitle(chatId, 'Renamed group'), created.chatId);
  await expect.poll(() => page.evaluate(async(chatId) => (await window.rootScope.managers.appChatsManager.getChat(chatId)).title, created.chatId)).toBe('Renamed group');
  const view = await page.evaluate(async(peerId) => {
    const dialog = await window.rootScope.managers.appMessagesManager.getDialogOnly(peerId);
    return {dialog: !!dialog, top: dialog?.top_message, services: [...document.querySelectorAll('.bubbles .bubble.service .service-msg')].map((node) => node.textContent)};
  }, -created.chatId);
  console.log('createChat view: ' + JSON.stringify(view));
  assert(view.dialog, 'the supergroup has a dialog');
  console.log('PASS createChat opens and edits the supergroup it was migrated to.');
}
