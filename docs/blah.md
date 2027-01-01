# Blah browser identities

The Blah build uses Web K's MTProto transport with seed-derived identities of the runtime's
default algorithm (ML-DSA-87),
while an identity made before it stays Ed25519 (its published identity key says which one
the seed derives). Ed25519 identities and P-256 devices are legacy: from the runtime's
`legacyCutoff` they no longer sign. `src/lib/blah/signing.ts` holds the one table of
identity algorithms; Blah Identity shows the identity and device key types. An identity has 24 BIP 39 English **recovery words**, its only
backup. Each sign-in generates a fresh, non-extractable device key: ML-DSA-65 where the
browser's WebCrypto has it, else ECDSA P-384 (a stored P-256 key still signs, its ECDSA
signatures with a low S as Blah requires). The browser stores the
CryptoKey object in IndexedDB and keeps the seed encrypted with AES-GCM under a
separate non-extractable CryptoKey. No device private key is serialized or exported.
The existing app passcode remains an optional additional lock. Telegram builds keep
the upstream auth flow.

Safari uses dedicated workers and single-tab mode because its SharedWorkers cannot structured-clone the CryptoKeys used for identity custody.

## Configure a home and build

Enter your home DC's domain on **Connect to Blah**. The browser fetches
`https://<dc>/.well-known/blah/profile.cbor` without credentials or redirects and
verifies its signature, validity, domain, endpoints, RSA key and database generation.
The endpoint must allow cross-origin reads and return `application/cbor`.
Each account slot pins an independent home. **Add Account** can connect another
slot to another home, including one that allocates the same numeric user ID.
Changed identities or database generations reset incompatible sessions before
loading caches, after app-passcode unlock when needed. Temporary discovery failures
retain the verified pin and do not erase a compatible session.

A DC that re-keys publishes its successor profile with the signed succession record.
Each slot keeps two IDs: the pin (the DC's current ID, which every proof and QR link
names) and the authority (the DC's first ID, which the slot's storage binding and
numeric IDs belong to). Every fetch verifies the profile against the saved pin; a
verified successor re-pins the slot in place, keeps its authority and restarts the
profile version floor, so nothing is reset and nobody is signed out. A slot connected
after the re-key binds the same authority. Identity homes then re-point to the new ID
the first time each identity is used, on seed holders and seedless devices alike (a
re-pointed revision another device already published is adopted); until then proofs
carry the saved DC profile, which the runtime accepts until the legacy cutoff. An open
tab follows a re-key when a proof fails on the DC's ID: it refetches the profile once
and retries once. A DC still signing with a legacy key after the cutoff shows "This DC
still uses keys that stopped working…" on **Connect to Blah**.

Set `BLAH_APP` to the domain of the application's Diem profile. Every worker fetches and
verifies that profile once before its first connection and derives the application's
`api_id`/`api_hash` from its identity, so one build works on every DC. Set `BLAH_API_ID`
and `BLAH_API_HASH` too: they are used without `BLAH_APP` and whenever the profile cannot
be fetched or verified (including a runtime release that predates application profiles),
so set them to the derived pair, or a migrated application's old pair. initConnection
params carry `blah_app` and `blah_app_version`, an int64 from `BLAH_APP_VERSION` that
defaults to `VITE_BUILD`. A DC that disabled the version answers `UPDATE_APP_TO_LOGIN`,
which the sign-in cards show as an update prompt.

An application served on its own domain keeps its profile in `public/.well-known/blah/profile.cbor`.
Teleblah's `pnpm app-profile` (`tools/push-proxy-worker`) creates and renews it from the
application's recovery words, and prints the values for `BLAH_API_ID`, `BLAH_API_HASH` and
`BLAH_VAPID_PUBLIC_KEY`. It is valid for a year. Set `BLAH_APP` only in a build that serves the
profile or after it is online.

```sh
pnpm install --frozen-lockfile
pnpm exec vite build --mode blah
node scripts/prepare-cloudflare-assets.mjs
```

Deploy `.cloudflare/assets/` as described in [deployment](cloudflare.md).
`BLAH_VAPID_PUBLIC_KEY` optionally enables push. `BLAH_PROFILE_HOSTING_DOMAIN`
prefills the independent hosted-name chooser. `BLAH_BOOTSTRAP_FILE` and
`BLAH_SERVER_CONFIG_URL` retain operator bootstrap support.
`?http=1` maps the signed WebSocket host to HTTPS `/apiw1`; forward `POST /api…`
through the TLS proxy with the DC's real-IP header. Transport never falls back
to Telegram endpoints, and `VITE_MTPROTO_ORIGIN` (a relay of Telegram's servers) has no effect.

Upstream's passcode lock keeps the page and starts another worker behind the lock screen, so
nothing refreshes the DC profiles then. A tab whose profiles are not the saved ones, or expire
within a day, reloads instead (`holdsSavedDCs`): tabs with different profiles would start
workers of their own.

### Media address

A DC may list extra endpoints for file traffic in its signed profile. The first TLS WebSocket
one, under the same checks as the main endpoint, becomes the slot's media address
(`src/lib/blah/mediaEndpoint.ts`); with none, or one the browser cannot dial, files use the main
address. Download and upload connections go there, over WebSocket or `/apiw1` alike, with the
handshake and binding of their temporary key. Client connections never do.

- **Fallback.** When a file connection at the media address has requests waiting and none is
  answered for 30 seconds (an error is an answer; nothing counts while the browser is offline),
  all of the account's file connections move to the main address, over a new temporary key. For 10 minutes
  new ones go there too; after that they try the media address again. The state is per account
  and worker, and is not saved.
- **Lost uploads.** The parts of an upload are gone when the server at the media address dies,
  and what was to send the file is refused (`FILE_PART_X_MISSING`, `FILE_PART_LENGTH_INVALID`).
  The worker then uploads the file again and sends the request once more. An upload made in the page's name and handed back through it (an
  avatar) is not covered: its request fails as any other.
- **Keys.** The media address answers for them as the main one does. A forgotten temporary key (-404)
  is made again, and a refused binding has the permanent key checked over the main address.

## Create an account

After home selection, the entry offers **Create Account**, **Sign In with Recovery
Words**, and **Sign In with QR Code**, plus the managed-account token link.

1. Choose a hosted name or a domain you control.
2. Write down all 24 numbered recovery words. Done becomes available after a short delay.
3. Enter three randomly selected words to verify the backup.
4. The browser creates the device, signs a profile and saves encrypted custody.
5. Publish the public profile, then continue through the existing signup name form.
   Admission email and Telegram two-step verification still use the stock cards.

For an own domain, export **public** `profile.cbor` and serve it at
`https://<domain>/.well-known/blah/profile.cbor`, with `application/cbor`, CORS and
no redirects. Publish each updated revision, including the numbered profile after
signup. Failed publication leaves the signed bytes available for export and retry.
The sign-in card resumes unfinished custody immediately after a publication failure or reload. A confirmed **Discard unfinished sign-in** removes only that pending slot's custody.

Hosted names use the runtime's policy, availability and identity-bound proof of work.
Availability is not a reservation. The public proof solver runs in dedicated workers;
no signing keys enter those workers. Cancellation or a failed PUT keeps the identity
and pending signed revision. Retry from **Blah Identity**. An unanswered PUT is
replayed with the same bytes before another revision is signed.

## Recover or link a device

**Sign In with Recovery Words** asks for the profile domain and 24 individual words.
Each field has BIP 39 autocomplete; pasting a whole phrase fills all fields. The runtime
checks the word count and checksum. The browser fetches and verifies the domain's
profile, derives the identity and rejects mismatched words before saving anything.
It enrolls a fresh device, publishes the revision and signs in. Recovery never reuses
another session's device. Publication routing is rediscovered from the first profile domain's hosting
policy: `apex: true` selects publication at the domain itself; otherwise a parent policy
with `names` selects child-name hosting. Unavailable or invalid policies fall through
to the next choice, then manual public-profile export. The apex is an ordinary hosted name,
keyed `@` in held labels, plans and proofs. It PUTs the signed CBOR to
`https://<domain>/.well-known/diem/profile.cbor`; the host decides whether a proof is required.

For QR sign-in, open the ordinary QR card after selecting the home. On a seed-holding
device, open **Settings → Devices → Link device by QR code** and scan or paste the link.
Confirm the requesting label. **Allow this device to approve sign-ins** defaults off;
enabling it transfers the seed inside the sealed grant. The approver certifies and
publishes the device before accepting the token. The joining browser stores its
non-extractable device and optional encrypted seed before completing proof login.
There is no local custody-password screen. Telegram two-step verification still applies.
After installation, a failed or reloaded QR sign-in continues with the saved device. QR login cannot create a new account.
The approver refuses a joining device that cannot verify every algorithm the identity uses:
its identity key's and each unexpired certified device's (`keyCodes`).

A device without the seed can use its existing session and log itself out. It cannot
approve sign-ins, renew, or terminate other sessions. **Enter Recovery Words** checks
the seed against the current identity and stores it without changing the device key.

Managed accounts use **Sign in with a managed account token**. The token is not stored;
bot tokens are refused. Their slots have no account identity or recovery words.

## Profiles signed before Diem v5

The runtime reads only Diem v5 profiles; it rejects older bytes as `invalidEncoding`, and
the browser no longer converts them (the DCs' upgrade endpoint was removed). Such saved
custody or a domain still serving an older profile fails with that error. A published older
profile never counts as newer than custody's own.

A DC whose own profile is still older cannot be connected until its operator signs it again.
A saved DC profile that is older does not hold back the DC's re-signed one: its version
floor restarts once, while its identity and database generation stay pinned.

## Blah Identity and sessions

**Settings → Blah Identity**, also available from the account menu, shows the current
slot's identity directly. It contains domains, home DC, publication status, public
profile export, recovery words and renewal settings. There is no saved-user-identity list.

**Recovery Words** opens only after explicit confirmation. **Remove Recovery Words
from This Device** drops only the encrypted seed and wrapping key; the device stays
signed in. It can become a holder again by entering matching words.

Profiles and all listed device certificates default to 180 days. Holders renew after
80% of either validity interval while the app is running, with no unlock step. Whole-day
validity settings and the automatic-renewal toggle save automatically. Failed automatic
publication is retried; own-domain profiles still need manual export and publication.
Non-holders never renew.

The stock Devices screen shows ordinary authorizations. Holders can terminate one or
all other sessions. The client maps authorization hashes through `blah.getSessionDevices`,
publishes a profile without the victim devices, then sends the normal reset RPC. It
retries `DEVICE_STILL_LISTED` once after a short delay. Non-holders see a recovery-word
explanation and entry action instead of termination controls. After login, holders
prune exactly the listed devices the server reports as retired. Devices still completing sign-in remain listed.

Ordinary logout retires the device on the server and deletes that slot's local device
and seed. Forgot-passcode logout clears every account slot's custody. The next holder prune removes its certificate from the profile. Custody
moves with remaining account slots through a durable relocation journal; interrupted moves resume before any account loads.
Relocation, logout and legacy discard share a lifecycle lock; ordinary account writes in other tabs
can still race a logout shift, as in upstream. Chat custody
is independent of account logout and remains encrypted in this browser.

A home move signs a newer home epoch and clears the account number. Publish it before
signing in at the destination. The old account is removed; chats, contacts and settings
do not move. DC operator sign-in uses the DC domain and its recovery words; its profile
revisions use the same apex hosting discovery and publication as any other identity.

## Chat identities

Cross-server channel, group and community creation displays and verifies the chat's own
recovery words before creating custody. Publish its initial profile, bind/create through
the existing chat managers, then publish the numbered profile. The **Cross-server** row
appears in the new channel, new group and create-community forms, and for a creator in
Edit Channel/Group and Edit Community.

A chat identity signs the kind its chat id calls for (`src/lib/blah/chatProfileKind.ts`):
ids in Telegram's regular channel band sign `channel`; ids from 1002147483649 up to
3000000000000, the band communities are numbered in, sign `community`. Every new community
proposes `community`, and channels, groups and communities numbered before that move keep
`channel`. Custody records the kind it was created or restored with; custody saved before
communities had one is `channel`. Verification accepts either kind for a chat. A committed chat RPC is recorded before
numbering so retrying cannot create a duplicate. Cancellation preserves already-created
custody for the form's retry and for **Blah Identity → Chat identities**.

Chat custody has a separate device CryptoKey and encrypted seed per identity. It never
replaces the account slot's signer. Restore using the chat domain and recovery words;
show its words again after confirmation. Public domain and attachment metadata remain
separate from encrypted custody.

Protected deletion and **Claim ownership** use the held chat device automatically.
If custody is elsewhere, restore it first. Claim requires membership and transfers
ownership to the current account through the existing identity-proven manager path.
Every chat-identity proof also passes the account slot's own user profile as
`actorProfile`: for a chat homed on another DC, whose call is relayed there, the runtime
signs that user as the acting user (invocation statement v2); at the chat's home it is ignored.
The saved chat number is the one the chat's home allocated. Another DC numbers the chat with
its own alias, so for a chat homed elsewhere the ownership row, the claim and protected
deletion resolve the chat's domain on the connected DC (once per session) instead.
Handover means giving the recipient the chat's domain and recovery words. They restore,
join, and claim ownership. Sharing words does not revoke the sender's custody.

Profile domains are username candidates. Publish domain changes, then send
`/check_profile` to the DC service account. Edit Profile uses the existing verified-domain
activation and ordering controls. Resource-profile checks remain cached and never add
a blocking request to chat opening.

Upstream's **Transfer Ownership** works for a chat without an identity, as on Telegram: the DC
must refuse the request without a password that the client sends before asking for confirmation,
for device-bound sessions too. For a chat with an identity it only explains the handover above.

## Links

A Blah build opens links on `t.me` and `telegram.me` as upstream does, and also on
`blah.ing` (older messages and invites carry it) and on the DC's own web origin, which
`help.getConfig` names in `me_url_prefix`. The two Blah hosts match exactly, https only:
a name below a DC's domain is a profile domain, never a username. Links the client writes
itself (profile and topic links, the public-link field, shared invites, business-chat links,
mentions) use the DC's origin instead of `t.me`. The prefix is remembered per DC domain in
the vault, so links parse before the first `help.getConfig` of a load; until a DC has
answered once its home domain stands in. `src/lib/blah/links.ts` owns this.

## Replacing a legacy identity

Before the runtime's `legacyCutoff`, a device holding the recovery words replaces a legacy
identity with the seed's current one (identity succession, `src/lib/blah/succession.ts`):
the same words, account, chats and names. It is always started by the user: the chat-list
banner or **Blah Identity → Update identity keys**. A device without the words is asked
for them. Every other device of the account is signed out by the DC and links again;
there is no extra recovery-word step.

1. The worker signs the succession record and the successor's first profile with a new
   device, and journals them (`succession:<predecessor ID>`). Custody is untouched.
2. Hosted names move in one request at a host whose policy says `"succession": true`; any
   other host is refused (`BlahSuccessionHostUnsupported`). An own domain must serve the
   exported successor profile before the flow continues.
3. The successor's device proves `blah.succeedIdentity` on the account's session, with the
   cloud password when one is set. Then custody, slot binding, metadata and names move in
   one write and every tab reloads. A lost answer is resolved with
   `blah.getIdentitySuccession`. A refusal on the DC's ID follows the DC once and retries,
   as any proven call does; the successor then re-points like any other identity.

Each step resumes from the journal with the same bytes; it can be discarded only before a
name moved. Held chat identities homed at the slot's DC succeed one by one from their row
in **Blah Identity → Chat identities**, without a reload. After the cutoff a legacy slot
is signed out by the DC; the sign-in card then says why.

Cached peers and sticker sets carry access hashes of the former identity. Each signed-in
slot drops them once on the first load of this release (`refetch-done:<n>`), and again
after its succession (`refetch-slot:<n>`), through the state reset a changed
authorization uses (`src/lib/blah/refetch.ts`); downloaded files stay.

## Runtime and validation

BlahDiem owns the cryptographic rules and the JavaScript/WASM implementation. Only matching
type declarations live in `src/vendor/blahdiem/` (`diem.d.ts`, Diem's generic `diem-web.d.ts`
and `bridge-js.d.ts`). The runtime loads lazily from the pinned CDN URL in
`scripts/blah-config.mjs` (release `20261228-49c4`, Diem v5 profiles only); set
`BLAH_DIEM_CDN_HOST` to override its DNS host.
Keep production pins unchanged until the new runtime release is published. Local integration
fixtures accept `BLAH_DIEM_LOCAL_DIST=/path/to/BlahDiem/Web/dist` for unpublished assets, and
`BLAH_DIEM_LEGACY_DIST` for an older build that makes the succession check's legacy identities.
The runtime must expose `seeds`, `deviceKeys`, seed-aware device linking, `enroll`, `create`
with `fields` and `applicationWirePair`
(the application wire pair is BlahDiem's derivation, never a local one).

```sh
./node_modules/.bin/vitest run src/tests/blah
NODE_OPTIONS=--max-old-space-size=3072 ./node_modules/.bin/tsc --noEmit
node scripts/test-blah-browser.mjs
BLAH_SERVER_REPO=/path/to/Teleblah node scripts/test-blah-server.mjs
BLAH_SERVER_REPO=/path/to/Teleblah BLAH_SATELLITE_BIN=/path/to/blah-media-satellite BLAH_S3_…=… node scripts/test-blah-media.mjs
./node_modules/.bin/playwright test e2e/blahDomains.spec.ts e2e/blahHome.spec.ts e2e/blahHosting.spec.ts e2e/blahChatIdentity.spec.ts
```

Unit tests use runtime mocks and real WebCrypto custody checks. They live in `src/tests/blah/`, where every file
runs isolated: one that needs a DOM starts with `// @vitest-environment jsdom` (upstream's `domEnv.ts` is only
read at the top of `src/tests/`). Browser/server fixtures
exercise the unpublished runtime and disposable DCs; they are a separate integration
stage. The server fixture runs `<BLAH_SERVER_REPO>/.build/debug/BlahMTProtoServer` unless
`BLAH_SERVER_BIN` names another build; it also creates and binds community identities and
checks `messages.createChat`'s already-upgraded group. `test-blah-media.mjs` adds a media satellite and an
S3 bucket (`BLAH_S3_ENDPOINT`, `_REGION`, `_BUCKET`, `_ACCESS_KEY`, `_SECRET_KEY`), counts what passes
each address, and takes the satellite, its link and the media address away while files move;
`BLAH_TEST_SCENARIOS` picks among its scenarios by a pattern. Both go over WebSocket, or over HTTPS with
`BLAH_TEST_HTTP_ONLY=1`. Popup stories cover recovery words, restore, holder/non-holder settings, public
publication, hosted names and QR approval. The e2e specs include narrow layouts and RTL.
Screen-reader and touch-device checks remain manual.

The custody format is a clean break: startup discards `blah-browser-identities-v2` and
logs out identity-bound slots using it. No secret decoding or migration is attempted.
Managed sessions and public home pins are retained. telegram-tt remains on its old pin
and has not been migrated.

## Keeping upstream rebases small

`src/lib/blah/` owns custody, recovery-word UI, identity settings, publication and proof
adapters. Blah-only auth cards live in `src/pages/cards/`. Stock auth/signup/2FA, settings,
session rows, confirmations, inputs and chat managers remain the UI scaffolding. Upstream
files receive only the hooks to mount/gate this behavior. The Telegram schema is extended
in memory; generated upstream TL files stay unchanged. Do not duplicate Diem's CBOR,
certificate, derivation or proof implementation in TypeScript.
