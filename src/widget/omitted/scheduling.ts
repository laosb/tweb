// A customer never schedules: no picker, no scheduled view and no "send now" for it.
export default function omittedSchedulingPopup(..._args: unknown[]) {}

/** Every time is refused, silently: ChatInput then neither schedules nor sends. */
export function refuseScheduleTimeInPast(_timestamp: number) {
  return true;
}
