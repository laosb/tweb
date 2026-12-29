import type * as Original from '@lib/accounts/switchAccount';
import {getCurrentAccount} from '@lib/accounts/getCurrentAccount';

// A page has its one customer, and no passcode to close it behind.
const switchAccount: typeof Original.default = async(accountNumber) => accountNumber === getCurrentAccount();
export default switchAccount;

export const canCloseForLock: typeof Original.canCloseForLock = () => false;
export const closeForLock: typeof Original.closeForLock = async() => false;
export const openAfterLock: typeof Original.openAfterLock = async() => {};
