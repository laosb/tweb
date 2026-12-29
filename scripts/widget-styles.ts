import omittedStyles from '../src/widget/omittedStyles.json';

/** Keep upstream's entry and ordering; only these individually reviewed uses go. */
export function widgetStyles(source: string) {
  const expected = new Set(omittedStyles.map(entry => `@use "${entry}";`));
  const lines = source.split('\n');
  for(const entry of expected) {
    if(lines.filter(line => line === entry).length !== 1) throw new Error('re-review widget SCSS omission: ' + entry);
  }
  return lines.filter(line => !expected.has(line)).join('\n');
}

// These feature roots must not be restored by another entry/import. The widget's
// own hide rules are excluded by the caller. Shared .reply, .popup-peer and
// .tabs-container styles deliberately remain in their upstream partials.
const HIDDEN_CLASS_ROOTS = [
  'widget-message',
  'time-widget-network',
  'wallet',
  'tonconnect',
  'ton-connect',
  'ton-address',
  'dialog-subtitle-badge-gram',
  'currency-amount',
  'currency-balance',
  'transaction-row',
  'token',
  'topbar-chat-info',
  'sidebar-header__subtitle',
  'sidebar-left-overlay',
  'sidebar-resize-handle',
  'group-permissions-container',
  'is-settings-highlighted',
  'search-group',
  'emoticons',
  'emoji-padding',
  'no-border-top',
  'topics-slider',
  'accounts-limit',
  'chat-preview-wrapper',
  'chat-preview-bg',
  'payment-verification',
  'payment-item',
  'call-video-mirror',
  'group-call',
  'autocomplete-peer-helper',
  'stickers-helper',
  'emoji-helper',
  'inline-helper',
  'chat-search',
  'bot-commands',
  'voice-recording',
  'video-recording',
  'profile',
  'settings-search-layer',
  'search-super',
  'emoji-dropdown',
  'selector',
  'gifs-masonry',
  'quiz-hint',
  'reply-keyboard',
  'similar-channels',
  'topbar-search',
  'folders-sidebar',
  'bubble-star-gift-container',
  'conference-encryption',
  'passcode-lock-screen',
  'test-dc-badge',
  'popup-create-contact',
  'popup-stickers',
  'popup-forward',
  'popup-join-chat-invite',
  'popup-call',
  'popup-group-call',
  'popup-sponsored',
  'popup-mute',
  'popup-payment',
  'popup-gift-premium',
  'popup-web-app',
  'popup-chatlist-invite',
  'popup-boost',
  'popup-premium',
  'popup-gift-link',
  'popup-toggle-read-date',
  'popup-report-ad',
  'popup-stars',
  'popup-star-reaction',
  'popup-star-gift',
  'popup-chat-preview',
  'btn-scheduled',
  'menu-send',
  'popup-schedule-repeat'
];
const HIDDEN_ROOTS = new RegExp(
  String.raw`\.(?:${HIDDEN_CLASS_ROOTS.join('|')})(?=[\s.#:[>,+~\]-]|$)|\bpoll-element(?=[\s.#:[>,+~\]]|$)`
);

// Existing hidden fragments inside shared button/chat-bubble partials. Discard
// only these exact selectors; any new feature rule still fails the guard.
const SHARED_HIDDEN_SELECTORS = new Set([
  '.bubble.widget-message.is-full-width .bubble-content-wrapper',
  '.bubble.widget-message.is-full-width .bubble-content',
  '.bubble.widget-message .attachment',
  '.bubble.widget-message .time-widget-network',
  '.bubble:not(.has-webpage).widget-message:not(.is-reply) .bubble-content > .name',
  '.bubble:not(.has-webpage).widget-message .bubble-name-chip-container',
  '.bubble:not(.has-webpage).widget-message.is-reply .bubble-name-chip-container',
  '.bubble.is-out.widget-message',
  '.bubble.is-out.widget-message:not(.just-media) .bubble-content.has-gradient',
  '.chatlist-chat.active .dialog-subtitle-badge-gram',
  '.chatlist .dialog-subtitle-badge-gram',
  '.chatlist .is-muted.backwards .dialog-subtitle-badge-gram',
  '.chatlist .is-muted .dialog-subtitle-badge-gram',
  '.dialog-subtitle-badge-gram',
  '.pinned-call .group-call-description',
  '.popup-forward-auto-height .popup-add-members-premium-subtitle',
  '.bubbles.is-selecting .bubble:not(.is-album) poll-element',
  '.bubble poll-element',
  '.bubble.is-out poll-element .poll-answer-selected',
  'html.no-touch .bubble.is-out poll-element .poll-answer:hover .animation-ring',
  '.bubble.is-out poll-element .poll-avatars .stacked-avatars',
  '.bubble.is-out poll-element .progress-ring__circle',
  '.bubble.is-out poll-element .c-ripple__circle',
  '.bubble.is-out poll-element .c-ripple__circle:not(.hiding)',
  '.bubble.is-out.is-sending poll-element',
  '.chat-input .btn-scheduled:after',
  '.popup-schedule-repeat',
  '.popup-schedule-repeat .row-right',
  '.menu-send.effects-within-menu .btn-menu-reactions-container',
  '.menu-send.effects-within-menu .btn-menu-reactions-bubble'
]);

// Controls left out of kept screens (scripts/widget-upstream.ts), whose partials stay.
const TRIMMED_SELECTORS = /^\.(?:speed-drag-handler|playback-(?:rate|speed)|geometric-font-icon|code-header-toggle-wrap)/;

export function widgetStyleSelector(selector: string) {
  if(TRIMMED_SELECTORS.test(selector)) return false;
  if(SHARED_HIDDEN_SELECTORS.has(selector)) return false;
  assertWidgetStyleSelector(selector);
  return true;
}

export function assertWidgetStyleSelector(selector: string) {
  if(HIDDEN_ROOTS.test(selector)) throw new Error('widget omitted selector reappeared: ' + selector);
}
