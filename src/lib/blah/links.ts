import blah, {getBlahConfig} from '@config/blah';
import {IS_WORKER} from '@helpers/context';
import {getCurrentAccount} from '@lib/accounts/getCurrentAccount';
import {stored} from '@lib/blah/vault';

/**
 * The hosts whose links a Blah build opens itself, besides upstream's `t.me` and `telegram.me`:
 * `blah.ing`, which older messages and invites still carry, and the web origin of the slot's DC,
 * which `help.getConfig` names in `me_url_prefix` (Teleblah `BlahLinks`). Both match exactly,
 * never as a parent: a name below a DC's domain is a profile domain, not a username.
 *
 * The prefix is remembered per DC domain, in memory and in the vault (`me-url:<domain>`), so links
 * parse before the first `help.getConfig` answer of a load. Until a DC has answered once, its
 * home domain stands in for it.
 */
export const BLAH_LINK_HOST = 'blah.ing';

const prefixes = new Map<string, string>();
const loading = new Set<string>();
let following = false;

/** `https://<host>/` when `prefix` is a bare https origin, else undefined. */
export function parseMeUrlPrefix(prefix: string) {
  let url: URL;
  try {
    url = new URL(prefix);
  } catch(err) {
    return;
  }

  if(
    url.protocol !== 'https:' || url.username || url.password || !url.hostname ||
    url.pathname !== '/' || url.search || url.hash || prefix.includes('?') || prefix.includes('#')
  ) {
    return;
  }

  return `https://${url.host}/`;
}

function currentSlot(): number {
  return IS_WORKER ? 1 : getCurrentAccount();
}

function homeDomain(slot: number) {
  return getBlahConfig(slot)?.home?.domain?.toLowerCase();
}

/** Takes the DC's `me_url_prefix` for this slot's home; a prefix that is no bare https origin is ignored. */
export function setMeUrlPrefix(slot: number, prefix: string, persist = true) {
  const domain = homeDomain(slot);
  const parsed = domain && parseMeUrlPrefix(prefix);
  if(!parsed || prefixes.get(domain) === parsed) {
    return;
  }

  prefixes.set(domain, parsed);
  loading.add(domain); // a stored value read later must not overwrite this one
  if(persist) {
    stored('me-url:' + domain, parsed).catch(() => {});
  }
}

/** Reads the remembered prefix once, and in a tab follows the DC's later `help.getConfig` answers. */
function load(domain: string) {
  if(!loading.has(domain)) {
    loading.add(domain);
    stored<string>('me-url:' + domain).then((value) => {
      const parsed = value && parseMeUrlPrefix(value);
      if(parsed && !prefixes.has(domain)) prefixes.set(domain, parsed);
    }, () => {});
  }

  if(!following && !IS_WORKER) {
    following = true;
    // the tab hears its own account's config, which a worker fetched (and stored) for it
    import('@lib/rootScope').then(({default: rootScope}) => {
      rootScope.addEventListener('config', (config) => setMeUrlPrefix(getCurrentAccount(), config.me_url_prefix, false));
    }, () => {});
  }
}

/** `https://<host>/` of the slot's DC, the prefix Blah puts before a username. */
export function blahLinkPrefix(slot = currentSlot()) {
  const domain = homeDomain(slot);
  if(!domain) {
    return `https://${BLAH_LINK_HOST}/`;
  }

  load(domain);
  return prefixes.get(domain) ?? `https://${domain}/`;
}

/** `blahLinkPrefix` without its scheme, as upstream writes `t.me/`. */
export function blahShortLinkPrefix(slot?: number) {
  return blahLinkPrefix(slot).slice('https://'.length);
}

/** A link the server composed, without its scheme, whatever host it names. */
export function blahShortLink(link: string) {
  return link.replace(/^https:\/\//i, '');
}

/** The Blah hosts of the slot, each matched exactly. */
export function blahLinkHosts(slot?: number) {
  const host = new URL(blahLinkPrefix(slot)).host;
  return host === BLAH_LINK_HOST ? [BLAH_LINK_HOST] : [BLAH_LINK_HOST, host];
}

/** Whether `url` is an https link on one of `blahLinkHosts` itself: no subdomain, no userinfo. */
export function isBlahLinkHost(url: URL, slot?: number) {
  return !!blah && url?.protocol === 'https:' && !url.username && !url.password &&
    blahLinkHosts(slot).includes(url.host.toLowerCase());
}
