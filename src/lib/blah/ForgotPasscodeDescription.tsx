import {createResource, Show, type JSX} from 'solid-js';
import {i18n} from '@lib/langPack';
import {successionHeldSlots} from '@lib/blah/successionHold';

/**
 * The passcode screen's log-out confirmation ("forgot passcode"). It can't be refused: without the passcode the
 * account can't be reached anyway. When an account is mid-succession past that point, it says what is lost.
 */
export default function ForgotPasscodeDescription(): JSX.Element {
  const [held] = createResource(() => successionHeldSlots().catch((): number[] => []));
  return <>
    <Show when={held()?.length}><b>{i18n('BlahSuccessionForgotPasscode')}</b><br /><br /></Show>
    {i18n('PasscodeLock.LogoutPopup.Description')}
  </>;
}
