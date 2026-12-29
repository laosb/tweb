import {createMemo, createSignal} from 'solid-js';
import blah from '@config/blah';
import type {PendingSuggestionController} from '@components/sidebarLeft/pendingSuggestionController';
import {SimpleSuggestion} from '@components/sidebarLeft/pendingSuggestionItem';
import {i18n, type LangPackKey} from '@lib/langPack';
import rootScope from '@lib/rootScope';
import {cutoffDate} from '@lib/blah/identityError';
import type {SuccessionStatus} from '@lib/blah/succession';

const WEEK = 7 * 86_400;

/** The chat-list banner for the account's identity keys, highest state first; `open` is what a click does. */
export type SuccessionBanner = {key: LangPackKey, args: (string | number)[], open: 'popup' | 'words' | 'identity', closable: boolean};
export function successionBanner(status: SuccessionStatus, now = Date.now() / 1000): SuccessionBanner | undefined {
  const date = cutoffDate(status.cutoff);
  // Closing hides it until the next load; not in the last week before the cutoff.
  const closable = now < status.cutoff - WEEK;
  if(status.phase) return {key: 'BlahSuccessionResume', args: [], open: 'popup', closable};
  if(now >= status.cutoff) return;
  if(status.legacy) {
    return status.holder ? {key: 'BlahSuccessionBanner', args: [date], open: 'popup', closable} :
      {key: 'BlahSuccessionBannerSeedless', args: [date], open: 'words', closable};
  }
  if(status.chats?.length) return {key: 'BlahSuccessionBannerChats', args: [status.chats.length, date], open: 'identity', closable};
}

async function openBlahIdentity() {
  const [{default: appSidebarLeft}, {AppBlahIdentityTab}] = await Promise.all([import('@components/sidebarLeft'), import('@components/solidJsTabs/tabs')]);
  appSidebarLeft.createTab(AppBlahIdentityTab).open();
}

async function act(banner: SuccessionBanner, cutoff: number, refresh: () => void) {
  if(banner.open === 'identity') return openBlahIdentity();
  if(banner.open === 'popup') return (await import('@lib/blah/SuccessionPopup')).default({cutoff});
  // A device without the seed becomes a holder, which the banner then offers the update itself.
  const {enterRecoveryWords} = await import('@lib/blah/RecoveryWords');
  enterRecoveryWords((request) => rootScope.managers.appAccountManager.blahIdentity(request), refresh);
}

export default function createSuccessionSuggestion(): PendingSuggestionController {
  const [status, setStatus] = createSignal<SuccessionStatus>();
  const [closed, setClosed] = createSignal(false);
  const refresh = (): void => void rootScope.managers.appAccountManager.blahSuccession({action: 'status'}).then(setStatus).catch(() => {});
  if(blah) refresh();
  const banner = createMemo(() => {
    const current = status();
    return current && successionBanner(current);
  });
  function SuccessionSuggestion() {
    const emoji = '🔑';
    return <SimpleSuggestion emoji={emoji} danger={!banner()!.closable}
      title={i18n('BlahSuccessionTitle')}
      subtitle={i18n(banner()!.key, banner()!.args)}
      onClick={() => void act(banner()!, status()!.cutoff, refresh)}
      onClose={banner()!.closable ? () => setClosed(true) : undefined} />;
  }
  return {available: () => !!banner() && !closed(), component: SuccessionSuggestion};
}
