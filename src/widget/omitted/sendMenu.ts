// The send button has no menu: a customer neither sends silently nor schedules, and the DC
// offers no message effects. Without it no long-press or right-click trigger is attached.
export function mountSendMenu(..._args: unknown[]) {}

export default class WidgetSendMenu {
  constructor(..._args: unknown[]) {}
  setPeerParams(..._args: unknown[]) {}
  close() {}
}
