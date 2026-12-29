import {createSignal, onCleanup, onMount} from 'solid-js';
import Button from '@components/buttonTsx';
import InputField, {InputState} from '@components/inputField';
import MediaHeader from '@components/mediaHeader';
import {blahStartupErrors} from '@config/blah';
import focusWhenSettled from '@helpers/dom/focusWhenSettled';
import {createAppURLForAccount} from '@lib/accounts/createAppURLForAccount';
import {useAuthFlow} from '@/pages/authFlow';
import apiManagerProxy from '@lib/apiManagerProxy';
import {connectDC, savedDC} from '@lib/blah/discovery';
import {i18n} from '@lib/langPack';
import {identityErrorText} from '@lib/blah/identityError';
import AuthCard from '@/pages/AuthCard';
import styles from '@/pages/authFlow.module.scss';

/** The first Blah sign-in step; all presentation comes from the auth components. */
export default function HomeDCCard() {
  const {accountNumber: slot, isLeaving} = useAuthFlow();
  const [busy, setBusy] = createSignal(false);
  // A retired DC's code reads as its dated text; other discovery errors are already sentences.
  const text = (message: string) => message && (identityErrorText({message}) ?? message);
  const [error, setError] = createSignal(text(blahStartupErrors.get(slot) || ''));
  let cancelled = false;
  let edited = false;
  const isGone = () => cancelled || isLeaving();
  let form!: HTMLFormElement;
  const field = new InputField({
    label: 'BlahDCDomain', plainText: true, name: 'dc-domain', required: true,
    autocomplete: 'url',
    onRawInput: () => { edited = true; field.setState(InputState.Neutral); setError(''); }
  });
  const input = field.input as HTMLInputElement;
  input.autocapitalize = 'none';
  input.spellcheck = false;
  input.placeholder = 'dc.example.org';
  input.setAttribute('aria-describedby', 'blah-dc-status');

  onMount(() => {
    void savedDC(slot).then((saved) => {
      if(isGone() || edited) return;
      field.value = saved?.domain || new URL(location.href).searchParams.get('dc') || '';
      setError(text(blahStartupErrors.get(slot) || ''));
    }).catch((error) => { if(!isGone()) setError(String(error)); });
  });
  const cancelFocus = focusWhenSettled(input, () =>
    document.activeElement === document.body || document.activeElement === input);
  onCleanup(() => { cancelled = true; cancelFocus(); });

  async function connect(event: SubmitEvent) {
    event.preventDefault();
    if(busy()) return;
    setBusy(true);
    setError('');
    input.readOnly = true;
    try {
      await connectDC(field.value, slot);
      // Other tabs must join the new worker/profile set before this slot signs in.
      if(!isGone()) apiManagerProxy.reloadEveryTab([], createAppURLForAccount(slot));
    } catch(error) {
      if(isGone()) return;
      setError(text(error instanceof Error ? error.message : String(error)));
      field.setState(InputState.Error);
      input.focus();
    } finally {
      if(!isGone()) { setBusy(false); input.readOnly = false; }
    }
  }

  return <AuthCard inputWrapper={false} header={<MediaHeader>
    <MediaHeader.Title tag="h1">{i18n('BlahDCConnect')}</MediaHeader.Title>
    <MediaHeader.Subtitle>{i18n('BlahDCDescription')}</MediaHeader.Subtitle>
  </MediaHeader>}>
    <form ref={form} class="input-wrapper" onSubmit={connect} aria-busy={busy()}>
      {field.container}
      <div id="blah-dc-status" class={styles.errorLabel} role="status">
        {busy() ? i18n('BlahDCLoading') : error()}
      </div>
      <Button onClick={() => form.requestSubmit()}
        class="btn-primary btn-color-primary" disabled={busy()} text="BlahDCConnect" />
    </form>
  </AuthCard>;
}
