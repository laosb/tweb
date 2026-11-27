import {describe, expect, it} from 'vitest';
import {create, otherPhrase, phrase, state} from './identityFixture';
import {bindIdentity, identityAction} from '@lib/blah/identity';
import {encode} from '@lib/blah/vault';

// Any bytes the mock runtime cannot read stand for a profile signed before Diem v5.
const legacy = encode(new TextEncoder().encode('v4 profile'));
const fields = new Uint8Array([0xa1, 0x09, 0x80]);
const id = '01'.repeat(32);

async function legacyCustody(holder = true) {
  const {identity} = await create();
  if(!holder) await identityAction(1, {action: 'removeWords'});
  state.store.set('custody:slot:1', {...state.store.get('custody:slot:1'), profile: legacy});
  state.operation.mockClear(); state.publish.mockClear();
  return {identity, custody: structuredClone(state.store.get('custody:slot:1'))};
}

const created = () => state.operation.mock.calls.filter(([operation]) => operation === 'create');

describe('profiles that predate Diem v5', () => {
  it('re-signs a holder\'s custody from the home DC\'s fields with the same device, then publishes it', async() => {
    const {identity, custody} = await legacyCustody();
    // An unanswered PUT of the old bytes must not be replayed before the new revision.
    state.store.set('hosting:' + id, {domain: 'example.org', held: ['alice'], proofs: {},
      pending: {profile: [118, 52], via: 'alice', labels: ['alice']}});
    state.upgrade.mockResolvedValue(fields);
    const {identity: upgraded} = await identityAction(1, {action: 'inspect'});
    expect(state.upgrade).toHaveBeenCalledWith('dc.example.org', id);
    expect(created()).toHaveLength(1);
    expect(created()[0][2]).toEqual({fields});
    expect(upgraded.id).toBe(identity.id);
    expect(upgraded.devices.map((device) => device.id)).toEqual([identity.devices[0].id]);
    expect(state.store.get('custody:slot:1').device.publicKey).toEqual(custody.device.publicKey);
    expect(state.publish).toHaveBeenCalledOnce();
    expect([...state.published]).toEqual(upgraded.profile);
    expect(upgraded.publicationPending).toBe(false);
  });

  it('leaves custody untouched when the home DC has nothing to upgrade from', async() => {
    const {custody} = await legacyCustody();
    await expect(identityAction(1, {action: 'inspect'})).rejects.toThrow('BLAH_PROFILE_UPGRADE_UNAVAILABLE');
    state.upgrade.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(identityAction(1, {action: 'renew'})).rejects.toThrow('BLAH_PROFILE_UPGRADE_UNAVAILABLE');
    expect(created()).toHaveLength(0);
    expect(state.publish).not.toHaveBeenCalled();
    expect(state.store.get('custody:slot:1')).toEqual(custody);
  });

  it('shows a non-holder the identity, and upgrades once its recovery words are entered', async() => {
    const {identity, custody} = await legacyCustody(false);
    const {identity: shown} = await identityAction(1, {action: 'inspect'});
    expect(shown).toMatchObject({id: identity.id, holder: false, upgradeRequired: true, domains: [identity.domain]});
    await expect(bindIdentity(1)).rejects.toThrow('BLAH_PROFILE_UPGRADE_WORDS');
    await expect(identityAction(1, {action: 'enterWords', phrase: otherPhrase})).rejects.toThrow('do not match');
    expect(state.upgrade).not.toHaveBeenCalled();
    state.upgrade.mockResolvedValue(fields);
    const {identity: upgraded} = await identityAction(1, {action: 'enterWords', phrase});
    expect(upgraded).toMatchObject({id: identity.id, holder: true});
    expect(upgraded.upgradeRequired).toBeUndefined();
    expect(created()[0][2]).toEqual({fields});
    expect(state.store.get('custody:slot:1').device.publicKey).toEqual(custody.device.publicKey);
    expect(upgraded.devices.map((device) => device.id)).toEqual([identity.devices[0].id]);
  });

  it('signs in with recovery words at a domain that still serves an old profile', async() => {
    state.published = new TextEncoder().encode('v4 profile');
    await expect(identityAction(2, {action: 'restore', domain: 'alice.example.org', phrase})).rejects.toThrow('BLAH_PROFILE_UPGRADE_NOT_FOUND');
    expect(state.store.has('custody:slot:2')).toBe(false);
    state.upgrade.mockResolvedValue(fields);
    const {identity} = await identityAction(2, {action: 'restore', domain: 'alice.example.org', phrase});
    expect(state.upgrade).toHaveBeenLastCalledWith('dc.example.org', id);
    expect(state.operation.mock.calls.some(([operation]) => operation === 'enroll')).toBe(false);
    expect(created()[0][2]).toEqual({fields});
    expect(identity).toMatchObject({id, domain: 'alice.example.org', holder: true});
    expect(identity.devices).toHaveLength(1);
  });
});
