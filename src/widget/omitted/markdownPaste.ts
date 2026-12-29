import type * as Original from '@components/chat/inputEditor/markdownPaste';

// Text goes in as it was copied or typed. Sending it still reads the marks any message has
// (parseMarkdown.ts), a typed `[text](address)` among them.
export const linkUrl: typeof Original.linkUrl = () => undefined;
export const parsePastedMarkdown: typeof Original.parsePastedMarkdown = () => undefined;
export const pastedMarkdownOffer: typeof Original.pastedMarkdownOffer = () => undefined;
export const pastedEdges: typeof Original.pastedEdges = () => ({
  start: {spaces: '', breaks: 0},
  end: {spaces: '', breaks: 0}
});
