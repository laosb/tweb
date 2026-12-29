import {describe, expect, it, vi} from 'vitest';

const runtime = vi.hoisted(() => ({cutoff: undefined as number | undefined}));
vi.mock('@lib/blah/runtime', () => ({loadedLegacyCutoff: () => runtime.cutoff}));
vi.mock('@lib/langPack', () => ({default: {
  format: (key: string, _plain: boolean, args?: string[]) => args ? `${key}(${args.join(',')})` : key,
  getDateTimeFormat: (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', {...options, timeZone: 'UTC'})
}}));
import {cutoffDate, identityErrorKey, identityErrorText} from '@lib/blah/identityError';
import {chatIdentityError} from '@lib/blah/chatIdentityError';

const cutoff = 1_798_761_600;

describe('identity error texts', () => {
  it.each([
    [{type: 'IDENTITY_ALGORITHM_RETIRED'}, 'BlahIdentityRetired'],
    [new Error('legacyAlgorithm'), 'BlahIdentityRetired'],
    [{type: 'hostingProblem', code: 'legacy-algorithm'}, 'BlahIdentityRetired'],
    [{type: 'IDENTITY_SUCCEEDED'}, 'BlahIdentitySucceeded'],
    [{type: 'IDENTITY_SUCCESSION_CLOSED'}, 'BlahSuccessionClosed'],
    [{type: 'hostingProblem', code: 'succession-closed'}, 'BlahSuccessionClosed'],
    [{type: 'IDENTITY_SUCCESSION_INVALID'}, 'BlahSuccessionRefused'],
    [{type: 'hostingProblem', code: 'invalid-succession'}, 'BlahSuccessionRefused'],
    [{type: 'successionUnsupported'}, 'BlahSuccessionHostUnsupported'],
    [{type: 'CHAT_ADMIN_REQUIRED'}, 'BlahChatCreatorRequired'],
    [new Error('BLAH_DC_RETIRED'), 'BlahDCRetired']
  ])('maps %o to %s', (error, key) => {
    expect(identityErrorKey(error)).toBe(key);
  });

  it('leaves other errors, a host code outside a problem, and object keys alone', () => {
    for(const error of [{type: 'IDENTITY_PROOF_INVALID'}, {type: 'nameTaken', code: 'succession-closed'}, new Error('toString'),
      {type: 'constructor'}, undefined, null]) {
      expect(identityErrorKey(error)).toBeUndefined();
      expect(identityErrorText(error, cutoff)).toBeUndefined();
    }
  });

  it('formats the cutoff as a local date and time, from the runtime when no view gives it', () => {
    expect(cutoffDate(cutoff)).toBe('January 1, 2027 at 12:00 AM');
    expect(identityErrorText({type: 'IDENTITY_SUCCEEDED'})).toBe('BlahIdentitySucceeded');
    expect(identityErrorText({type: 'IDENTITY_ALGORITHM_RETIRED'}, cutoff)).toBe(`BlahIdentityRetired(${cutoffDate(cutoff)})`);
    // Without a loaded runtime a dated text has no date to show.
    expect(identityErrorText({type: 'IDENTITY_ALGORITHM_RETIRED'})).toBeUndefined();
    runtime.cutoff = cutoff;
    expect(identityErrorText({type: 'IDENTITY_SUCCESSION_CLOSED'})).toBe(`BlahSuccessionClosed(${cutoffDate(cutoff)})`);
    expect(identityErrorText({message: 'BLAH_DC_RETIRED'})).toBe(`BlahDCRetired(${cutoffDate(cutoff)})`);
  });

  it('backs chat identity errors, after their own texts', () => {
    runtime.cutoff = cutoff;
    expect(chatIdentityError(new Error('legacyAlgorithm'))).toBe(`BlahIdentityRetired(${cutoffDate(cutoff)})`);
    expect(chatIdentityError({type: 'CHAT_ADMIN_REQUIRED'}, true)).toBe('BlahChatClaimDenied');
    expect(chatIdentityError({type: 'IDENTITY_PROOF_INVALID'})).toBe('BlahChatProofInvalid');
    expect(chatIdentityError({type: 'SOMETHING_ELSE'})).toBe('SOMETHING_ELSE');
  });
});
