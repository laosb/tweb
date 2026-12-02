import {createEffect, createSignal, onCleanup, onMount, Show} from 'solid-js';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import Row from '@components/rowTsx';
import {InputFieldTsx} from '@components/inputFieldTsx';
import type {AvatarEditPayload} from '@components/avatarEdit';
import type {Chat, ChannelsCreateChannel} from '@layer';
import {i18n} from '@lib/langPack';
import rootScope from '@lib/rootScope';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {getCurrentAccount} from '@lib/accounts/getCurrentAccount';
import {verifyResourceProfile} from '@lib/blah/resourceProfiles';
import {profileDomain} from '@lib/blah/profile';
import type {ChatIdentityChange} from '@lib/blah/chatIdentity';
import {canBindChatIdentity} from '@lib/blah/chatProfileKind';
import {HostedNameChoice} from '@lib/blah/HostedNameChooser';
import showChatIdentitySetup, {chatIdentityError} from '@lib/blah/ChatIdentitySetup';
import styles from '@lib/blah/identity.module.scss';

/** Form-local state keeps the upstream hooks small and the cancelled attempt reusable. */
export default function useCrossServer(chat?: Chat.chat | Chat.channel | Chat.community | Chat.communityForbidden) {
  const managers = bindManagersToSession(rootScope.managers);
  const accountNumber = getCurrentAccount();
  const eligible = !chat || canBindChatIdentity(chat);
  const [visible, setVisible] = createSignal(!chat);
  const [enabled, setEnabled] = createSignal(false);
  const [boundDomain, setBoundDomain] = createSignal<string>();
  const [domain, setDomain] = createSignal('');
  const [hostingAvailable, setHostingAvailable] = createSignal(false);
  const [hosted, setHosted] = createSignal(false);
  const [placeholder, setPlaceholder] = createSignal('news.example.org');
  const [error, setError] = createSignal('');
  const attempt = crypto.randomUUID();
  let alive = true;
  onCleanup(() => { alive = false; });
  onMount(() => {
    if(!eligible) return;
    void managers.appAccountManager.blahIdentity({action: 'hostingCapability'}).then((result) => {
      if(alive) setHostingAvailable(!!result.hostingAvailable);
    }).catch(() => {});
    // Use the account identity domain as the initial suggestion.
    void managers.appAccountManager.blahIdentity({action: 'suggestDomain'}).then(({domain}) => {
      if(alive && domain) setPlaceholder(`news.${domain}`);
    }).catch(() => {});
    if(chat) void managers.appProfileManager.getBlahResourceProfiles([chat.id.toPeerId(true)]).then(async([profile]) => {
      if(!profile) return;
      if(profile.status === 'present') {
        // A just-bound chat can still have the proposed, unnumbered profile at its home.
        const identity = await verifyResourceProfile(accountNumber, 'channel', String(chat.id), profile.profile.profile, true);
        if(!alive || !identity) return;
        setEnabled(true); setBoundDomain(identity.domains[0] || identity.identityId);
      }
      if(alive) setVisible(true);
    }).catch(() => {});
  });
  const dirty = () => visible() && enabled() && !boundDomain();
  const execute = async(change: ChatIdentityChange) => {
    setError('');
    try {
      const checked = hosted() ? undefined : profileDomain(domain());
      const result = await showChatIdentitySetup({domain: checked, hosted: hosted(), attempt, change,
        action: (request) => managers.appAccountManager.blahChatIdentity(request),
        identityAction: (request) => managers.appAccountManager.blahIdentity(request)});
      // A form that stays open (a community's) now shows the binding instead of offering another.
      const {identity} = await managers.appAccountManager.blahIdentity({action: 'attempt', kind: 'channel', attempt}).catch((): {identity?: undefined} => ({}));
      if(alive) setBoundDomain(identity?.domain || checked);
      return result;
    } catch(error) {
      if(alive && (error as Error).message !== 'BLAH_CHAT_CANCELLED') setError(chatIdentityError(error));
      throw error;
    }
  };
  return {
    enabled: dirty,
    row: <Show when={eligible && visible()}><div class={styles.panel}>
      <Row disabled={!!boundDomain()}>
        <Row.CheckboxFieldToggle><CheckboxFieldTsx toggle checked={enabled()} disabled={!!boundDomain()} onChange={setEnabled} /></Row.CheckboxFieldToggle>
        <Row.Title>{i18n('BlahCrossServer')}</Row.Title>
        <Row.Subtitle>{boundDomain() || i18n('BlahCrossServerHelp')}</Row.Subtitle>
      </Row>
      <Show when={dirty()}>
        <Show when={hostingAvailable()}><HostedNameChoice hosted={hosted()} onChange={setHosted} /></Show>
        <Show when={!hosted()}><InputFieldTsx plainText label="BlahProfileDomain" value={domain()} onRawInput={setDomain}
          instanceRef={(field) => { createEffect(() => { (field.input as HTMLInputElement).placeholder = placeholder(); }); }} /></Show>
      </Show>
      <p role="status">{error()}</p>
    </div></Show>,
    createChannel: async(options: ChannelsCreateChannel) => (await execute({action: 'createChannel', options})).chatId,
    createChat: (title: string, userIds: UserId[]) => execute({action: 'createChat', title, userIds}),
    createCommunity: async(options: {title: string, about?: string, peerId: PeerId, hidden?: boolean}) => {
      const {chatId} = await execute({action: 'createCommunity', options: {title: options.title, about: options.about || undefined,
        hidden: options.hidden || undefined, peer: await managers.appPeersManager.getInputPeerById(options.peerId)}});
      // What appCommunitiesManager.createCommunity does after its own RPC: learn the joined list and the full community.
      await managers.appCommunitiesManager.reloadCommunity(chatId.toChatId());
      return chatId.toChatId();
    },
    /** Binds with an unchanged title; the form then saves its own edits as usual. */
    bind: async(chatId: ChatId, title: string) => {
      try {
        await execute({action: 'edit', chatId, title});
        return true;
      } catch(error) {
        if((error as Error).message === 'BLAH_CHAT_CANCELLED') return false;
        throw error;
      }
    },
    save: async(change: Omit<Extract<ChatIdentityChange, {action: 'edit'}>, 'action' | 'photo'> & {uploadAvatar?: AvatarEditPayload},
      setSaving: (value: boolean) => void, close: () => void) => {
      setSaving(true);
      try {
        // Validate before even uploading a new photo.
        if(!hosted()) profileDomain(domain());
        const {uploadAvatar, ...fields} = change;
        await execute({action: 'edit', ...fields, photo: uploadAvatar && await uploadAvatar.file()});
        if(alive) close();
      } catch(cause) {
        if(alive && (cause as Error).message !== 'BLAH_CHAT_CANCELLED') setError(chatIdentityError(cause));
      } finally { if(alive) setSaving(false); }
    }
  };
}
