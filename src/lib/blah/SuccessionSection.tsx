import {createEffect, createSignal, on, onCleanup, Show, type JSX} from 'solid-js';
import Row from '@components/rowTsx';
import Section from '@components/section';
import {i18n} from '@lib/langPack';
import rootScope from '@lib/rootScope';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {cutoffDate} from '@lib/blah/identityError';
import {enterRecoveryWords} from '@lib/blah/RecoveryWords';
import showSuccessionPopup from '@lib/blah/SuccessionPopup';
import type {IdentityActions, IdentityView} from '@lib/blah/identity';
import type {SuccessionStatus} from '@lib/blah/succession';

export type SuccessionSectionProps = {
  identity: IdentityView,
  action: IdentityActions,
  onIdentity: (identity: IdentityView) => void
};

/** What Blah Identity offers for a legacy identity: the same states and actions as the chat-list banner. */
export type SuccessionOffer = 'resume' | 'start' | 'words' | 'retired';
export function successionOffer(status: SuccessionStatus, now = Date.now() / 1000): SuccessionOffer | undefined {
  if(status.phase) return 'resume';
  if(!status.legacy) return;
  if(now >= status.cutoff) return 'retired';
  return status.holder ? 'start' : 'words';
}

/** Blah Identity's offer to replace a legacy identity's keys, shown above its details. */
export default function SuccessionSection(props: SuccessionSectionProps): JSX.Element {
  const managers = bindManagersToSession(rootScope.managers);
  const [status, setStatus] = createSignal<SuccessionStatus>();
  let disposed = false;
  onCleanup(() => { disposed = true; });
  const id = () => props.identity.kind === 'channel' ? props.identity.id : undefined;
  const date = () => cutoffDate(props.identity.cutoff);
  function load() {
    void managers.appAccountManager.blahSuccession({action: 'status', id: id()})
    .then((result) => { if(!disposed) setStatus(result); }).catch(() => {});
  }
  createEffect(on(() => [props.identity.id, props.identity.holder, props.identity.legacy], load));
  const offer = () => {
    const current = status();
    return current && successionOffer(current);
  };
  const open = () => showSuccessionPopup({id: id(), cutoff: props.identity.cutoff, onDone: () => { props.onIdentity(props.identity); load(); }});
  const words = () => enterRecoveryWords(props.action, () => {
    void props.action({action: 'inspect'}).then((result) => { if(!disposed && result.identity) props.onIdentity(result.identity); });
  });
  const caption = (): JSX.Element => {
    switch(offer()) {
      case 'resume': return i18n('BlahSuccessionResume');
      case 'retired': return i18n('BlahIdentityRetired', [date()]);
      case 'words': return i18n(id() ? 'BlahKeyRetiring' : 'BlahSuccessionBannerSeedless', [date()]);
      default: return i18n(id() ? 'BlahKeyRetiring' : 'BlahSuccessionBanner', [date()]);
    }
  };
  return <Show when={offer()}>
    <Section caption={caption()}>
      <Show when={offer() === 'words'} fallback={<Show when={offer() !== 'retired'}>
        <Row clickable={open}><Row.Icon icon="key" />
          <Row.Title>{i18n(id() ? 'BlahSuccessionChat' : 'BlahSuccessionTitle')}</Row.Title></Row>
      </Show>}>
        <Row clickable={words}><Row.Icon icon="key" /><Row.Title>{i18n('BlahEnterRecoveryWords')}</Row.Title></Row>
      </Show>
    </Section>
  </Show>;
}
