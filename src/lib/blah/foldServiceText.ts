import type {Middleware} from '@helpers/middleware';
import {attachClickEvent, simulateClickEvent} from '@helpers/dom/clickEvent';
import {keepFoldCutControlsInert} from '@helpers/dom/onQuoteClick';
import Modes from '@config/modes';
import I18n from '@lib/langPack';
import {makeQuoteCollapsable} from '@lib/richTextProcessor/wrapRichText';
import styles from '@lib/blah/foldServiceText.module.scss';

/**
 * Folds a custom service action's text to two lines, as a collapsed quote: the chat's click on a quote
 * (`onQuoteClick`) folds and unfolds it, and leaves its links, a text selection and the scroll position alone.
 */
export default function foldServiceText(pill: HTMLElement, text: HTMLElement, middleware: Middleware) {
  pill.classList.add(styles.pill);
  text.classList.add(styles.text);
  middleware.onClean(makeQuoteCollapsable(text));

  const button = text.querySelector<HTMLButtonElement>(':scope > .quote-like-collapse')!;
  button.setAttribute('aria-label', I18n.format('Separator.ShowMore', true));
  if(Modes.a11y) middleware.onClean(keepFoldCutControlsInert(text));
  else button.tabIndex = -1; // it is not drawn, so a tab stop on it would look like lost focus

  // * the pill's padding lies outside the text, where the chat looks for no quote
  middleware.onClean(attachClickEvent(pill, (e) => {
    if(e.target === pill) simulateClickEvent(button);
  }));

  return text;
}
