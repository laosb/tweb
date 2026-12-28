// NOTICE: This is auto-generated code by BridgeJS from JavaScriptKit,
// DO NOT EDIT.
//
// To update this file, just rebuild your project or run
// `swift package bridge-js`.

/**
 * All identifiers and timestamps are decimal strings; absent fields are nil.
 */
export interface ChallengeInfo {
    kind: string;
    dc: number[];
    dcDomain: string | null;
    domain: string | null;
    nonce: number[];
    expiresAt: string;
    operation: string | null;
    keyID: string | null;
    sessionID: string | null;
    identityID: number[] | null;
    deviceID: number[] | null;
    profileDigest: number[] | null;
    appID: string | null;
    appName: string | null;
    appVersion: string | null;
    appIdentityID: number[] | null;
    appDomain: string | null;
    redirectURI: string | null;
    scopes: string[] | null;
    codeChallenge: string | null;
    state: string | null;
    oidcNonce: string | null;
    revision: string | null;
    document: number[] | null;
    requestID: number[] | null;
    externalID: string | null;
    previousExternalID: string | null;
    label: string | null;
}
export interface DCEndpointInfo {
    host: string;
    port: number;
    tls: boolean;
    transport: string;
    path: string | null;
}
export interface DCDiscoveryResult {
    id: string;
    generation: string;
    revision: string;
    digest: string;
    namespaceGeneration: string;
    expiresAt: string;
    endpoints: DCEndpointInfo[];
    transportPublicKey: string;
    /**
     * The DC identity ID to pin from now on: the pinned ID, or this profile's after a
     * followed succession, or this profile's on first discovery.
     */
    pin: string;
    /**
     * The identity this DC succeeded (its verified key 6), or nil.
     */
    predecessor: string | null;
    /**
     * Extra endpoints for file traffic only (key 7); empty when the DC lists none.
     */
    mediaEndpoints: DCEndpointInfo[];
}
export interface DCSetupRequest {
    data: number[];
    profile: number[] | null;
    now: number;
    profileLifetime: number;
    deviceLifetime: number;
    removeDevices: number[][];
    /**
     * The encoded identity succession from `profile`'s identity to the crypto object's: the
     * result is the successor DC's first profile, carrying the record at key 6.
     */
    succession: number[] | null;
    /**
     * Extra endpoints for file traffic only (key 7), replacing any in `data`; empty removes
     * them. When nil, the result lists `data`'s, or else those `profile` already lists.
     */
    mediaEndpoints: DCEndpointInfo[] | null;
}
export interface DCSetupResult {
    id: string;
    profile: number[];
    expiresAt: number;
    devices: DeviceInfo[];
}
export interface DeviceLinkOpening {
    profile: number[];
    domain: string;
    seed: number[] | null;
    metadata: number[] | null;
}
export interface DeviceLinkApproval {
    code: string;
    request: number[];
    profile: number[];
    domain: string;
    seed: number[] | null;
    metadata: number[] | null;
    now: number;
}
/**
 * Public profile facts. Decimal strings preserve all wire integers exactly.
 */
export interface ProfileInfo {
    id: string;
    kind: string;
    generation: string;
    revision: string;
    notBefore: string;
    expiresAt: string;
    lapsed: boolean;
    domains: string[];
    home: ProfileHomeInfo | null;
    /**
     * Decoded content, present only for `application` profiles.
     */
    application: ApplicationInfo | null;
    /**
     * Recommended bot trait slugs, present only for `bot` profiles.
     */
    recommendedTraits: string[] | null;
    /**
     * The identity key's Diem encoding, as `seeds.identity` and `seeds.succession` expect it.
     */
    identityKey: number[];
}
export interface ProfileHomeInfo {
    dc: string;
    account: string | null;
    epoch: string;
}
export interface ApplicationBotInfo {
    id: string;
    dc: string;
}
export interface ApplicationClientKeyInfo {
    keyID: string;
    /**
     * JWS algorithm: `ES384`, or `EdDSA` or `ES256` in profiles published before them.
     */
    algorithm: string;
    publicKey: number[];
}
export interface ApplicationOAuthInfo {
    publicClient: boolean;
    redirectURIs: string[];
    clientKeys: ApplicationClientKeyInfo[];
}
export interface ApplicationAPNSInfo {
    topic: string;
    productionURL: string;
    sandboxURL: string;
}
export interface ApplicationWebPushInfo {
    proxyURL: string;
    vapidPublicKey: number[];
}
export interface ApplicationPushInfo {
    credentialsURL: string;
    apns: ApplicationAPNSInfo | null;
    webPush: ApplicationWebPushInfo | null;
}
/**
 * An application profile's decoded content. Version boundaries are decimal strings.
 */
export interface ApplicationInfo {
    name: string;
    downloadURL: string | null;
    bot: ApplicationBotInfo | null;
    oauth: ApplicationOAuthInfo | null;
    push: ApplicationPushInfo | null;
    versions: string[] | null;
}
/**
 * The MTProto `api_id` and `api_hash` derived from an application identity.
 */
export interface ApplicationWirePairInfo {
    apiID: number;
    apiHash: string;
}
/**
 * Decimal strings preserve 64-bit identifiers across the JavaScript boundary.
 */
export interface IdentityRequest {
    operation: string;
    domain: string;
    profile: number[];
    now: number;
    dc: number[] | null;
    dcDomain: string | null;
    generation: string | null;
    profileLifetime: number;
    deviceLifetime: number;
    account: string | null;
    device: number[] | null;
    challenge: number[] | null;
    query: number[] | null;
    keyID: string | null;
    sessionID: string | null;
    expiresAt: number | null;
    kind: string;
    challengeKind: string | null;
    approvedChallenge: number[] | null;
    domains: string[] | null;
    fields: number[] | null;
    /**
     * The caller's own user profile, for a relayed invocation proof: its identity and home
     * epoch are signed as the acting user (statement version 2).
     */
    actorProfile: number[] | null;
    /**
     * For `prove`: the connected DC's current profile. When it carries the DC's succession
     * (key 6), a home naming the DC's predecessor proves for it until the legacy cutoff.
     * For `repoint`: the successor DC's profile, fetched from `dcDomain`, which the home's DC
     * ID must follow to `dc` (`DCProfile.following`).
     */
    dcProfile: number[] | null;
    /**
     * Application profile content, for `kind: "application"` on `create` and `update`.
     */
    application: ApplicationInfo | null;
    /**
     * Recommended bot trait slugs, for `kind: "bot"` on `create` and `update`.
     */
    recommendedTraits: string[] | null;
}
export interface DeviceInfo {
    id: string;
    key: number[];
    current: boolean;
    notBefore: number;
    expiresAt: number;
}
export interface IdentityResult {
    id: string;
    namespace: string;
    domains: string[];
    profile: number[];
    proof: number[];
    account: string;
    notBefore: number;
    expiresAt: number;
    devices: DeviceInfo[];
    /**
     * Decoded content, present only for `application` profiles.
     */
    application: ApplicationInfo | null;
    /**
     * Recommended bot trait slugs, present only for `bot` profiles.
     */
    recommendedTraits: string[] | null;
}
export interface DeviceLinkInspection {
    device: number[];
    label: string;
    verifies: number[];
}
export interface DeviceLinkBeginning {
    request: number[];
    parameter: string;
    session: string;
}
export interface HostingWorkInfo {
    algorithm: string;
    baseBits: number;
    bitsPerShorterCharacter: number;
    referenceLength: number;
}
export interface HostingNamesInfo {
    labelPattern: string;
    maxClaimsPerIdentity: number;
    maxUpdatesPerIdentityPerHour: number;
    claimGraceAfterExpiry: number;
    proofOfWork: HostingWorkInfo;
}
export interface HostingPolicyInfo {
    domain: string;
    apex: boolean;
    succession: boolean;
    names: HostingNamesInfo | null;
}
export interface HostingPuzzleInfo {
    label: string;
    input: number[];
    requiredBits: number;
}
export interface HostingNameInfo {
    label: string;
    status: string;
    requiredBits: number | null;
    puzzle: HostingPuzzleInfo | null;
}
export interface HostingProofInfo {
    label: string;
    nonce: number[];
}
export interface HostingPublishedInfo {
    identity: string;
    revision: string;
    domains: string[];
}
/**
 * A verified ``IdentitySuccession``: both identity IDs (lowercase hex) and Diem encodings.
 */
export interface IdentitySuccessionInfo {
    predecessor: string;
    successor: string;
    predecessorKey: number[];
    successorKey: number[];
}
export type Exports = {
    /**
     * Decodes a DC challenge for the caller to compare with its session or display for consent.
     */
    inspectChallenge(kind: string, encoding: number[]): ChallengeInfo;
    /**
     * Verifies public discovery bytes without requesting any private key material, and
     * adopts the DC as an authority: from the legacy cutoff a legacy identity or content
     * signer is refused. With `pinned`, the profile must be that identity or its successor.
     */
    verifyDCProfile(domain: string, encoding: number[], now: number, crypto: any, pinned: number[] | null): Promise<DCDiscoveryResult>;
    /**
     * Creates or renews a DC profile entirely in the operator's browser.
     */
    dcSetup(input: DCSetupRequest, crypto: any): Promise<DCSetupResult>;
    /**
     * Ends `session` and opens its response as a Blah user homed at `expectedDC`. Blah's
     * checks run before a transferred seed is opened.
     */
    openDeviceLink(session: string, response: number[], expectedDC: number[], now: number): Promise<DeviceLinkOpening>;
    /**
     * Seals a grant of a Blah user profile, with `metadata` only alongside a seed.
     */
    respondToDeviceLink(input: DeviceLinkApproval, crypto: any): Promise<number[]>;
    /**
     * Derives an application's wire pair from its 32-byte identity ID. The caller decides
     * whether that identity is a verified application; see `verifyProfile`.
     */
    applicationWirePair(id: number[]): ApplicationWirePairInfo;
    /**
     * Verifies public profiles without a discovery domain or any private keys.
     */
    verifyProfile(encoding: number[], now: number, crypto: any): Promise<ProfileInfo>;
    identityOperation(input: IdentityRequest, crypto: any): Promise<IdentityResult>;
    /**
     * Checks the QR digest before decoding the public request.
     */
    inspectDeviceLink(parameter: string, request: number[]): DeviceLinkInspection;
    destroyDeviceLink(session: string): void;
    beginDeviceLink(label: string, crypto: any): Promise<DeviceLinkBeginning>;
    hostingPolicy(domain: string, callbacks: any): Promise<HostingPolicyInfo>;
    hostingPlan(domain: string, labels: string[], identity: number[], callbacks: any): Promise<HostingNameInfo[]>;
    hostingPublish(domain: string, encoding: number[], via: string | null, apex: boolean, proofs: HostingProofInfo[], solve: boolean, callbacks: any): Promise<HostingPublishedInfo>;
    hostingProfile(domain: string, label: string | null, apex: boolean, callbacks: any): Promise<number[] | null>;
    /**
     * Moves the predecessor's names to the profile's identity in one request
     * (`ProfileHostingClient.transfer`). `succession` is the encoded identity succession, which
     * the host verifies. Resolves like a publication.
     */
    hostingTransfer(domain: string, encoding: number[], succession: number[], via: string | null, apex: boolean, proofs: HostingProofInfo[], solve: boolean, callbacks: any): Promise<HostingPublishedInfo>;
    /**
     * Decodes and verifies an identity succession with `crypto.verify` (both signatures, the
     * fresh policy). The record carries no authority: the application decides whether it
     * accepts the successor, and whether it refuses legacy predecessors from the legacy cutoff.
     */
    verifyIdentitySuccession(encoding: number[], crypto: any): Promise<IdentitySuccessionInfo>;
}
export type Imports = {
}
export function createInstantiator(options: {
    imports: Imports;
}, swift: any): Promise<{
    addImports: (importObject: WebAssembly.Imports) => void;
    setInstance: (instance: WebAssembly.Instance) => void;
    createExports: (instance: WebAssembly.Instance) => Exports;
}>;