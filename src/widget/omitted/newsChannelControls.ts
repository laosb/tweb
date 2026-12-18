// The widget has no News, so a channel never offers Add to News or its chooser.
export default class NewsChannelControls {
  public readonly buttons: HTMLElement[] = [];
  public readonly shown = false;
  constructor(_options?: unknown) {}
  public update(_channel?: unknown, _muted?: boolean) {}
  public setMuted(_muted: boolean) {}
}
