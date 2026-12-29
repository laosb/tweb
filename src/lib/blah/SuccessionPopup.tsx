import {createSignal, onCleanup, onMount, Show, type JSX} from 'solid-js';
import Button from '@components/buttonTsx';
import Row from '@components/rowTsx';
import PopupElement, {createPopup, usePopupContext} from '@components/popups/indexTsx';
import {passwordPopup} from '@components/popups/password';
import {i18n} from '@lib/langPack';
import rootScope from '@lib/rootScope';
import apiManagerProxy from '@lib/apiManagerProxy';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {hostingMessage} from '@lib/blah/hostingMessage';
import {cutoffDate, identityErrorText} from '@lib/blah/identityError';
import {exportProfile} from '@lib/blah/profileFiles';
import type {SuccessionRequest, SuccessionStatus} from '@lib/blah/succession';
import styles from '@lib/blah/identity.module.scss';

export type SuccessionPopupProps = {
  /** A chat identity's ID; the account's own identity when absent. */
  id?: string,
  cutoff: number,
  /** A chat identity finished (an account's finish reloads every tab instead). */
  onDone?: () => void
};

/** 1 explain and confirm, 2 publish (names move by themselves, an own domain by hand), 3 confirm with the DC. */
export type SuccessionStep = 'explain' | 'publish' | 'confirm' | 'done';
export function successionStep(status: SuccessionStatus): SuccessionStep {
  if(status.done) return 'done';
  if(!status.phase) return 'explain';
  return status.phase === 'signed' ? 'publish' : 'confirm';
}

/** The text for a failed step: identity and name-host codes, then hosting texts, then the error itself. */
export function successionErrorText(cause: unknown, cutoff: number): JSX.Element {
  const error = cause as {type?: string, message?: string};
  if(!error) return '';
  if(error.type === 'BLAH_PUBLICATION_PENDING') return i18n('BlahProfileNeedsPublication');
  if(error.type?.startsWith('BlahHosting')) return hostingMessage(cause);
  return identityErrorText(cause, cutoff) || error.type || error.message || '';
}

export function SuccessionFlow(props: SuccessionPopupProps & {onClose?: () => void}) {
  const managers = bindManagersToSession(rootScope.managers);
  const [status, setStatus] = createSignal<SuccessionStatus>();
  const [busy, setBusy] = createSignal(false);
  const [message, setMessage] = createSignal<JSX.Element>('');
  let closed = false, finished = false, passwordChecked = false;
  // Closed after the DC accepted, by OK or by the close button: custody was swapped, so the account reloads.
  onCleanup(() => { closed = true; if(status()?.done) finish(); });
  const step = (): SuccessionStep | undefined => {
    const current = status();
    return current && successionStep(current);
  };

  async function call(request: Omit<SuccessionRequest, 'id'>) {
    const result = await managers.appAccountManager.blahSuccession({...request, id: props.id});
    // A commit still in flight when the popup was closed finishes the same way once the DC accepted.
    if(!closed) setStatus(result);
    else if(result.done) finish();
    return result;
  }

  /** The DC's check needs the account's password when one is set, asked again when it went stale. */
  async function commit() {
    if(!(await managers.passwordManager.getState()).pFlags.has_password) {
      try { return await call({action: 'commit'}); } catch(error) {
        if((error as {type?: string}).type !== 'SESSION_PASSWORD_NEEDED') throw error;
      }
    }
    return passwordPopup({titleLangKey: 'PleaseEnterCurrentPassword', button: {langKey: 'BlahSuccessionStart'},
      shakeOnWrongPassword: true, rejectOtherErrors: true, callback: (password) => call({action: 'commit', password})});
  }

  /**
   * The DC's check asks for the password last, after the names moved: a set password is checked before anything
   * moves, so that a user who forgot it stops here instead of halfway. Once per popup; not after the names moved.
   */
  async function checkPassword() {
    if(passwordChecked || status()?.moved || status()?.transferring) return;
    if((await managers.passwordManager.getState()).pFlags.has_password) {
      await passwordPopup({titleLangKey: 'PleaseEnterCurrentPassword', button: {langKey: 'BlahSuccessionStart'},
        shakeOnWrongPassword: true, rejectOtherErrors: true, callback: (password) => call({action: 'checkPassword', password})});
    }
    passwordChecked = true;
  }

  async function advance(first: 'start' | 'transfer' | 'commit') {
    if(busy()) return;
    setBusy(true); setMessage('');
    try {
      if(first !== 'commit') await checkPassword();
      let current = first === 'commit' ? status()! : await call({action: first});
      if(first === 'start') current = await call({action: 'transfer'});
      if(current.phase === 'transferred' && !current.done) await commit();
    } catch(error) {
      if(closed) return;
      setMessage(successionErrorText(error, props.cutoff));
      await call({action: 'status'}).catch(() => {});
    } finally { if(!closed) setBusy(false); }
  }

  /** Before a host was asked to move the names (a host that can't, `successionUnsupported`): drop the update. */
  async function cancel() {
    if(busy()) return;
    setBusy(true); setMessage('');
    try { await call({action: 'discard'}); } catch(error) {
      if(!closed) setMessage(successionErrorText(error, props.cutoff));
    } finally { if(!closed) setBusy(false); }
  }

  onMount(() => { void call({action: 'status'}).catch((error) => setMessage(successionErrorText(error, props.cutoff))); });

  function finish() {
    if(finished) return;
    finished = true;
    if(props.id) { props.onDone?.(); if(!closed) props.onClose?.(); }
    // The account continues as the successor: every tab starts again and drops what it cached (refetch.ts).
    else apiManagerProxy.reloadEveryTab();
  }

  const index = () => ({explain: 1, publish: 2, confirm: 3, done: 3} as Record<SuccessionStep, number>)[step()!];
  return <div class={styles.panel}>
    <Show when={step()}>
      <p class={styles.sectionNote}>{index()} / 3</p>
      <Show when={step() === 'explain'}>
        <p>{i18n(props.id ? 'BlahSuccessionChat' : 'BlahSuccessionExplain')}</p>
        <Button primaryTransparent class="danger" text="BlahSuccessionStart" disabled={busy()} onClick={() => advance('start')} />
      </Show>
      <Show when={step() === 'publish'}>
        <Show when={status()!.publish?.length} fallback={<>
          <p>{i18n('BlahSuccessionMovingNames')}</p>
          <Button primaryFilled text="BlahSuccessionStart" disabled={busy()} onClick={() => advance('transfer')} />
          <Show when={!status()!.transferring && !status()!.moved}>
            <Button primaryTransparent text="Cancel" disabled={busy()} onClick={cancel} />
          </Show>
        </>}>
          <p>{i18n('BlahSuccessionPublishOwn', [status()!.publish!.join(', ')])}</p>
          <Row clickable={() => exportProfile('profile.cbor', new Uint8Array(status()!.profile!), 'application/cbor')} disabled={busy()}>
            <Row.Icon icon="document" /><Row.Title>{i18n('BlahExportProfile')}</Row.Title>
          </Row>
          <Button primaryFilled text="BlahCheckPublication" disabled={busy()} onClick={() => advance('transfer')} />
        </Show>
      </Show>
      <Show when={step() === 'confirm'}>
        <p>{i18n('BlahSuccessionConfirming')}</p>
        <Button primaryFilled text="BlahSuccessionStart" disabled={busy()} onClick={() => advance('commit')} />
      </Show>
      <Show when={step() === 'done'}>
        <p>{i18n('BlahSuccessionDone')}</p>
        <Button primaryFilled text="OK" onClick={finish} />
      </Show>
      <Show when={step() !== 'done'}>
        <p class={styles.sectionNote}>{i18n('BlahKeyRetiring', [cutoffDate(props.cutoff)])}</p>
      </Show>
    </Show>
    <p role="status">{busy() ? i18n('PleaseWait') : message()}</p>
  </div>;
}

/** The identity succession popup; it resumes a journaled succession at its phase. */
export default function showSuccessionPopup(props: SuccessionPopupProps) {
  function Content() {
    const popup = usePopupContext();
    return <SuccessionFlow {...props} onClose={() => popup.hide()} />;
  }
  createPopup(() => <PopupElement class={styles.setupPopup} closable>
    <PopupElement.Header><PopupElement.CloseButton />
      <PopupElement.Title title={props.id ? 'BlahSuccessionChat' : 'BlahSuccessionTitle'} /></PopupElement.Header>
    <PopupElement.Scrollable><PopupElement.Body class={styles.setupBody}>
      <Content />
    </PopupElement.Body></PopupElement.Scrollable>
  </PopupElement>);
}
