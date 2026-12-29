import addAnchorListener, {setLinkHandler} from '@helpers/addAnchorListener?widget-original';
import {allowsWidgetAnchor, isWidgetExternalUrl} from '@/widget/linkPolicy';
import cancelEvent from '@helpers/dom/cancelEvent';
import setBlankToAnchor from '@lib/richTextProcessor/setBlankToAnchor';
export {MASKED_LINK_OPENED_EVENT, UNSAFE_ANCHOR_LINK_TYPES, getAnchorCallbackName, getHandlingAnchor, isMaskedAnchor, isMaskedLink, listenForMaskedAnchorAuxClicks, setLinkHandler} from '@helpers/addAnchorListener?widget-original';

const addWidgetAnchorListener: typeof addAnchorListener = (options) => {
  addAnchorListener(options);
  const key = (options.protocol ? options.protocol + '_' : '') + options.name;
  const handler = (window as any)[key];
  if(typeof(handler) !== 'function') throw new Error('WIDGET_RESTRICTION_TARGET_MISSING: ' + key);
  // Re-registered by name, so the guarded handler replaces the original in every
  // window the client's links run in, a Document PiP window's included.
  setLinkHandler(key, (element?: HTMLAnchorElement, event?: Event) => {
    if(!allowsWidgetAnchor(options.name, options.protocol, element?.href)) return cancelEvent(event);
    try { new URL(element!.href); } catch(err) { return cancelEvent(event); }
    if(options.name === 'showMaskedAlert' && isWidgetExternalUrl(element!.href)) setBlankToAnchor(element!);
    return handler(element, event);
  });
};
export default addWidgetAnchorListener;
