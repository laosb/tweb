import type {BlahConfig} from '@config/blah';

// Replaced at build time, as in @config/blah: read here directly so the account constants stay free of its imports.
declare const __BLAH_CONFIG__: BlahConfig | undefined;

// Keep the range in one place for URL validation, auth-key migration and cleanup.
// * `typeof`: the boot snapshot's reader is an inline script bundled without the build's defines
export const MAX_DC_ID = typeof __BLAH_CONFIG__ !== 'undefined' && __BLAH_CONFIG__ ? 255 : 5;
export const DC_IDS = Array.from({length: MAX_DC_ID}, (_, i) => i + 1);
