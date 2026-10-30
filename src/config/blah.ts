import {restoreDC, savedDC} from '@lib/blah/discovery';
import {widgetBlahConfig} from '@/widget/config';

export type BlahConfig = {
  discovery?: boolean,
  profileHostingDomain?: string,
  /** The application's Diem profile domain and decimal int64 build, for initConnection params. */
  application?: {domain?: string, version?: string},
  expiresAt?: string,
  profileDigest?: string,
  /**
   * `identity` is the pin: the DC's current identity ID, the `dc` of every runtime call. `authority` is the
   * DC's first ID, the namespace's permanent authority and the slot's storage binding; absent means `identity`
   * (an operator bootstrap). `predecessor`: the ID the DC succeeded, while homes may still name it.
   */
  home?: {domain: string, identity: string, generation: string, authority?: string, predecessor?: string},
  /** The support widget build: pins from its own document, `param` absent when they are invalid. */
  widget?: {param?: string, lang?: string},
  /** Application credentials that are not built in, i.e. the widget's. */
  app?: {id: number, hash: string},
  defaultDcId: number,
  dcs: {
    id: number,
    url: string,
    /** Where file connections go instead (lib/blah/mediaEndpoint), when the DC's profile lists such an endpoint. */
    mediaUrl?: string,
    rsaKey: {modulus: string, exponent: string}
  }[]
};

// Replaced at build time. Undefined in ordinary Telegram builds.
declare const __BLAH_CONFIG__: BlahConfig | undefined;
declare const __BLAH_WIDGET__: boolean;
const blah = __BLAH_WIDGET__ ? widgetBlahConfig() : __BLAH_CONFIG__;
export default blah;

// Several accounts can share a worker, but never a discovery configuration.
const accounts = new Map<number, BlahConfig>();
const ready = new Map<number, Promise<void>>();
export const blahStartupErrors = new Map<number, string>();

export function getBlahConfig(slot = 1): BlahConfig | undefined {
  return blah?.discovery ? accounts.get(slot) : blah;
}

export function setBlahConfig(slot: number, config: BlahConfig) {
  accounts.set(slot, config);
}

/** Each worker verifies the saved public profile before touching a home or transport. */
export function ensureBlahConfig(slot = 1): Promise<void> {
  if(!blah?.discovery || accounts.has(slot)) return Promise.resolve();
  let pending = ready.get(slot);
  if(!pending) {
    // Keep discovery in the static worker graph. Re-importing its entry chunk
    // without the worker URL's parameters would replace its connected port.
    pending = (async() => {
      // A fresh slot renders sign-in without dialing. Selection reloads into a
      // worker keyed by the new profile set, before any transport can be reused.
      if(!await savedDC(slot)) return new Promise<void>(() => {});
      setBlahConfig(slot, await restoreDC(slot));
    })().catch((error) => { ready.delete(slot); throw error; });
    ready.set(slot, pending);
  }
  return pending;
}

export function getBlahDc(dcId: number, slot = 1) {
  const config = getBlahConfig(slot);
  if(blah?.discovery && (!config?.home || BigInt(config.expiresAt!) <= BigInt(Math.floor(Date.now() / 1000)))) {
    throw new Error('Connect to your DC to refresh its public profile.');
  }
  if(config?.home && dcId !== 1) throw new Error('Blah homes use DC1; numeric migration is not a home change');
  // The widget dials only the pinned DC; a missing pin must never fall back to Telegram.
  if(config?.widget) {
    const dc = config.dcs.find((dc) => dc.id === dcId);
    if(!dc) throw new Error('WIDGET_DC_MISMATCH');
    return dc;
  }
  return config?.dcs.find((dc) => dc.id === dcId) ?? config?.dcs[0];
}
