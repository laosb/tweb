// @vitest-environment jsdom
/*
 * A mention is drawn as a link the client composes itself: on a Blah build it names the DC's own
 * origin (`me_url_prefix`), on an ordinary Telegram build `t.me`, as upstream writes it.
 */

import {stubBrowserGlobals} from '@/tests/helpers/browserGlobals';

const mocks = vi.hoisted(() => ({blah: undefined as object | undefined}));

vi.mock('@config/blah', () => ({
  get default() { return mocks.blah; },
  getBlahConfig: () => mocks.blah && {home: {domain: 'dc.example.org'}}
}));
vi.mock('@lib/blah/vault', () => ({stored: async(): Promise<undefined> => undefined}));
vi.mock('@lib/apiManagerProxy', () => import('@/tests/mocks/stubModule'));
vi.mock('@environment/customEmojiSupport', () => ({default: false}));

let wrapRichText: typeof import('@lib/richTextProcessor/wrapRichText').default;
let links: typeof import('@lib/blah/links');

beforeAll(async() => {
  stubBrowserGlobals();
  (window as any).im = () => {};
  wrapRichText = (await import('@lib/richTextProcessor/wrapRichText')).default;
  links = await import('@lib/blah/links');
});

afterEach(() => {
  mocks.blah = undefined;
});

function mention(text: string) {
  const container = document.createElement('div');
  container.append(wrapRichText(text, {entities: [{_: 'messageEntityMention', offset: 0, length: text.length}]}));
  return container.querySelector<HTMLAnchorElement>('a.mention');
}

test('an ordinary Telegram build links a mention to t.me', () => {
  const link = mention('@durov');
  expect(link!.getAttribute('href')).toBe('https://t.me/durov');
  expect(link!.getAttribute('onclick')).toBe('im(this)');
});

test('a Blah build links a mention to the DC\'s origin, and opens it itself', () => {
  mocks.blah = {discovery: true};
  links.setMeUrlPrefix(1, 'https://web.example.org/');
  const link = mention('@alice.example.com');
  expect(link!.getAttribute('href')).toBe('https://web.example.org/alice.example.com');
  expect(link!.getAttribute('onclick')).toBe('im(this)');
});
