// @vitest-environment jsdom
import {inject} from 'vitest';
import {TiptapEditorInternals, useChatInputEditorHarness} from '@/tests/helpers/chatInputEditorHarness';
import {dispatchPaste} from '@/tests/helpers/chatInputEditor';

declare module 'vitest' {
  interface ProvidedContext {
    widgetBuild?: boolean
  }
}

// The ordinary run has upstream's editor, which formats such a paste and offers to take that back.
describe.runIf(inject('widgetBuild'))('text pasted into the widget\'s composer', () => {
  const {mountEditor} = useChatInputEditorHarness();
  const markdown = [
    '# Steps', '**bold** __italic__ ~~struck~~ ||hidden|| `code`', '- [ ] a task', '> a quote',
    '| a | b |', '|---|---|', '| 1 | 2 |', '```js', 'run()', '```', '[a link](https://example.com)'
  ].join('\n');

  test.each([
    ['plain text', ''],
    ['the same text as HTML', markdown.split('\n').map((line) => `<div>${line}</div>`).join('')]
  ])('stays as it was written, from %s', (_name, html) => {
    const onTextPaste = vi.fn();
    const {editor, input} = mountEditor(undefined, {onTextPaste, takesTextPaste: () => true});
    dispatchPaste(input, html, markdown);
    const {doc} = (editor as TiptapEditorInternals).editor.state;
    const types = new Set<string>();
    doc.descendants((node) => {
      types.add(node.type.name);
      node.marks.forEach((mark) => types.add(mark.type.name));
    });
    expect(doc.textBetween(0, doc.content.size, '\n', '\n').trimEnd()).toBe(markdown);
    expect([...types].filter((type) => !['paragraph', 'text', 'hardBreak'].includes(type))).toEqual([]);
    expect(onTextPaste).not.toHaveBeenCalled();
  });
});
