import type {HostingPlanName, HostingPublished} from '@blahdiem/diem';
import {diemClient} from '@lib/blah/runtime';
import {profileDomain} from '@lib/blah/profile';
import {stored} from '@lib/blah/vault';

export type PortableHosting = {domain: string, held: string[], proofs: Record<string, number[]>};

/** Public claim state; the apex uses the reserved wire label '@', like any child label.
 * Only domain, held and proofs travel in sealed grants. */
export type HostedNames = {
  domain: string,
  held: string[],
  proofs: Record<string, number[]>,
  unclaimed?: string,
  // Written before PUT. An unanswered request must be replayed before a newer revision.
  pending?: {profile: number[], via: string, labels: string[]}
};

/** Preserve held routing first; obsolete released-name proofs need not grow metadata forever. */
export function portableHosting(state: HostedNames | undefined, domains: string[] = []): PortableHosting | undefined {
  if(!state) return;
  const labels = [...new Set([...state.held, ...hostedLabels(state.domain, domains), ...Object.keys(state.proofs)])].slice(0, 16);
  return {domain: state.domain, held: [...state.held],
    proofs: Object.fromEntries(Object.entries(state.proofs).filter(([label]) => labels.includes(label)))};
}

export function hostedLabels(domain: string, domains: string[]) {
  const suffix = '.' + domain;
  return domains.filter((name) => name === domain || name.endsWith(suffix) && !name.slice(0, -suffix.length).includes('.'))
    .map((name) => name === domain ? '@' : name.slice(0, -suffix.length));
}

export function hostedDomain(domain: string, label: string) {
  return label === '@' ? domain : label + '.' + domain;
}

export async function hostingAPI() {
  const api = (await diemClient()).hosting;
  if(!api) throw {type: 'BlahHostingUnavailable'};
  return api;
}

export async function hostingCall<T>(call: () => Promise<T>): Promise<T> {
  try { return await call(); } catch(error) {
    const {type, code, retryAfter} = error as {type?: string, code?: string, retryAfter?: number};
    if(type?.startsWith('Blah')) throw error;
    // Identity succession's refusals keep their own codes (identityError.ts): the host's problems and the runtime's checks.
    const problem = code || type || '';
    if(successionCodes.has(problem)) throw {type: problem, retryAfter: retryAfter ?? 0};
    const keys: Record<string, string> = {
      'name-taken': 'BlahHostingTaken', nameTaken: 'BlahHostingTaken',
      'rate-limited': 'BlahHostingRateLimited', 'too-many-claims': 'BlahHostingTooMany',
      'invalid-label': 'BlahHostingInvalid', invalidLabel: 'BlahHostingInvalid', invalidDomain: 'BlahHostingInvalid',
      noHostedName: 'BlahHostingInvalid', hostNotListed: 'BlahHostingInvalid',
      'host-not-listed': 'BlahHostingInvalid',
      invalidProof: 'BlahHostingProofFailed', 'proof-required': 'BlahHostingProofFailed',
      unsolvable: 'BlahHostingProofFailed', unsupportedAlgorithm: 'BlahHostingProofFailed',
      'stale-revision': 'BlahHostingStale', cancelled: 'BlahHostingCancelled',
      domainMismatch: 'BlahHostingDomainMismatch',
      publishedMismatch: 'BlahHostingRejected', invalidResponse: 'BlahHostingRejected',
      unexpectedStatus: 'BlahHostingRejected', tooLarge: 'BlahHostingRejected'
    };
    throw {type: keys[problem] || (type === 'hostingProblem' ? 'BlahHostingRejected' : 'BlahHostingUnreachable'), retryAfter: retryAfter ?? 0};
  }
}

const successionCodes = new Set(['invalid-succession', 'succession-closed', 'identity-succeeded', 'legacy-algorithm',
  'successionUnsupported', 'successionMismatch']);

/**
 * Moves the names `id` holds to its successor `successorId` in one request (Diem's name transfer), publishing the
 * successor's `profile` with the succession `record`, at a child name when one is held (a host answers transfers
 * there, not at its apex). Afterwards the successor holds them: its hosting state is saved, the predecessor's is
 * left for the caller to remove when the DC accepts the succession. A failure that says nothing moved (a refusal
 * by the host, or the runtime's before sending) carries `nothingMoved` (`transferOutcomeUnknown`).
 */
export async function transferHosted(id: string, successorId: string, profile: number[], record: number[]): Promise<HostedNames | undefined> {
  const state = await stored<HostedNames>('hosting:' + id);
  if(!state?.held.length) return;
  let unknown = false;
  try {
    return await hostingCall(async() => {
      const api = await hostingAPI();
      let result: HostingPublished;
      try {
        result = await api.transfer(state.domain, profile, record, {via: state.held.find((label) => label !== '@') ?? state.held[0]});
      } catch(error) {
        unknown = transferOutcomeUnknown(error);
        throw error;
      }
      const moved: HostedNames = {domain: state.domain, held: hostedLabels(state.domain, result.domains), proofs: {}};
      await stored('hosting:' + successorId, moved);
      return moved;
    });
  } catch(error) {
    throw unknown ? error : Object.assign(error as object, {nothingMoved: true});
  }
}

const clientErrors = new Set(['invalidLabel', 'nameTaken', 'unsolvable', 'invalidProof', 'noHostedName', 'hostNotListed',
  'domainMismatch', 'unexpectedStatus', 'tooLarge', 'cancelled', 'unsupportedAlgorithm', 'successionUnsupported', 'successionMismatch']);

/**
 * Whether a failed transfer may have moved the names, from the runtime's raw error: the request may have reached
 * the host (a transport failure or timeout, a server error), its answer could not be read (`invalidResponse`,
 * `publishedMismatch`), or the host says the identity already succeeded, which only the served profile settles.
 * Any other host refusal, and the runtime's own checks before sending, moved nothing.
 */
export function transferOutcomeUnknown(error: unknown) {
  const {type, code, status} = (error ?? {}) as {type?: string, code?: string, status?: number};
  if((status ?? 0) >= 500) return true;
  if(type === 'hostingProblem') return code === 'identity-succeeded';
  return !clientErrors.has(type!);
}

/**
 * The hosting record for names this browser never recorded (a restore, a linked device, a succession): the
 * profile's first domain is the apex of a host offering apex hosting, or a name at its parent's host. With `id`,
 * only when that host says the identity holds the name, so an own domain below a host is never mistaken for it.
 * Undefined for an own domain, or when no host answers.
 */
export async function probeHostedNames(domains: string[], id?: string): Promise<HostedNames | undefined> {
  const api = (await diemClient()).hosting;
  let domain: string;
  try { domain = profileDomain(domains[0]); } catch{ return; }
  if(!api) return;
  let found: HostedNames | undefined;
  try {
    const policy = await api.policy(domain);
    if(policy.domain === domain && policy.apex === true) found = {domain, held: ['@'], proofs: {}};
  } catch{ /* Try the parent when apex hosting is unavailable. */ }
  const parent = domain.split('.').slice(1).join('.');
  if(!found && parent.includes('.')) {
    try {
      const policy = await api.policy(parent);
      if(policy.domain === parent && policy.names) found = {domain: parent, held: [domain.split('.')[0]], proofs: {}};
    } catch{ /* Own-domain profiles use manual publication. */ }
  }
  if(!found || !id) return found;
  try {
    if((await api.plan(found.domain, found.held, id)).some((name) => name.status === 'held')) return found;
  } catch{ /* Unconfirmed: treated as an own domain. */ }
}

export async function planHostedName(domain: string, label: string, id: string): Promise<HostingPlanName> {
  try { domain = profileDomain(domain); } catch{ throw {type: 'BlahHostingInvalid'}; }
  return hostingCall(async() => {
    const api = await hostingAPI();
    const policy = await api.policy(domain);
    if(policy.domain !== domain || !(label === '@' ? policy.apex : policy.names)) throw {type: 'BlahHostingUnavailable'};
    return (await api.plan(domain, [label], id))[0];
  });
}

/** Caller serializes custody. Public metadata advances only after an acknowledged PUT. */
export async function publishHosted(id: string, profile: number[], domains: string[]): Promise<boolean> {
  const saved = await stored<HostedNames>('hosting:' + id);
  if(!saved) return false;
  let state = saved;
  const desired = hostedLabels(state.domain, domains);
  if(!desired.length && !state.held.length && !state.pending) return false;
  await hostingCall(async() => {
    const api = await hostingAPI();
    async function acknowledged(labels: string[]) {
      state = {...state, held: labels, unclaimed: undefined, pending: undefined};
      await stored('hosting:' + id, state);
    }
    async function send() {
      const pending = state.pending!;
      try {
        const proofs = Object.fromEntries(Object.entries(state.proofs).filter(([label]) => pending.labels.includes(label) && !state.held.includes(label)));
        const result = await api.publish(state.domain, pending.profile, {via: pending.via, proofs});
        await acknowledged(hostedLabels(state.domain, result.domains));
      } catch(error) {
        // A completed final release has no held route for its idempotent retry.
        // Reconcile all previously held names through the native planner first.
        const problem = error as {type?: string, code?: string, labels?: {label: string}[]};
        if(problem.type === 'hostingProblem' && problem.code === 'proof-required') {
          state = {...state, held: state.held.filter((label) => !problem.labels?.some((entry) => entry.label === label))};
        }
        if(problem.type === 'hostingProblem' && problem.code === 'host-not-listed' &&
          !pending.labels.length && state.held.length) {
          const names = await api.plan(state.domain, state.held, id);
          if(names.every((name) => name.status !== 'held')) { await acknowledged([]); return; }
        }
        // A definite refusal permits a corrected revision. Transport failures retain exact bytes.
        if(['hostingProblem', 'invalidProof', 'invalidLabel', 'noHostedName', 'hostNotListed', 'domainMismatch',
          'unsolvable', 'unsupportedAlgorithm'].includes((error as {type?: string}).type!)) {
          state = {...state, pending: undefined};
          await stored('hosting:' + id, state);
        }
        throw error;
      }
    }
    if(state.pending) {
      const previous = state.pending.profile;
      await send();
      if(previous.length === profile.length && previous.every((byte, index) => byte === profile[index])) return;
    }
    const via = desired.find((label) => state.held.includes(label)) || desired[0] || state.held[0];
    if(!via) return;
    state = {...state, pending: {profile, via, labels: desired}};
    await stored('hosting:' + id, state);
    await send();
  });
  return true;
}
