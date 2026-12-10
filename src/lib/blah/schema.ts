import blah from '@config/blah';
import Schema from '@lib/mtproto/schema';
import type {TLSerialization} from '@lib/mtproto/tl_utils';

/** The Blah layer this client speaks (`// LAYER` of Teleblah's Schemas/blah.tl). */
export const BLAH_LAYER = 2;
const invokeWithLayer = 0xfb8f651a | 0;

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
    params: [{name: 'id', type: 'long'}, {name: 'profile', type: 'bytes'}]},
  {id: 0x49df2152, predicate: 'blah.identitySuccessionEmpty', type: 'blah.IdentitySuccession', params: []},
  {id: 0x65a19cbc, predicate: 'blah.identitySuccession', type: 'blah.IdentitySuccession',
    params: [{name: 'record', type: 'bytes'}]}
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
  {id: 0xff5c6967 | 0, method: 'blah.getStickerSetProfile', params: [{name: 'id', type: 'Vector<InputStickerSet>'}], type: 'Vector<blah.ResourceProfile>'},
  {id: invokeWithLayer, method: 'blah.invokeWithLayer', params: [{name: 'layer', type: 'int'}, {name: 'query', type: '!X'}], type: 'X'},
  {id: 0xacbe87c2 | 0, method: 'blah.succeedIdentity', params: [{name: 'flags', type: '#'}, {name: 'succession', type: 'bytes'},
    {name: 'password', type: 'flags.0?InputCheckPasswordSRP'}], type: 'Bool'},
  {id: 0x3e8e6b05, method: 'blah.getIdentitySuccession', params: [{name: 'identity', type: 'bytes'}], type: 'blah.IdentitySuccession'}
);

/**
 * Announces the Blah layer on a new session: written just before upstream's `invokeWithLayer`, so the
 * call becomes `blah.invokeWithLayer(BLAH_LAYER, invokeWithLayer(…, initConnection(…, query)))`. It wraps
 * any `blah.invokeWithIdentityProof` from outside, so proof query bytes do not change. Blah builds only.
 */
export function storeBlahLayer(serializer: TLSerialization) {
  if(!blah) return;
  serializer.storeInt(invokeWithLayer, 'blah.invokeWithLayer');
  serializer.storeInt(BLAH_LAYER, 'layer');
}
