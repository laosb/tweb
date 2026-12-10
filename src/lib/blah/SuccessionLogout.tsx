import {createResource, Show, type JSX} from 'solid-js';
import blah from '@config/blah';
import confirmationPopup from '@components/confirmationPopup';
import noop from '@helpers/noop';
import {i18n} from '@lib/langPack';
import type {AppManagers} from '@lib/managers';
import {getCurrentAccount} from '@lib/accounts/getCurrentAccount';
import {heldJournal, namesServeSuccessor, successionHeldSlots, type HeldJournal} from '@lib/blah/successionHold';

/**
 * Settings → Log Out. Once the account's names may serve its successor (successionHold.ts), a logout would lock
 * the account out: the predecessor can't sign in again and the successor isn't accepted yet. The logout is
 * refused and the user is offered to finish the update instead. Read from the vault in the tab, and held when
 * it can't be read. Returns whether it was refused.
 */
export async function holdLogout(managers: Pick<AppManagers, 'appAccountManager'>): Promise<boolean> {
  if(!blah) return false;
  const journal = await heldJournal(getCurrentAccount()).catch((): HeldJournal => ({}));
  if(!journal) return false;
  confirmationPopup({titleLangKey: 'BlahSuccessionTitle', button: {langKey: 'BlahSuccessionStart'},
    descriptionLangKey: namesServeSuccessor(journal) ? 'BlahSuccessionLogoutHeld' : 'BlahSuccessionLogoutPending'})
  .then(async() => {
    const status = await managers.appAccountManager.blahSuccession({action: 'status'}).catch((): undefined => undefined);
    (await import('@lib/blah/SuccessionPopup')).default({cutoff: status?.cutoff ?? 0});
  }, noop);
  return true;
}

/**
 * The passcode screen's log-out confirmation ("forgot passcode"). It can't be refused: without the passcode the
 * account can't be reached anyway. When an account is mid-succession past that point, it says what is lost.
 */
export function ForgotPasscodeDescription(): JSX.Element {
  const [held] = createResource(() => successionHeldSlots().catch((): number[] => []));
  return <>
    <Show when={held()?.length}><b>{i18n('BlahSuccessionForgotPasscode')}</b><br /><br /></Show>
    {i18n('PasscodeLock.LogoutPopup.Description')}
  </>;
}
