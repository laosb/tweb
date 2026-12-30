// @vitest-environment jsdom
import generateTitleIcons from '@components/generateTitleIcons';
import wrapEmojiStatus from '@components/wrappers/emojiStatus';
import {getMiddleware} from '@helpers/middleware';
import apiManagerProxy from '@lib/apiManagerProxy';
import {hidePremium} from '@/widget/premiumRestrictions';

vi.mock('@lib/apiManagerProxy', () => ({default: {isPremiumFeaturesHidden: () => false, getPeer: vi.fn()}}));
vi.mock('@components/wrappers/emojiStatus', () => ({default: vi.fn(async() => {
  const element = document.createElement('span');
  element.className = 'emoji-status';
  return element;
})}));

const classes = async(peer: object) => {
  const {elements} = await generateTitleIcons({
    peerId: 2 as PeerId,
    peer: {_: 'user', ...peer} as any,
    wrapOptions: {middleware: getMiddleware().get()}
  });
  return elements.map((element) => element.className).join(' ');
};
const premium = {pFlags: {premium: true}};
const status = {pFlags: {premium: true}, emoji_status: {_: 'emojiStatus', document_id: '1'}};

it('leaves the Premium star and emoji status off names, keeping the verified mark', async() => {
  expect(await classes(premium)).toContain('premium-icon');
  expect(await classes(status)).toContain('emoji-status');
  vi.mocked(wrapEmojiStatus).mockClear();

  hidePremium();
  expect(await classes(premium)).toBe('');
  expect(await classes(status)).toBe('');
  expect(wrapEmojiStatus).not.toHaveBeenCalled();
  expect(await classes({pFlags: {premium: true, verified: true}})).toContain('verified-icon');
});

it('fails closed if upstream removes the check', () => {
  apiManagerProxy.isPremiumFeaturesHidden = undefined!;
  expect(hidePremium).toThrow('WIDGET_RESTRICTION_TARGET_MISSING: isPremiumFeaturesHidden');
});
