import type * as Original from '@/codeHighlighter';

// Code blocks render as plain text: the widget ships without syntax highlighting, so
// there is no language to detect and no worker to ask.
export const getCodeLanguage: typeof Original.getCodeLanguage = (): undefined => undefined;

export default function detectCodeLanguage(code: string) {
  return Promise.resolve(getCodeLanguage(code));
}

export const highlightCodeInWorker: typeof Original.highlightCodeInWorker = () => {
  return Promise.reject(new Error('no worker'));
};

// `undefined` leaves the block's own text in place.
export const cacheCodeHighlight: typeof Original.cacheCodeHighlight = (): undefined => undefined;
