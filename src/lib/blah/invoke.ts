import {getBlahConfig} from '@config/blah';
import type MTPNetworker from '@lib/mtproto/networker';
import Schema from '@lib/mtproto/schema';
import {TLSerialization} from '@lib/mtproto/tl_utils';
import type {InvokeApiOptions} from '@types';
import {bindIdentity, chatIdentityForId, identityDiemKind, numberIdentity, completeEnrollment, pruneSessionDevices, withIdentity, withResourceIdentity} from '@lib/blah/identity';
import {diem} from '@lib/blah/wasm';

// Keep chat dispatch in the same static worker graph as its signer/custody. A lazy
// chunk importing the worker entry again loses the entry URL's query parameters
// and creates a second instance of its custody state.
export {chatIdentityAction} from '@lib/blah/chatIdentity';
export {deviceLinkAction} from '@appManagers/blahDeviceLink';

// Application schema extension: upstream generated Telegram schemas remain untouched.
Schema.API.constructors.push(
  {id: 0xbc65209e | 0, predicate: 'blah.sessionDevices', type: 'blah.SessionDevices',
    params: [{name: 'sessions', type: 'Vector<blah.SessionDevice>'}, {name: 'retired', type: 'Vector<bytes>'}]},
  {id: 0x71d54a81, predicate: 'blah.sessionDevice', type: 'blah.SessionDevice',
    params: [{name: 'hash', type: 'long'}, {name: 'device', type: 'bytes'}]},
  {id: 0x0e8e43c5, predicate: 'blah.deviceLink', type: 'blah.DeviceLink',
    params: [{name: 'flags', type: '#'}, {name: 'request', type: 'bytes'}, {name: 'response', type: 'flags.0?bytes'}]},
  {id: 0x2b2e0aab, predicate: 'blah.identityChallenge', type: 'blah.IdentityChallenge',
    params: [{name: 'data', type: 'bytes'}, {name: 'expires_at', type: 'int'}]},
  {id: 0xc0d31b67 | 0, predicate: 'blah.resourceProfile', type: 'blah.ResourceProfile',
    params: [{name: 'id', type: 'long'}, {name: 'profile', type: 'bytes'}]}
);
delete Schema.API.constructorsIndex;
Schema.API.methods.push(
  {id: 0x0ea8e1b2, method: 'blah.getSessionDevices', params: [], type: 'blah.SessionDevices'},
  {id: 0x0df49ce9, method: 'blah.getDeviceLink', params: [{name: 'token', type: 'bytes'}], type: 'blah.DeviceLink'},
  {id: 0xf7e9bfa5 | 0, method: 'blah.invokeWithDeviceLink', params: [{name: 'link', type: 'bytes'}, {name: 'query', type: '!X'}], type: 'X'},
  {id: 0xdceefd53 | 0, method: 'blah.requestIdentityChallenge', params: [{name: 'domain', type: 'string'}], type: 'blah.IdentityChallenge'},
  {id: 0x61b4c668, method: 'blah.invokeWithIdentityProof', params: [{name: 'proof', type: 'bytes'}, {name: 'query', type: '!X'}], type: 'X'},
  {id: 0x517800c0, method: 'blah.getUserProfile', params: [{name: 'id', type: 'Vector<InputUser>'}], type: 'Vector<blah.ResourceProfile>'},
  {id: 0x8344006d | 0, method: 'blah.getChannelProfile', params: [{name: 'id', type: 'Vector<InputChannel>'}], type: 'Vector<blah.ResourceProfile>'},
  {id: 0xff5c6967 | 0, method: 'blah.getStickerSetProfile', params: [{name: 'id', type: 'Vector<InputStickerSet>'}], type: 'Vector<blah.ResourceProfile>'}
);

export type BlahInvokeOptions = InvokeApiOptions & {blahResourceIdentity?: string, blahDeviceLink?: Uint8Array};

async function chatIdentityCall(slot: number, networker: MTPNetworker, method: string, params: any, options: BlahInvokeOptions) {
  if(options.blahResourceIdentity) return provenCall(slot, networker, method, params, options);
  const target = method === 'channels.deleteChannel' ? params.channel : params.peer;
  const identity = target?.channel_id && await chatIdentityForId(slot, Number(target.channel_id), async(domain) => {
    const {peer} = await networker.wrapApiCall('contacts.resolveUsername', {username: domain}, {ignoreErrors: true});
    return peer._ === 'peerChannel' ? Number(peer.channel_id) : undefined;
  });
  return identity ? provenCall(slot, networker, method, params, {...options, blahResourceIdentity: identity.id}) :
    networker.wrapApiCall(method, params, options);
}

export async function provenCall(slot: number, networker: MTPNetworker, method: string, params: unknown, options: BlahInvokeOptions = {}) {
  const resourceId = options.blahResourceIdentity;
  // A chat identity homed on another DC is relayed there: the runtime then signs this slot's
  // user as the acting user (statement v2). At the chat's own home it ignores the profile.
  const actorProfile = resourceId ? await withIdentity(slot, async(_secret, info) => info.profile, false) : null;
  const use = resourceId ? <T>(action: Parameters<typeof withIdentity<T>>[1]) => withResourceIdentity(slot, resourceId, action, false) :
    <T>(action: Parameters<typeof withIdentity<T>>[1]) => withIdentity(slot, action);
  const domain = resourceId ? await use(async(secret) => secret.domain) : await bindIdentity(slot);
  const kind = await identityDiemKind(resourceId);
  const challenge = await networker.wrapApiCall('blah.requestIdentityChallenge', {domain}, {ignoreErrors: true});
  // Sending the challenge first establishes/binds a PFS key on a cold networker.
  const binding = networker.getIdentityBinding();
  const query = new TLSerialization();
  const resultType = query.storeMethod(method, params);
  const queryBytes = query.getBytes(true);
  const proof = await use(async(secret) => {
    const result = await diem('prove', secret, {challengeKind: 'invocation',
      challenge: challenge.data, approvedChallenge: challenge.data, expiresAt: challenge.expires_at,
      query: queryBytes, actorProfile, ...binding}, slot, kind);
    return new Uint8Array(result.proof);
  });
  const current = networker.getIdentityBinding();
  if(current.keyID !== binding.keyID || current.sessionID !== binding.sessionID || networker.isStopped()) {
    throw new Error('MTProto session changed. Retry sign-in for a fresh device challenge.');
  }
  return networker.wrapApiCall('blah.invokeWithIdentityProof', {proof, query: (serializer: TLSerialization) => {
    serializer.storeRawBytes(queryBytes);
    return resultType;
  }}, {...options, ignoreErrors: true});
}

/** Keep single-use proof retries outside generic API migration/retry handling. */
export function invokeBlah(slot: number, networker: MTPNetworker, method: string, params: any, options: BlahInvokeOptions) {
  if(networker.dcId !== 1) throw new Error('Wrong Blah home DC.');
  const proofRequired = !!options.blahResourceIdentity || method === 'auth.sendCode' || method === 'auth.signUp' ||
    method === 'auth.acceptLoginToken' || (method === 'auth.exportLoginToken' && !options.blahDeviceLink);
  if(method === 'auth.importLoginToken' || method.includes('PasskeyLogin')) {
    throw new Error('Blah requires browser identity sign-in.');
  }
  if(method === 'auth.acceptLoginToken' && !options.blahDeviceLink) throw {type: 'DEVICE_LINK_REQUIRED'};
  let queryMethod = method;
  let queryParams = params;
  if(options.blahDeviceLink) {
    if(method !== 'auth.exportLoginToken' && method !== 'auth.acceptLoginToken') throw {type: 'DEVICE_LINK_INVALID'};
    queryMethod = 'blah.invokeWithDeviceLink';
    queryParams = {link: options.blahDeviceLink, query: (serializer: TLSerialization) => serializer.storeMethod(method, params)};
  }
  const promise = method === 'channels.deleteChannel' || method === 'messages.editChatCreator' ?
    chatIdentityCall(slot, networker, method, params, options) :
    proofRequired ? provenCall(slot, networker, queryMethod, queryParams, options) : networker.wrapApiCall(queryMethod, queryParams, options);
  return promise.then(async(result) => {
    const authorization = (result?._ === 'auth.sentCodeSuccess' || result?._ === 'auth.loginTokenSuccess') ? result.authorization : result;
    if(authorization?._ === 'auth.authorization' && getBlahConfig(slot)?.home &&
      ['auth.exportLoginToken', 'auth.sendCode', 'auth.signIn', 'auth.signUp', 'auth.checkPassword', 'auth.recoverPassword'].includes(method)) {
      await completeEnrollment(slot);
      await numberIdentity(slot, String(authorization.user.id));
      try {
        await provenCall(slot, networker, 'account.getAuthorizations', {});
      } catch(cause) {
        const error = cause as {type?: string, message?: string};
        throw new Error('Publish the latest profile (now containing your account number), then sign in again. ' + (error.type || error.message));
      }
    }
    if(authorization?._ === 'auth.authorization' && ['auth.exportLoginToken', 'auth.sendCode', 'auth.signIn', 'auth.signUp', 'auth.checkPassword', 'auth.recoverPassword'].includes(method)) {
      void (async() => {
        await pruneSessionDevices(slot, () => networker.wrapApiCall('blah.getSessionDevices', {}));
      })().catch(() => {});
    }
    return result;
  });
}
