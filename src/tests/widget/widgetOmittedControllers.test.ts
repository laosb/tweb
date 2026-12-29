// @vitest-environment jsdom
import Recording from '@/widget/omitted/recording';
import ComposerDictation from '@/widget/omitted/composerDictation';
import {getTranscriptionRoute, getStoredLocalTranscription, resolveTranscriptionRoute} from '@/widget/omitted/messageTranscription';
import {isAgentBotPeer, isBubblelessChat} from '@/widget/omitted/agent';
import NewsChannelControls from '@/widget/omitted/newsChannelControls';
import CommandsHelper from '@/widget/omitted/commandsHelper';
import PaidMessagesInterceptor, {PAYMENT_REJECTED} from '@/widget/omitted/paidMessagesInterceptor';
import PriceChangedInterceptor from '@/widget/omitted/priceChangedInterceptor';
import {disposeActiveAuthFlow, mountAuthFlow, onPreloadedCardFailed, preloadAuthFlow} from '@/widget/omitted/authFlow';
import showToggleReadDatePopup from '@/widget/omitted/readDate';
import memoryReport from '@/widget/omitted/memoryReport';
import {canvasBytes, createPeakRecorder, readThreadMemory, sumCanvasBytes} from '@/widget/omitted/memoryStats';
import {getLogEntries, isLogBufferEnabled, setLogBufferEnabled} from '@/widget/omitted/logsBuffer';
import {getMemoryLogEntries, isMemoryWatchOn, startMemoryWatch} from '@/widget/omitted/memoryWatch';
import Countries from '@/widget/omitted/countries';
import SendMenu, {mountSendMenu} from '@/widget/omitted/sendMenu';
import showSchedulingPopup, {refuseScheduleTimeInPast} from '@/widget/omitted/scheduling';
import {formatPhoneNumber} from '@helpers/formatPhoneNumber';
import I18n from '@lib/langPack';
import {assertWidgetCleanupAssets, assertWidgetCleanupModules, assertWidgetCleanupReferences, assertWidgetWalletOutput, assertWidgetSendOptionsOutput} from '../../../scripts/widget-cleanup-guards';

it('never acquires recording devices or creates panels', () => {
  const input = new Proxy({}, {get() { throw new Error('capture touched the input'); }});
  const recording = new Recording(input);
  expect(recording.active).toBe(false);
  expect(recording.hasAnyRecorder()).toBe(false);
  expect(recording.hasVoiceRecorder()).toBe(false);
  expect(recording.canSwitchRecordingMode()).toBe(false);
  expect(recording.consumeLongPressSuppression()).toBe(false);
  expect(recording.getActiveRecordingMediaType()).toBe('voice');
  recording.startActive();
  recording.handleSendButtonClick();
  recording.finishRecordingFromMenu();
  recording.refreshVoiceForbidden();
  recording.onTargetLeaving();
  recording.onChatTargetChange();
  expect(recording.busy).toBe(false);
  expect(recording.isDictationInstead()).toBe(false);
  recording.destroy();
  expect(recording.active).toBe(false);
  expect(document.querySelector('.voice-recording-panel, .video-recording-panel')).toBeNull();
});

it('never offers dictation, on-device transcription, News controls or an agent layout', async() => {
  const dictation = new ComposerDictation(new Proxy({}, {get() { throw new Error('dictation touched the input'); }}));
  expect(dictation.isAvailable()).toBe(false);
  expect(dictation.isActive).toBe(false);
  expect(dictation.holdsSendButton).toBe(false);
  expect(dictation.onSendPress()).toBe(false);
  expect(dictation.pressStop()).toBe(false);
  expect(dictation.turn).toBeUndefined();
  await dictation.start();
  dictation.cancel();
  expect(getTranscriptionRoute(false)).toBe('premium');
  expect(getTranscriptionRoute(true)).toBe('cloud');
  expect(await resolveTranscriptionRoute(true)).toBe('cloud');
  expect(await getStoredLocalTranscription()).toBeUndefined();
  const news = new NewsChannelControls();
  expect(news.buttons).toEqual([]);
  expect(news.shown).toBe(false);
  news.update(undefined);
  news.setMuted(true);
  expect(isAgentBotPeer(1)).toBe(false);
  expect(isBubblelessChat({})).toBe(false);
});

it('returns a false boolean from command checks without reading managers', async() => {
  const managers = new Proxy({}, {get() { throw new Error('unexpected command lookup'); }});
  const commands = new CommandsHelper(undefined, undefined, undefined, managers);
  expect(await commands.checkQuery('/help', 1)).toBe(false);
  commands.toggle();
  expect(commands.hidden).toBe(true);
});

it('keeps payment rejection identity and zero-price promises without manager lookups', async() => {
  const chat = {starsAmount: 0};
  const managers = new Proxy({}, {get() { throw new Error('unexpected payment lookup'); }});
  const paid = new PaidMessagesInterceptor(chat, managers);
  const priceChanged = new PriceChangedInterceptor({chat, managers});
  priceChanged.init();
  expect(PaidMessagesInterceptor.PaymentRejectedSymbol).toBe(PAYMENT_REJECTED);
  expect(typeof PAYMENT_REJECTED).toBe('symbol');
  expect(await paid.prepareStarsForPayment(1)).toBeUndefined();
  expect(await PaidMessagesInterceptor.prepareStarsForPayment({peerId: 1, messageCount: 1})).toBeUndefined();
  paid.dispose();
  priceChanged.cleanup();
});

it('keeps auth disposal and read-date opener callable without UI', async() => {
  disposeActiveAuthFlow(1000);
  preloadAuthFlow({_: 'authStateSignIn'});
  onPreloadedCardFailed({_: 'authStateSignIn'}, () => {});
  const host = mountAuthFlow();
  await host.leave();
  host.back();
  host.dispose();
  await showToggleReadDatePopup();
  expect(document.querySelector('#auth-flow-root, #auth-pages, .popup')).toBeNull();
});

it('keeps worker diagnostic shapes without collecting, scheduling or registering console helpers', async() => {
  const recorder = createPeakRecorder();
  recorder.observe();
  recorder.reset();
  expect(recorder.events).toEqual([]);
  expect(readThreadMemory('lottie')).toEqual({thread: 'lottie'});
  expect(canvasBytes()).toBe(0);
  expect(sumCanvasBytes()).toBe(0);
  expect(await memoryReport()).toEqual({threads: {}, metrics: {}, events: []});
  setLogBufferEnabled();
  startMemoryWatch();
  expect(isLogBufferEnabled()).toBe(false);
  expect(isMemoryWatchOn()).toBe(false);
  expect(getLogEntries()).toEqual([]);
  expect(getMemoryLogEntries()).toEqual([]);
  expect((window as any).memoryWatch).toBeUndefined();
  expect((window as any).memoryReport).toBeUndefined();
});

it('builds no send menu or schedule picker and refuses every schedule time', () => {
  const trigger = document.createElement('button');
  const menu = new SendMenu({onContextElement: trigger});
  menu.setPeerParams({peerId: 42, isPaid: false});
  menu.close();
  mountSendMenu(document.createElement('div'), trigger, 'top-left');
  showSchedulingPopup({onPick: () => { throw new Error('picked'); }});
  expect(refuseScheduleTimeInPast((Date.now() / 1000 | 0) + 3600)).toBe(true);
  trigger.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true}));
  expect(document.querySelector('.menu-send, .popup')).toBeNull();
});

it('ships no country list and leaves phone numbers as sent', () => {
  expect(Countries).toEqual({_: 'help.countriesList', countries: [], hash: 0});
  expect(I18n.countriesList).toEqual([]);
  expect(formatPhoneNumber('+1 555 0100')).toEqual({formatted: '15550100', country: undefined, code: undefined, leftPattern: ''});
});

it('disables group member tags and roles', async() => {
  const memberTag = await import('@/widget/omitted/memberTag');
  expect(memberTag.MEMBER_TAG_MAX_LENGTH).toBe(16);
  expect(memberTag.getMemberTagRole()).toBe('member');
  expect(memberTag.canHaveMemberTags()).toBe(false);
  expect(memberTag.canEditMemberTag()).toBe(false);
  expect(memberTag.applyChatParticipantRank()).toBe('old');
  expect(memberTag.removeMemberTagEmoji('tag')).toBe('tag');
  expect(memberTag.cleanMemberTag(' tag ')).toBe('tag');
});

it.each([
  'src/components/chat/sendContextMenu.ts',
  'src/components/popups/scheduleSendingPopup.tsx',
  'src/components/popups/sendNow.ts',
  'src/components/sidebarLeft/tabs/passcodeLock/inlineSelect.tsx',
  'src/components/sidebarLeft/newPanel.tsx',
  'src/components/sidebarRight/tabs/newProfile.tsx',
  'src/components/autonomousDialogList/renamedList.ts',
  'src/components/stories/newStore.ts',
  'src/components/solidJsTabs/providedTabs.ts',
  'src/helpers/qrCode/newQr.ts',
  'src/config/currencies.ts',
  'src/components/chat/recording/newRecorder.ts',
  'src/helpers/videoRecorder/newEncoder.ts',
  'src/components/chat/voiceRecording/newPanel.ts',
  'src/components/chat/topbarPlates.ts',
  'src/components/chat/priceChangedInterceptor/newTooltip.tsx',
  'src/components/chatTips/newCard.tsx',
  'src/pages/authFlow.tsx',
  'src/components/quizHint.ts',
  'src/lib/debug/newReporter.ts',
  'src/vendor/rnnoise/renamed.wasm?url',
  'src/lib/calls/opusDred/opusDredCall.ts',
  'src/lib/calls/helpers/preloadCallAssets.ts',
  'src/vendor/opus-dred/weights.bin?url',
  'src/components/wallet/newScreen.tsx',
  'src/lib/wallet/newEngine.ts',
  'src/lib/appManagers/appWalletManager.ts',
  'node_modules/@ton/wallet-engine/dist/index.js',
  'node_modules/@tonconnect/new-package/index.js',
  'node_modules/tweetnacl/nacl-fast.js',
  'node_modules/tweetnacl-util/nacl-util.js',
  'node_modules/idb/build/index.js',
  'node_modules/.pnpm/idb@8.0.3/node_modules/idb/build/index.js',
  'node_modules/.pnpm/@tonconnect+protocol@3.0.0/node_modules/@tonconnect/protocol/lib/index.js'
])('rejects reintroduced feature code: %s', path => {
  expect(() => assertWidgetCleanupModules([path], [])).toThrow('widget omitted feature code is reachable');
});

it('allows the exact replacements and retained playback/editor code', () => {
  expect(() => assertWidgetCleanupModules([
    'src/components/chat/recording/chatRecording.ts',
    'src/components/audio.tsx',
    'src/components/wrappers/roundVideoBubble.ts',
    'src/components/mediaEditor/index.tsx'
  ], ['src/components/chat/recording/chatRecording.ts'])).not.toThrow();
});

it.each(['assets/img/apple-touch-icon.png', 'assets/img/apple-touch-icon-precomposed.png', 'wallet-engine.wasm', 'assets/wallet/backup.svg', 'tonconnect-icon.png', 'rnnoise-abc.wasm', 'assets/weights-abc.bin', 'src/vendor/rnnoise/renamed.bin', 'assets/img/EmptyChats.svg', 'assets/img/chat-thread-separator-dash-black.svg'])(
  'rejects emitted omitted assets: %s', path => {
    expect(() => assertWidgetCleanupAssets([path])).toThrow('widget omitted assets are emitted');
  }
);

it('keeps logout independent of Wallet storage', async() => {
  const {default: Vault} = await import('@/widget/omitted/walletVault');
  await new Vault(42).wipe();
  await Vault.wipeAll();
});

it('rejects HTML or manifest references to the omitted touch icon', () => {
  expect(() => assertWidgetCleanupReferences('<link href="assets/img/apple-touch-icon.png">')).toThrow('references omitted');
  expect(() => assertWidgetCleanupReferences('{"icons":[{"src":"assets/img/apple-touch-icon.png"}]}')).toThrow('references omitted');
  expect(() => assertWidgetCleanupReferences('<link rel="icon" href="data:image/png;base64,abc">')).not.toThrow();
});

it.each([
  'Wallet.Action.Sent', 'wallet.getState', 'walletTransaction', 'TonConnectSession',
  'tc_tonconnect', 'TON_CONNECT', 'ton_transfer', 'toncenter.performApiRequest',
  'messageActionGramTransfer', 'gram_filled', '.dialog-subtitle-badge-gram', 'payments.getOnrampQuote'
])('rejects Wallet code hidden inside shared output: %s', source => {
  expect(() => assertWidgetWalletOutput(source)).toThrow('widget Wallet code is emitted');
});

it.each(['Schedule.SendWhenOnline', 'Schedule.TimeInPast', 'Schedule.Repeat.Daily', 'Chat.Send.WithoutSound', 'Effect.Remove', '.popup-schedule-repeat', 'date-picker-silent'])(
  'rejects the omitted send options in output: %s', source => {
    expect(() => assertWidgetSendOptionsOutput(source)).toThrow('widget omitted send option is emitted');
  }
);

it('keeps retained scheduled-message rendering keys and the jump-to-date picker', () => {
  expect(() => assertWidgetSendOptionsOutput('Schedule.Repeated.Daily ScheduleController.at popup-schedule popup-schedule-secondary')).not.toThrow();
});
