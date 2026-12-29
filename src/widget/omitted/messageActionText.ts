import wrapMessageActionText from '@components/wrappers/messageActionTextNew?widget-original';
import I18n, {i18n} from '@lib/langPack';
import {isExcludedService} from '@/widget/receivedContent';
import isHiddenServiceMessage from '@/widget/hiddenServiceMessage';

if(typeof(wrapMessageActionText) !== 'function') throw new Error('WIDGET_RESTRICTION_TARGET_MISSING: wrapMessageActionTextNew');

// Reply previews can point at a hidden service message too. Keep all other
// formatting and error handling in the upstream wrapper.
const wrap: typeof wrapMessageActionText = (options) => {
  if(isHiddenServiceMessage(options.message)) return Promise.resolve(options.plain ? '' : document.createElement('span')) as any;
  // The other side's client may report a screenshot (messages.sendScreenshotNotification): no text of its own for that.
  if(isExcludedService(options.message) || (options.message._ === 'messageService' && options.message.action?._ === 'messageActionScreenshotTaken')) return Promise.resolve(options.plain ? I18n.format('UnsupportedMessageTitle', true) : i18n('UnsupportedMessageTitle')) as any;
  return wrapMessageActionText(options) as any;
};
export default wrap;
