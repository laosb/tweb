import I18n, {i18n, type LangPackKey} from '@lib/langPack';
import {loadedLegacyCutoff} from '@lib/blah/runtime';

type IdentityError = {type?: string, code?: string, message?: string};

/** RPC errors, runtime (`BlahErrorCode`, hosting client) and name-host problem codes of the key migration. */
const keys: Record<string, LangPackKey> = {
  IDENTITY_ALGORITHM_RETIRED: 'BlahIdentityRetired',
  legacyAlgorithm: 'BlahIdentityRetired',
  'legacy-algorithm': 'BlahIdentityRetired',
  IDENTITY_SUCCEEDED: 'BlahIdentitySucceeded',
  IDENTITY_SUCCESSION_CLOSED: 'BlahSuccessionClosed',
  'succession-closed': 'BlahSuccessionClosed',
  IDENTITY_SUCCESSION_INVALID: 'BlahSuccessionRefused',
  'invalid-succession': 'BlahSuccessionRefused',
  successionUnsupported: 'BlahSuccessionHostUnsupported',
  CHAT_ADMIN_REQUIRED: 'BlahChatCreatorRequired',
  // discovery.ts `dcRetired`: the DC adopted or followed still signs with a legacy key after the cutoff.
  BLAH_DC_RETIRED: 'BlahDCRetired'
};
/** Keys whose `%1$s` is the legacy cutoff. */
const dated = new Set<LangPackKey>(['BlahIdentityRetired', 'BlahSuccessionClosed', 'BlahDCRetired']);

/** The text key for an identity error, else undefined. Reads `type`, a host problem's `code`, then `message`. */
export function identityErrorKey(cause: unknown): LangPackKey | undefined {
  const error = cause as IdentityError;
  const key = (code: string) => Object.prototype.hasOwnProperty.call(keys, code ?? '') ? keys[code] : undefined;
  return error ? key(error.type) || (error.type === 'hostingProblem' ? key(error.code) : undefined) || key(error.message) : undefined;
}

/** The legacy cutoff as the user's local date and time. */
export function cutoffDate(cutoff: number) {
  return I18n.getDateTimeFormat({dateStyle: 'long', timeStyle: 'short'}).format(cutoff * 1000);
}

/** The "stops working" note beside a legacy key's type: a caption, so settings search never offers it as a row. */
export function keyRetiringNote(cutoff: number) {
  return i18n('BlahKeyRetiring', [cutoffDate(cutoff)]);
}

/**
 * The text for an identity error, or undefined when it is not one. `cutoff` is the runtime's `legacyCutoff`
 * (an `IdentityView`'s `cutoff`, else the runtime loaded in this realm); a dated text without it is undefined.
 */
export function identityErrorText(cause: unknown, cutoff = loadedLegacyCutoff()): string | undefined {
  const key = identityErrorKey(cause);
  if(!key) return;
  if(!dated.has(key)) return I18n.format(key, true);
  return cutoff ? I18n.format(key, true, [cutoffDate(cutoff)]) : undefined;
}
