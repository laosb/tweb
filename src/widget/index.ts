import getPeerActiveUsernames from '@appManagers/utils/peers/getPeerActiveUsernames';
import type {Chat, HelpSupport, MessagesChatFull} from '@layer';
import type {AuthState} from '@types';
import blah from '@config/blah';
import rootScope from '@lib/rootScope';
import AccountController from '@lib/accounts/accountController';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {getCurrentAccount} from '@lib/accounts/getCurrentAccount';
import appNavigationController from '@components/appNavigationController';
import {readGroup, readToken} from '@/widget/config';
import {restrictToSupport} from '@/widget/restrictions';
import {applyWidgetTheme} from '@/widget/theme';
import {widgetRevision} from '@/widget/revision';
import I18n, {LangPackKey} from '@lib/langPack';
import {loadWidgetLanguage} from '@/widget/langPack';
import {warmDeferredScreens} from '@/widget/deferred/warm';
import '@/widget/style.scss';

const AUTH_ERRORS = new Set(['ACCESS_TOKEN_INVALID', 'ACCESS_TOKEN_EXPIRED', 'AUTH_KEY_UNREGISTERED', 'MANAGED_ACCOUNT_REQUIRED']);
const GROUP_UNAVAILABLE_ERRORS = new Set([
  'CHAT_ID_INVALID', 'CHAT_INVALID', 'CHAT_FORBIDDEN',
  'CHANNEL_INVALID', 'CHANNEL_PRIVATE', 'CHANNEL_FORBIDDEN', 'PEER_ID_INVALID'
]);

function errorText(code: string): LangPackKey {
  if(AUTH_ERRORS.has(code) || code?.startsWith('USER_MIGRATE_')) {
    return 'BfbTokenInvalid';
  }
  if(code === 'STARTUP_TIMEOUT') return 'BfbConnectingTimeout';
  if(code === 'SUPPORT_UNAVAILABLE') return 'BfbSupportUnavailable';
  return 'BfbConnectionFailed';
}

/** The spinner widget/index.html shows before any script runs; in-progress statuses keep it. */
function spinner() {
  const element = document.createElement('span');
  element.className = 'widget-spinner';
  element.setAttribute('aria-hidden', 'true');
  return element;
}

/** The only UI before the chat opens: a status line, or an error with a retry. Never a login form. */
function showStatus(key: LangPackKey, state?: 'busy' | 'error') {
  const error = state === 'error';
  const container = document.getElementById('widget')!;
  const message = document.createElement('p');
  I18n._i18n(message, key);
  message.setAttribute('role', error ? 'alert' : 'status');
  container.replaceChildren(...(state === 'busy' ? [spinner()] : []), message);
  if(error) {
    const retry = document.createElement('button');
    retry.type = 'button';
    I18n._i18n(retry, 'BfbReconnect');
    retry.addEventListener('click', () => location.reload());
    container.append(retry);
  }
}

function logOut() {
  showStatus('BfbSigningOut', 'busy');
  return rootScope.managers.apiManager.logOut();
}

/**
 * Opening the chat waits for this peer-independent configuration; a new session would
 * otherwise request it only after the support lookup. The managers deduplicate and cache
 * it, so the chat's own requests reuse these, and a late result has no visible effect.
 */
const CHAT_CONFIG = ['getConfig', 'getAppConfig', 'getPeerColors', 'getPeerProfileColors'] as const;
function prefetchChatConfig(apiManager: Record<typeof CHAT_CONFIG[number], () => unknown>) {
  for(const method of CHAT_CONFIG) {
    Promise.resolve().then(() => apiManager[method]()).catch(() => {});
  }
}

/**
 * Runs instead of the auth flow: the URL fragment's managed-account token is the only
 * credential, revalidated on every load, and the client then shows one conversation
 * with the home DC's support account. Returns once the chat is open or a status shows.
 */
export async function startWidget(authState: AuthState) {
  console.info('Blah widget', widgetRevision());
  document.body.classList.add('blah-widget');
  const token = readToken(location.hash);
  const group = readGroup(location.hash);
  // A token or group change runs the same path as a fresh load.
  window.addEventListener('hashchange', () => {
    if(readToken(location.hash) !== token || readGroup(location.hash) !== group) location.reload();
  });
  // Logging out reloads without the fragment; keep the replacement token for that load.
  const reload = appNavigationController.reload.bind(appNavigationController);
  appNavigationController.reload = (url?: boolean | URL) => {
    if(url instanceof URL) url.hash = location.hash;
    reload(url === true ? undefined : url);
  };

  const managers = bindManagersToSession(rootScope.managers);
  const language = loadWidgetLanguage();
  const signedIn = authState._ === 'authStateSignedIn';
  if(!blah!.widget!.param) {
    showStatus('BfbNotConfigured');
    return;
  }
  if(!token) {
    if(signedIn) await logOut();
    else showStatus('BfbTokenRequired');
    return;
  }
  showStatus('BfbConnecting', 'busy');
  // Keep partially constructed chat UI hidden and unfocusable until every stage succeeds.
  const chats = document.getElementById('page-chats')!;
  chats.inert = true;
  document.body.classList.add('widget-starting');
  const attempt = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      attempt.abort();
      reject(new Error('STARTUP_TIMEOUT'));
    }, 45_000);
  });
  try {
    await Promise.race([timeout, (async() => {
      // The language pack loads alongside the token stages (it needs no authorization)
      // and is awaited before anything else renders: the chat and every status below.
      // `<user id>:<secret>`: another account's session goes before this one signs in.
      const {userId} = await AccountController.get(getCurrentAccount());
      attempt.signal.throwIfAborted();
      if(signedIn && String(userId) !== token.split(':')[0]) {
        await language;
        attempt.signal.throwIfAborted();
        await logOut();
        return;
      }
      // A restored session is already this account's, so its support lookup overlaps the
      // revalidation. Its result is used only after the token succeeds; on any failure
      // the ordinary request below runs after it. A new session must sign in first.
      const early = !signedIn || group === null ? undefined :
        group !== undefined ?
          managers.apiManager.invokeApi('messages.getFullChat', {chat_id: group}, {ignoreErrors: true}).catch((): undefined => undefined) :
          managers.apiManager.invokeApi('help.getSupport', {}, {ignoreErrors: true}).catch((): undefined => undefined);
      // Also for a restored session: a revoked or rotated token must not reopen the chat.
      await managers.appAccountManager.importManagedAccountAuthorization(token);
      attempt.signal.throwIfAborted();
      if(group === null) {
        throw new Error('SUPPORT_UNAVAILABLE');
      }
      prefetchChatConfig(managers.apiManager);
      let peerId: PeerId;
      let usernames: string[];
      if(group !== undefined) {
        let result: MessagesChatFull;
        try {
          result = (await early as MessagesChatFull | undefined) ??
            await managers.apiManager.invokeApi('messages.getFullChat', {chat_id: group});
        } catch(error) {
          if(GROUP_UNAVAILABLE_ERRORS.has((error as ApiError)?.type)) {
            throw new Error('SUPPORT_UNAVAILABLE');
          }
          throw error;
        }
        attempt.signal.throwIfAborted();
        const chat = result.chats?.find((item): item is Chat.channel => item._ === 'channel' && item.id === group);
        if(!chat || !chat.pFlags?.megagroup || chat.pFlags.broadcast || chat.pFlags.left || chat.pFlags.monoforum || chat.pFlags.forum) {
          throw new Error('SUPPORT_UNAVAILABLE');
        }
        await managers.appChatsManager.saveApiChats(result.chats);
        if(result.users?.length) await managers.appUsersManager.saveApiUsers(result.users);
        attempt.signal.throwIfAborted();
        peerId = chat.id.toPeerId(true);
        usernames = getPeerActiveUsernames(chat);
      } else {
        const result = (await early as HelpSupport | undefined) ?? await managers.apiManager.invokeApi('help.getSupport', {});
        attempt.signal.throwIfAborted();
        const user = result.user;
        await managers.appUsersManager.saveApiUser(user);
        attempt.signal.throwIfAborted();
        if(user._ !== 'user' || user.pFlags?.deleted || user.id === +token.split(':')[0]) {
          throw new Error('SUPPORT_UNAVAILABLE');
        }
        peerId = user.id.toPeerId(false);
        usernames = getPeerActiveUsernames(user);
      }
      await language;
      attempt.signal.throwIfAborted();
      const appImManager = restrictToSupport(peerId, usernames);
      const {bootstrapIm} = await import('@/pages/bootstrapIm');
      attempt.signal.throwIfAborted();
      await bootstrapIm();
      attempt.signal.throwIfAborted();
      applyWidgetTheme();
      await appImManager.setInnerPeer({peerId});
      attempt.signal.throwIfAborted();
      // Without the opt-in a11y layer, the history is otherwise not keyboard-scrollable.
      appImManager.chat.bubbles.scrollable.container.tabIndex = 0;
      document.getElementById('widget')!.replaceChildren();
      chats.inert = false;
      document.body.classList.remove('widget-starting');
      warmDeferredScreens();
    })()]);
  } catch(error) {
    // Pending RPCs may still settle. They must neither advance startup nor clear this status.
    attempt.abort();
    // Bounded by its own deadline, which a startup timeout has already passed.
    await language;
    const code = (error as ApiError)?.type || (error as Error)?.message;
    if(AUTH_ERRORS.has(code) && signedIn) {
      await logOut();
      return;
    }
    showStatus(errorText(code), 'error');
  } finally {
    clearTimeout(timer);
  }
}
