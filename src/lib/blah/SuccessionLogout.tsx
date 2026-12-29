import blah from '@config/blah';
import confirmationPopup from '@components/confirmationPopup';
import noop from '@helpers/noop';
import type {AppManagers} from '@lib/managers';
import {getCurrentAccount} from '@lib/accounts/getCurrentAccount';
import {heldJournal, namesServeSuccessor, type HeldJournal} from '@lib/blah/successionHold';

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
