// Token authorization owns startup; bootstrapIm still calls the disposal entry point.
export function disposeActiveAuthFlow(_delay?: number) {}
// The start loads the sign-in screen's code ahead; the widget has none to load.
export function preloadAuthFlow(..._args: unknown[]) {}
export function onPreloadedCardFailed(..._args: unknown[]) {}
export function mountAuthFlow(..._args: unknown[]) {
  return {leave: () => Promise.resolve(), back() {}, dispose() {}};
}
