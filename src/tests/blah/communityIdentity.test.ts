import {describe, expect, it} from 'vitest';
import {create, otherPhrase, phrase, state} from './identityFixture';
import {identityAction, identityDiemKind, numberIdentity} from '@lib/blah/identity';

const communityId = '1002147483650';
const prepare = (attempt = 'hub', profileKind: 'channel' | 'community' = 'community', words = phrase) => identityAction(1,
  {action: 'create', kind: 'channel', profileKind, domain: 'hub.example.org', phrase: words, attempt});
const kinds = (operation: string) => state.operation.mock.calls.filter(([name]) => name === operation).map((call) => call[4]);

describe('community chat identities', () => {
  it('create, number, renew and change domains as a community profile', async() => {
    const {identity} = await prepare();
    expect(identity!.kind).toBe('channel');
    expect(kinds('create')).toEqual(['community']);
    expect(state.store.get('metadata:' + identity!.id)).toMatchObject({kind: 'channel', profileKind: 'community'});
    expect(await identityDiemKind(identity!.id)).toBe('community');
    await numberIdentity(1, communityId, identity!.id);
    expect(kinds('account')).toEqual(['community']);
    await identityAction(1, {action: 'renew', id: identity!.id});
    await identityAction(1, {action: 'domains', id: identity!.id, domains: ['hub.example.org', 'also.example.org']});
    expect(kinds('renew')).toEqual(['community']);
    expect(kinds('domains')).toEqual(['community']);
    expect(new Set(kinds('inspect'))).toEqual(new Set(['community']));
  });

  it('keeps custody saved before communities had a kind as a channel', async() => {
    const {identity} = await create(1, 'channel');
    const {profileKind: _, ...legacy} = state.store.get('metadata:' + identity!.id);
    state.store.set('metadata:' + identity!.id, legacy);
    expect(await identityDiemKind(identity!.id)).toBe('channel');
    expect(await identityDiemKind()).toBe('user');
    state.operation.mockClear();
    await numberIdentity(1, '25', identity!.id);
    expect(kinds('account')).toEqual(['channel']);
  });

  it('restores a published community profile with its own kind, whatever the form proposed', async() => {
    const {identity} = await prepare();
    state.published = new Uint8Array(identity!.profile);
    // Another browser: chat custody is shared by every slot of this one.
    for(const key of [...state.store.keys()]) if(key.includes(identity!.id)) state.store.delete(key);
    state.operation.mockClear();
    const restored = await identityAction(2, {action: 'restore', kind: 'channel', domain: identity!.domain, phrase});
    expect(restored.identity!.id).toBe(identity!.id);
    expect(kinds('enroll')).toEqual(['community']);
    expect(state.store.get('metadata:' + identity!.id)).toMatchObject({profileKind: 'community'});
  });

  it('still refuses to restore an account profile as a chat identity', async() => {
    const {identity} = await create();
    state.published = new Uint8Array(identity!.profile);
    await expect(identityAction(2, {action: 'restore', kind: 'channel', domain: identity!.domain, phrase})).rejects.toThrow('different identity kind');
  });

  it('resumes a setup attempt only with the kind it was prepared for', async() => {
    const first = await prepare('same');
    expect((await prepare('same')).identity!.id).toBe(first.identity!.id);
    await expect(prepare('same', 'channel')).rejects.toThrow('different recovery words');
    await expect(prepare('same', 'community', otherPhrase)).rejects.toThrow('different recovery words');
  });
});
