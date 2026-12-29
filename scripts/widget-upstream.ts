import MagicString from 'magic-string';
import type {Plugin} from 'vite';

// The pinned DC's support account never sends bot HTML widgets. Remove their
// shared entry points before resolving imports, as well as their standalone graph.
// Channel reaction settings are also unreachable; ordinary reactions stay intact.
export const WIDGET_UPSTREAM_TARGETS = [
  'src/config/databases/state.ts',
  'src/config/state.ts',
  'src/lib/serviceWorker/index.service.ts',
  'src/lib/appManagers/createManagers.ts',
  'src/lib/appManagers/appChatsManager.ts',
  'src/lib/appManagers/appProfileManager.ts',
  'src/lib/appManagers/appUsersManager.ts',
  'src/lib/internalLinkProcessor.ts',
  'src/lib/appManagers/appMessagesManager.ts',
  'src/lib/appManagers/appInlineBotsManager.ts',
  'src/lib/appManagers/apiUpdatesManager.ts',
  'src/lib/storages/dialogs.ts',
  'src/lib/appManagers/utils/messages/forwardKeepsAuthor.ts',
  'src/components/chat/bubbles.ts',
  'src/components/chat/contextMenu.ts',
  'src/components/chat/messageRender.ts',
  'src/components/chat/firstScreenHistory.ts',
  'src/components/chat/input.ts',
  'src/components/chat/inputEditor/index.ts',
  'src/components/chat/bubbleParts/solidMessageShell.ts',
  'src/components/mediaViewer/base.ts',
  'src/components/popups/deleteMessages.ts',
  'src/components/popups/newMedia.tsx',
  'src/components/wrappers/messageActionTextNewUnsafe.ts',
  'src/components/wrappers/messageForReply.ts',
  'src/components/wrappers/messagePreviewIcon.ts',
  'src/helpers/outgoingMessageGradient.ts',
  'src/helpers/fastSmoothScroll.ts',
  'src/lib/mediaPlayer/index.ts',
  'src/lib/richTextProcessor/wrapRichText.ts'
];
// Targets the build also loads under their own name as a facade or a replacement.
const WRAPPED = ['src/components/popups/deleteMessages.ts', 'src/components/popups/newMedia.tsx', 'src/components/wrappers/messageForReply.ts'];
const WIRE_NAMES = ['messageMediaWidget', 'botInlineMessageWidget', 'updateMessageWidgetData'];
const MEMBERS = ['watchFirstScreenSight', 'getMessageWidgetKey', 'onUpdateMessageWidgetData', 'setMessagesWidgetData', 'isWidgetTextSelected', 'setChatAvailableReactions', 'applyChatAvailableReactions', 'reactionsSaves',
  'getShareThemeBackdrops', 'getCachedShareTheme', 'setShareTheme', 'replaceCachedShareTheme', 'shareThemeSaves', 'shareThemeWrites',
  'exportContactToken', 'withLocalExpiry', 'exportNoPaidMessagesToken', 'getKeptNoPaidMessagesToken', 'setKeptNoPaidMessagesTokenPermanent',
  'importNoPaidMessagesToken', 'useNoPaidMessagesToken', 'noPaidTokenAsks', 'noPaidTokenKeptAsk', 'noPaidTokenPermanent', 'noPaidTokenWrites'];
// The copy rule in protection.ts is every message's, not only a bot widget's.
const IMPORTS = /^(?:@lib\/widgetSandbox\/(?!protection$)|@components\/chat\/bubbleParts\/widgetEdit$|@appManagers\/appWidgetsManager$)/;
const FALSE_CALLS = ['isWidgetRenderingEnabled', 'whenWidgetRenderingEnabled', 'isWidgetHorizontalDragTarget'];
const valueOf = (node: any) => node?.value;

export function pruneWidgetUpstream(source: string, path: string, parse: (source: string) => any) {
  const result = new MagicString(source);
  const fail = (detail: string) => { throw new Error('WIDGET_UPSTREAM_TARGET_CHANGED: ' + path + ': ' + detail); };
  const replace = (before: string, after = '') => {
    if(source.split(before).length !== 2) fail(before);
    const start = source.indexOf(before);
    result.overwrite(start, start + before.length, after);
    changes++;
  };
  const program = parse(source);
  let changes = 0;
  const remove = (node: any) => { result.remove(node.start, node.end); changes++; };
  const overwrite = (node: any, value: string) => { result.overwrite(node.start, node.end, value); changes++; };
  const removeProperty = (node: any) => {
    let end = node.end;
    while(/\s/.test(source[end] || '') && end < source.length) end++;
    if(source[end] !== ',') fail('property separator');
    result.remove(node.start, end + 1);
    changes++;
  };
  const removeListItem = (node: any) => {
    let start = node.start, end = node.end;
    while(/\s/.test(source[end] || '') && end < source.length) end++;
    if(source[end] === ',') end++;
    else {
      start--;
      while(/\s/.test(source[start])) start--;
      start = source[start] === ',' ? start : node.start;
      end = node.end;
    }
    result.remove(start, end);
    changes++;
  };
  const visit = (node: any) => {
    if(!node || typeof node !== 'object') return;
    if(path.endsWith('/bubbles.ts')) {
      // Only bot HTML consumes render sight. Remove its plumbing as well as the
      // height observer, so opening ordinary history does no extra counting.
      if(node.type === 'VariableDeclaration' && node.declarations.length === 1 && ['sight', 'OUT_OF_SIGHT'].includes(node.declarations[0].id?.name)) { remove(node); return; }
      if(node.type === 'IfStatement' && node.test?.name === 'sight') { remove(node); return; }
      if(node.type === 'Property' && ['sight', 'follow'].includes(node.key?.name)) { removeListItem(node); return; }
      for(const param of node.params || []) {
        if(param.name === 'sight') removeListItem(param);
      }
      if(node.type === 'CallExpression') {
        const args = node.arguments;
        // `inSlices` comes after the sight and stays: long pages still render a few milliseconds at a time.
        const sight = node.callee?.property?.name === 'performHistoryResult' && args.length > 3 ? args[3] :
          args.at(-1)?.name === 'sight' ? args.at(-1) : undefined;
        if(sight) removeListItem(sight);
      }
    }
    if(path.endsWith('/internalLinkProcessor.ts') && node.type === 'IfStatement' && node.test?.object?.name === 'link' && node.test?.property?.name === 'free') { remove(node); return; }
    if(node.type === 'ImportDeclaration' && IMPORTS.test(valueOf(node.source))) { remove(node); return; }
    if(node.type === 'SwitchCase' && WIRE_NAMES.includes(valueOf(node.test))) { remove(node); return; }
    if(['MethodDefinition', 'PropertyDefinition'].includes(node.type) && MEMBERS.includes(node.key?.name)) { remove(node); return; }
    if(node.type === 'Property' && ['appWidgetsManager', 'updateMessageWidgetData', 'noPaidMessagesToken'].includes(node.key?.name)) { removeProperty(node); return; }
    if(node.type === 'CallExpression' && FALSE_CALLS.includes(node.callee?.name)) { overwrite(node, 'false'); return; }
    if(node.type === 'CallExpression' && node.callee?.name === 'getWidgetBlockHeight') { overwrite(node, '0'); return; }
    if(node.type === 'BinaryExpression' && WIRE_NAMES.includes(valueOf(node.right)) && ['===', '!=='].includes(node.operator)) {
      overwrite(node, node.operator === '===' ? 'false' : 'true'); return;
    }
    if(node.type === 'ExpressionStatement' && node.expression?.type === 'CallExpression' && node.expression.callee?.object?.property?.name === 'appWidgetsManager') { overwrite(node, ';'); return; }
    if(node.type === 'ExpressionStatement' && node.expression?.type === 'AssignmentExpression' && node.expression.left?.property?.name === 'isWidgetTextSelected') { remove(node); return; }
    if(node.type === 'MemberExpression' && node.property?.name === 'isWidgetTextSelected') { overwrite(node, 'false'); return; }
    if(path.endsWith('/outgoingMessageGradient.ts')) {
      if(node.type === 'FunctionDeclaration' && node.id?.name === 'getSolidColor') { remove(node); return; }
      if(node.type === 'Property' && node.key?.name === 'solid') {
        // Both gradient literals end with this property.
        let start = node.start - 1;
        while(/\s/.test(source[start])) start--;
        if(source[start] !== ',') fail('gradient solid separator');
        result.remove(start, node.end); changes++; return;
      }
      if(node.type === 'ExpressionStatement' && node.expression?.callee?.name === 'set' && node.expression.arguments[0]?.name === 'SOLID_PROPERTY') { remove(node); return; }
    }
    for(const value of Object.values(node)) {
      if(Array.isArray(value)) value.forEach(visit);
      else if(value && typeof value === 'object') visit(value);
    }
  };
  visit(program);
  if(path.endsWith('/fastSmoothScroll.ts')) {
    // The only caller follows delayed HTML-widget height changes. Quote focus
    // measurement and ordinary scrolling keep upstream's fixes.
    replace('const following = options.follow && axis === \'y\';', 'const following = false;');
  }
  if(path.endsWith('/appProfileManager.ts')) {
    replace(`    const shareTheme = (fullPeer as UserFull.userFull | ChatFull.channelFull).share_theme;
    if(shareTheme?._ === 'shareThemeGift' && shareTheme.stargift._ === 'starGiftUnique') {
      this.appGiftsManager.wrapGift(shareTheme.stargift);
    }`);
  }
  if(path.endsWith('/internalLinkProcessor.ts')) {
    replace(',\n          free: uriParams.free');
    replace(',\n            free: uriParams.free');
    replace(',\n            free: (uriParams as K8).free');
    replace(', free: uriParams.free', '');
  }
  if(path.endsWith('/bubbles.ts')) {
    replace(`    const widgetNetwork = findUpClassName(target, 'time-widget-network');
    if(widgetNetwork) {
      showTooltip({
        element: widgetNetwork,
        container: this.keepsNoList ? findUpClassName(widgetNetwork, 'bubbles-inner') : this.container,
        vertical: 'top',
        textElement: i18n('Widget.NetworkMarker')
      });
      return;
    }`);
  }
  if(path.endsWith('/contextMenu.ts')) replace('\n  \'.time-widget-network\',');
  if(path.endsWith('/serviceWorker/index.service.ts')) {
    replace('|ttf|mesh)', '|ttf)');
  }
  if(path.endsWith('/chat/input.ts')) {
    // What only a paste read as Markdown needs, down to the TL schema a message's size is measured with.
    replace('import {resolveRichMessageLimits, type RichMessageValidationResult} from', 'import type {RichMessageValidationResult} from');
    replace(`      // its toast is the chat's, which a story's reply field is not over
      pasteMarkdown: this.className === 'chat-input-main' ?
        () => (!this.editMessage || canEditIntoRichMessage(this.editMessage)) && !this.suggestedPost?.hasMedia :
        undefined,
      // the server's, from the app config the chat has loaded by then: the defaults until it has
      richMessageLimits: () => {
        const appConfig = apiManagerProxy.getAppConfig();
        return resolveRichMessageLimits(appConfig instanceof Promise ? undefined : appConfig);
      },
`);
  }
  if(path.endsWith('/inputEditor/index.ts')) {
    // Pasted text stays as it was copied: neither the Markdown reader, whose toast takes its formatting
    // back, nor the marks' own paste rules, which format without one.
    replace('onTextPaste && takesTextPaste?.() !== false && takeTextPaste(view, event, slice, richMessageLimits?.())', 'undefined');
    replace('const {onTextPaste, takesTextPaste, richMessageLimits} = this.options;', 'const {onTextPaste} = this.options;');
    replace('{blocksAt, joiningSlice, pastedMarkdownSlice, takeTextPaste, withMarks}', '{blocksAt, joiningSlice, pastedMarkdownSlice, withMarks}');
    replace('      injectCSS: false\n', '      injectCSS: false,\n      enablePasteRules: false\n');
  }
  if(path.endsWith('/mediaPlayer/index.ts')) {
    // Play, seek, volume and full screen: no playback speed, by its menu, its keys or a held press, and no
    // Picture-in-Picture.
    replace('import {createPlaybackRateButton} from \'./playbackRateButton\';\n');
    replace('import {createSpeedDragHandler} from \'./speedDragHandler\';\n');
    replace('  protected playbackRateButton: ReturnType<typeof createPlaybackRateButton>;\n');
    replace('  protected speedDragHandler: ReturnType<typeof createSpeedDragHandler>;\n');
    replace('        if(this.playbackRateButton?.controls.isMenuOpen()) return false;\n');
    replace('        if(this.speedDragHandler?.controls.isChangingSpeed()) return false;\n');
    replace(`      if(!live) {
        this.playbackRateButton = createPlaybackRateButton({skin, onMenuToggle: (open) => this.onMenuToggle?.(open), media: inline ? video : undefined});
      }
      if(!IS_MOBILE && wrapper.ownerDocument.pictureInPictureEnabled) {
        this.pipButton = ButtonIcon(\`pip \${skin}__button pip\`, {noRipple: true, ariaLabel: 'PictureInPicture'});
      }
`);
    replace('        this.playbackRateButton?.element,\n');
    replace(`else if(e.altKey && !IS_CHROMEOS && (code === 'Equal' || code === 'Minus') && this.canSeek) { // ChromeOS minimizes and maximizes windows with these
            const add = code === 'Equal' ? 1 : -1;
            this.playbackRateButton.controls.changeRateByAmount(add);
          } `);
    replace(`        this.speedDragHandler = createSpeedDragHandler({
          video: this.video,
          onShowSpeed: () => {
            this.hideControls();
          },
          onHideSpeed: () => {
            this.showControls();
          }
        });
        this.wrapper.append(this.speedDragHandler.element);

`);
    replace(`      if(!inline && !live) listenerSetter.add(appMediaPlaybackController)('playbackParams', () => {
        if(this.video.dataset.startedChangingSpeed) return;
        this.playbackRateButton.controls.setPlayBackRate(appMediaPlaybackController.playbackRate);
      });
`);
    replace('    if(this.inline && this.playbackRateButton?.controls.isMenuOpen()) contextMenuController.close();\n');
    replace('    this.playbackRateButton?.dispose();\n');
    replace('    this.speedDragHandler?.dispose();\n');
  }
  if(path.endsWith('/mediaViewer/base.ts')) {
    // Nor by the browser's own controls for it.
    replace('createVideo({pip: useController || isLiveStream, middleware})', 'createVideo({middleware})');
    // Texts the widget already has: a deployment's language pack holds no other for these.
    replace('\'KeyboardShortcuts.Section.MediaViewer\'', '\'Chat.Input.Attach.PhotoOrVideo\'');
    replace('\'Video.NetworkError\'', '\'Error.AnError\'');
  }
  if(path.endsWith('/popups/deleteMessages.ts')) {
    replace('\'AreYouSureDeleteSingleMessageMega\'', '\'AreYouSureDeleteSingleMessage\'');
    replace('\'AreYouSureDeleteFewMessagesMega\'', '\'AreYouSureDeleteFewMessages\'');
  }
  if(path.endsWith('/popups/newMedia.tsx')) {
    replace(`every(isMediaFile)) {
      toastNew({langPackKey: 'EditMedia.NotForAlbum'});`, `every(isMediaFile)) {
      toastNew({langPackKey: 'UnsupportedAttachment'});`);
    replace('if(found && !newFiles.length) toastNew({langPackKey: \'EditMedia.NotForAlbum\'});', 'if(found && !newFiles.length) toastNew({langPackKey: \'UnsupportedAttachment\'});');
  }
  if(path.endsWith('/messageActionTextNewUnsafe.ts')) {
    // src/widget/omitted/messageActionText.ts words it.
    replace(`      case 'messageActionScreenshotTaken': {
        if(message.pFlags.out) {
          langPackKey = 'ActionTakeScreenshootYou';
        } else {
          langPackKey = 'ActionTakeScreenshoot';
          args = [getNameDivHTML(fromId, plain)];
        }
        break;
      }
`);
  }
  if(path.endsWith('/wrapRichText.ts')) {
    replace('            createCodeHeaderButton(\'menu\', \'code-header-toggle-wrap\', \'Chat.Code.ToggleWrap\'),\n');
  }
  if(path.endsWith('/databases/state.ts')) {
    replace(',\n    {\n      name: \'widgets\',\n      encryptedName: \'widgets__encrypted\'\n    }');
  }
  if(path.endsWith('/storages/dialogs.ts')) {
    replace(`    if(topicIds.length) {
      this.appMessagesManager.deleteKeptOfMessages(peerId, {topics: topicIds});
    }`);
  }
  if(!changes) fail('no unreachable entry points');
  return result;
}

const workerTargets = new Set<string>();
export default function widgetUpstream(requireTargets = true): Plugin {
  const found = new Set<string>();
  return {
    name: 'widget-upstream',
    enforce: 'pre',
    apply: config => !config.build?.lib,
    buildStart() {
      found.clear();
      if(requireTargets) workerTargets.clear();
    },
    // The sources as they are, before another plugin compiles their JSX.
    transform: {order: 'pre', handler(source, id) {
      const path = WIDGET_UPSTREAM_TARGETS.find(path => id.split('?')[0].endsWith('/' + path));
      if(!path || WRAPPED.includes(path) && !id.endsWith('?widget-original')) return;
      found.add(path);
      if(!requireTargets) workerTargets.add(path);
      const result = pruneWidgetUpstream(source, path, source => this.parse(source, {lang: path.endsWith('x') ? 'tsx' : 'ts'}));
      return {code: result.toString(), map: result.generateMap({hires: true})};
    }},
    buildEnd(error) {
      if(!error && requireTargets) {
        const missing = WIDGET_UPSTREAM_TARGETS.filter(path => !found.has(path) && !workerTargets.has(path));
        if(missing.length) this.error('WIDGET_UPSTREAM_TARGET_MISSING: ' + missing.join(', '));
      }
    }
  };
}
