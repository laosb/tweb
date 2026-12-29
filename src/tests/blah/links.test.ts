// @vitest-environment jsdom
/*
 * Which hosts a Blah build opens itself, and which prefix it writes before a username. The DC's
 * own web origin (`me_url_prefix`) and `blah.ing` are internal, each matched exactly: a name below
 * a DC's domain is a profile domain, never a username. An ordinary Telegram build knows neither.
 */

import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  blah: {discovery: true} as object | undefined,
  homes: {1: 'dc.example.org', 2: 'other.example.net'} as Record<number, string>,
  slot: 1,
  store: new Map<string, unknown>(),
  listeners: [] as ((config: {me_url_prefix: string}) => void)[]
}));

vi.mock('@config/blah', () => ({
  get default() { return mocks.blah; },
  getBlahConfig: (slot: number) => mocks.blah && mocks.homes[slot] ? {home: {domain: mocks.homes[slot]}} : undefined
}));
vi.mock('@lib/blah/vault', () => ({
  stored: vi.fn(async(key: string, value?: unknown) => {
    if(value === undefined) return mocks.store.get(key);
    mocks.store.set(key, value);
    return value;
  })
}));
vi.mock('@lib/rootScope', () => ({
  default: {addEventListener: (name: string, listener: any) => name === 'config' && mocks.listeners.push(listener)}
}));
vi.mock('@lib/accounts/getCurrentAccount', () => ({getCurrentAccount: () => mocks.slot}));

type Links = typeof import('@lib/blah/links');
let links: Links;
let matchTelegramUrlHost: typeof import('@lib/richTextProcessor/matchTelegramUrlHost').default;
let wrapUrl: typeof import('@lib/richTextProcessor/wrapUrl').default;
let isUsernameValid: typeof import('@lib/richTextProcessor/validators').isUsernameValid;

const HANDLERS = ['im', 'joinchat', 'addlist'];

beforeEach(async() => {
  vi.resetModules();
  mocks.blah = {discovery: true};
  mocks.slot = 1;
  mocks.store.clear();
  mocks.listeners.length = 0;
  for(const name of HANDLERS) (window as any)[name] = () => {};
  links = await import('@lib/blah/links');
  matchTelegramUrlHost = (await import('@lib/richTextProcessor/matchTelegramUrlHost')).default;
  wrapUrl = (await import('@lib/richTextProcessor/wrapUrl')).default;
  isUsernameValid = (await import('@lib/richTextProcessor/validators')).isUsernameValid;
});

afterEach(() => {
  for(const name of HANDLERS) delete (window as any)[name];
});

const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('parseMeUrlPrefix', () => {
  test.each([
    ['https://web.example.org/', 'https://web.example.org/'],
    ['https://web.example.org', 'https://web.example.org/'],
    ['https://WEB.example.org/', 'https://web.example.org/'],
    ['https://web.example.org:8443/', 'https://web.example.org:8443/']
  ])('takes %s', (prefix, expected) => {
    expect(links.parseMeUrlPrefix(prefix)).toBe(expected);
  });

  test.each([
    'http://web.example.org/',
    'https://web.example.org/u/',
    'https://web.example.org/?x=1',
    'https://web.example.org/?',
    'https://web.example.org/#x',
    'https://user@web.example.org/',
    'https://user:pw@web.example.org/',
    'web.example.org',
    '',
    'tg://resolve'
  ])('refuses %s', (prefix) => {
    expect(links.parseMeUrlPrefix(prefix)).toBeUndefined();
  });
});

describe('the Blah link hosts', () => {
  test('are blah.ing and the home domain until the DC names its prefix', () => {
    expect(links.blahLinkHosts()).toEqual(['blah.ing', 'dc.example.org']);
    expect(links.blahLinkPrefix()).toBe('https://dc.example.org/');
  });

  test('follow the DC\'s me_url_prefix, per slot, and remember it per DC domain', () => {
    links.setMeUrlPrefix(1, 'https://web.example.org/');
    expect(links.blahLinkHosts()).toEqual(['blah.ing', 'web.example.org']);
    expect(links.blahLinkHosts(2)).toEqual(['blah.ing', 'other.example.net']);
    expect(mocks.store.get('me-url:dc.example.org')).toBe('https://web.example.org/');
  });

  test('ignore a prefix that is no bare https origin', () => {
    links.setMeUrlPrefix(1, 'https://evil.example.com/path/');
    links.setMeUrlPrefix(1, 'http://evil.example.com/');
    expect(links.blahLinkHosts()).toEqual(['blah.ing', 'dc.example.org']);
    expect(mocks.store.size).toBe(0);
  });

  test('read a remembered prefix before the first help.getConfig', async() => {
    mocks.store.set('me-url:dc.example.org', 'https://stored.example.org/');
    links.blahLinkHosts();
    await settle();
    expect(links.blahLinkPrefix()).toBe('https://stored.example.org/');
  });

  test('in a tab, follow the config its account hears', async() => {
    links.blahLinkHosts();
    await settle();
    mocks.slot = 2;
    for(const listener of mocks.listeners) listener({me_url_prefix: 'https://web.example.net/'});
    expect(links.blahLinkPrefix()).toBe('https://web.example.net/');
    expect(links.blahLinkPrefix(1)).toBe('https://dc.example.org/');
  });

  test('are blah.ing alone without a home', () => {
    mocks.slot = 3;
    expect(links.blahLinkHosts()).toEqual(['blah.ing']);
    expect(links.blahLinkPrefix()).toBe('https://blah.ing/');
  });
});

describe('a Blah build', () => {
  beforeEach(() => {
    links.setMeUrlPrefix(1, 'https://web.example.org/');
  });

  test.each([
    ['https://blah.ing/alice', 'im'],
    ['https://web.example.org/alice', 'im'],
    ['https://WEB.example.org/alice', 'im'],
    ['https://web.example.org/+AbCdEf', 'joinchat'],
    ['https://blah.ing/+AbCdEf', 'joinchat'],
    ['https://web.example.org/addlist/slug', 'addlist'],
    ['https://web.example.org/c/123/45', 'im'],
    ['https://web.example.org/alice/7/45', 'im'],
    ['https://t.me/alice', 'im'],
    ['https://alice.t.me/', 'im']
  ])('opens %s itself', (url, onclick) => {
    expect(matchTelegramUrlHost(new URL(url))).toBeTruthy();
    expect(wrapUrl(url).onclick).toBe(onclick);
  });

  test.each([
    'https://evil.web.example.org/alice',
    'https://alice.web.example.org/',
    'https://web.example.org.evil.com/alice',
    'https://alice.blah.ing/',
    'https://blah.ing.evil.com/alice',
    'https://user@web.example.org/alice',
    'https://web.example.org@evil.com/alice',
    'http://web.example.org/alice',
    'http://blah.ing/alice',
    'https://web.example.org:8443/alice',
    'https://dc.example.org/alice' // the home domain only stands in until the DC names its origin
  ])('leaves %s external', (url) => {
    expect(matchTelegramUrlHost(new URL(url))).toBeUndefined();
    expect(wrapUrl(url).onclick).toBeUndefined();
  });

  test('resolves a domain username in the path', async() => {
    const {default: addAnchorListener} = await import('@helpers/addAnchorListener');
    let received!: string[];
    addAnchorListener({name: 'im', callback: ({pathnameParams}) => received = pathnameParams});
    const anchor = document.createElement('a');
    anchor.href = 'https://web.example.org/alice.example.com';
    expect(wrapUrl(anchor.href).onclick).toBe('im');
    (window as any).im(anchor);
    expect(received).toEqual(['alice.example.com']);
    expect(isUsernameValid(received[0])).toBe(true);
  });

  test('composes links on the DC\'s origin', () => {
    expect(links.blahLinkPrefix()).toBe('https://web.example.org/');
    expect(links.blahShortLinkPrefix()).toBe('web.example.org/');
    expect(links.blahShortLink('https://web.example.org/+AbCdEf')).toBe('web.example.org/+AbCdEf');
    expect(links.blahShortLink('https://blah.ing/+AbCdEf')).toBe('blah.ing/+AbCdEf');
  });
});

describe('an ordinary Telegram build', () => {
  beforeEach(() => {
    mocks.blah = undefined;
  });

  test.each([
    'https://blah.ing/alice',
    'https://dc.example.org/alice',
    'https://web.example.org/alice'
  ])('leaves %s external', (url) => {
    links.setMeUrlPrefix(1, 'https://web.example.org/');
    expect(links.isBlahLinkHost(new URL(url))).toBe(false);
    expect(matchTelegramUrlHost(new URL(url))).toBeUndefined();
    expect(wrapUrl(url).onclick).toBeUndefined();
  });

  test('reads Telegram hosts as upstream does', () => {
    expect(matchTelegramUrlHost(new URL('https://t.me/durov'))).toEqual({prefix: undefined});
    expect(matchTelegramUrlHost(new URL('https://durov.t.me/'))).toEqual({prefix: 'durov'});
    expect(wrapUrl('https://t.me/+AbCdEf').onclick).toBe('joinchat');
  });
});
