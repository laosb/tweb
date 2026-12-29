import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import {widgetStyles, widgetStyleSelector, assertWidgetStyleSelector} from '../../../scripts/widget-styles';
import omitted from '@/widget/omittedStyles.json';

const source = readFileSync('src/scss/style.scss', 'utf8');

describe('widget global styles', () => {
  it('omits exactly the reviewed upstream uses', () => {
    const filtered = widgetStyles(source);
    for(const entry of omitted) expect(filtered).not.toContain(`@use "${entry}";`);
    for(const entry of ['partials/chatPinned', 'partials/starsBadge', 'partials/slider', 'partials/popups/peer', 'partials/peerTyping', 'partials/chatBubble', 'partials/reactions', 'partials/popups/reactedList', 'partials/accessibility']) {
      expect(filtered).toContain(`@use "${entry}";`);
    }
  });

  it('fails after any upstream omission target is renamed, removed or duplicated', () => {
    for(const entry of omitted) {
      const line = `@use "${entry}";`;
      expect(() => widgetStyles(source.replace(line, ''))).toThrow('re-review');
      expect(() => widgetStyles(source.replace(line, '// ' + line))).toThrow('re-review');
      expect(() => widgetStyles(source + '\n' + line)).toThrow('re-review');
    }
  });

  it('drops the rules of controls left out of the player and of code blocks', () => {
    for(const selector of ['.speed-drag-handler__speed-tip', '.playback-rate-button-menu', '.playback-speed-icon-floating', '.geometric-font-icon--dot', '.code-header-toggle-wrap']) {
      expect(widgetStyleSelector(selector)).toBe(false);
    }
    for(const selector of ['.code-header-copy', '.default:not(:has(.speed-drag-handler__speed-tip--visible))']) {
      expect(widgetStyleSelector(selector)).toBe(true);
    }
  });

  it('rejects hidden feature selectors while retaining shared surfaces and RTL/a11y', () => {
    for(const selector of ['.currency-amount', '.currency-balance', '.transaction-row', '.wallet-panel', '.tonconnect-button', '.ton-address', '.popup-call .button', '.profile-name', '.emoji-dropdown', 'poll-element .poll-answer', '.popup-payment-methods', '.chat-input .btn-scheduled', '.menu-send .btn-menu-item']) {
      expect(() => assertWidgetStyleSelector(selector)).toThrow('omitted selector');
    }
    for(const selector of ['.reply-title', '.popup-peer', '.tabs-container', '.popup-reacted-list', '.is-rtl .reply-media', '.a11y .btn-icon:focus-visible', '.media-viewer-buttons']) {
      expect(() => assertWidgetStyleSelector(selector)).not.toThrow();
    }
  });
});
