// The composer offers no dictation: recording is unavailable, and the speech models,
// their catalog and the on-device engine stay out of the widget.
export default class WidgetComposerDictation {
  constructor(..._args: unknown[]) {}
  readonly isActive = false;
  readonly isFinishing = false;
  readonly isFinishingForSettings = false;
  readonly holdsSendButton = false;
  readonly turn: undefined = undefined;
  isAvailable() { return false; }
  onSendPress() { return false; }
  pressStop() { return false; }
  refresh() { return Promise.resolve(); }
  start() { return Promise.resolve(); }
  setAllowed(_allowed: boolean) {}
  cancel() {}
  stopForHandOff() {}
  settleForSend() {}
  finishForSend(_turn?: number) {}
  refreshEnhance() {}
  attachLanguageMenu(..._args: unknown[]) { return () => {}; }
}
