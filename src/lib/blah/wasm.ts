import {getBlahConfig} from '@config/blah';
import type {SavedDC} from '@lib/blah/discovery';
import {DAY, renewalPolicy} from '@lib/blah/renewal';
import {decode, stored} from '@lib/blah/vault';
import type {CryptoBackend, IdentityResult, SoftwareSigner} from '@blahdiem/diem';
import {deriveIdentity, rawIdentityKey, signWith} from '@lib/blah/signing';
import {maximumEncodedProfileLength} from '@lib/blah/profile';

export type DeviceKey = {privateKey: CryptoKey, publicKey: Uint8Array};
export type IdentitySecret = {
  /** The identity ID sealed with saved custody. */
  id?: string,
  domain: string,
  profile: string,
  seed?: Uint8Array,
  identity?: {publicKey: Uint8Array, id: string, signer: CryptoKey | SoftwareSigner},
  device: DeviceKey,
  renewal?: import('@lib/blah/renewal').RenewalPolicy,
  publicationPending?: boolean,
  hosting?: import('@lib/blah/hosting').PortableHosting
};
export type IdentityInfo = IdentityResult;
/** The runtime's hosted profile kind: an account's `user`, or a chat's `channel`/`community`. */
export type DiemKind = 'user' | import('@lib/blah/chatProfileKind').ChatProfileKind;

let queue: Promise<unknown> = Promise.resolve();

/** Serialize use of the Swift bridge; never let one account borrow another's signer. */
export function diem(operation: string, secret: IdentitySecret, extra: Record<string, unknown> = {}, slot = 1, kind: DiemKind = 'user'): Promise<IdentityInfo> {
  const run = queue.then(async() => {
    const blah = getBlahConfig(slot);
    if(!blah?.home) throw new Error('A decentralized Blah home bootstrap is required.');
    if(!secret.device || typeof secret.domain !== 'string' || secret.domain.length > 253 ||
      !/^[a-z0-9.-]+$/.test(secret.domain) || typeof secret.profile !== 'string' || secret.profile.length > maximumEncodedProfileLength) {
      throw new Error('Invalid identity custody.');
    }
    const {diemClient, verifySignature} = await import('@lib/blah/runtime');
    const client = await diemClient();
    secret.identity ||= secret.seed && await deriveIdentity(client, secret.seed, decode(secret.profile));
    const backend: CryptoBackend = {
      random: (length) => crypto.getRandomValues(new Uint8Array(length)),
      publicKey: (role) => role === 'identity' ? (secret.identity ? rawIdentityKey(secret.identity.publicKey) : new Uint8Array()) : secret.device.publicKey,
      sign: (role, data) => signWith(role === 'identity' ? secret.identity!.signer : secret.device.privateKey, new Uint8Array(data)),
      verify: verifySignature
    };
    const policy = renewalPolicy(secret.renewal);
    // A re-keyed DC: a home still naming its predecessor proves through the saved successor profile.
    const saved = operation === 'prove' && blah.home.predecessor ? await stored<SavedDC>('dc-profile:' + slot) : undefined;
    const dcProfile = saved ? Array.from(decode(saved.profile)) : null;
    return client.identityOperation({profileLifetime: policy.profileDays * DAY, deviceLifetime: policy.deviceDays * DAY, operation, kind, domain: secret.domain, profile: Array.from(decode(secret.profile)),
      now: Math.floor(Date.now() / 1000),
      dc: Array.from(Uint8Array.from(blah.home.identity.match(/../g)!, (hex) => parseInt(hex, 16))),
      dcDomain: blah.home.domain, generation: blah.home.generation,
      account: null, device: null, challenge: null, query: null, keyID: null, sessionID: null, expiresAt: null,
      challengeKind: null, approvedChallenge: null, domains: null, fields: null, actorProfile: null, dcProfile,
      ...extra}, backend);
  });
  queue = run.catch(() => {});
  return run;
}
