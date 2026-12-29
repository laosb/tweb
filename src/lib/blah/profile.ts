/** Diem's `CBOR.maximumBytes`: the largest profile it decodes (about 38 ML-DSA-65 devices on an ML-DSA-87 identity). */
export const maximumProfileBytes = 262_144;
/** The same cap on a profile saved as base64 (custody's `profile`). */
export const maximumEncodedProfileLength = Math.ceil(maximumProfileBytes / 3) * 4;

/** GETs public CBOR without credentials, redirects or caching; undefined on 404. */
async function fetchCBOR(url: string): Promise<Uint8Array | undefined> {
  const response = await fetch(url, {
    credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
    headers: {Accept: 'application/cbor'}, signal: AbortSignal.timeout(15_000)
  });
  if(response.status === 404) { await response.body?.cancel(); return undefined; }
  if(!response.ok) throw new Error('Profile request failed: HTTP ' + response.status);
  if(response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/cbor') {
    await response.body?.cancel();
    throw new Error('The domain must serve its profile as application/cbor.');
  }
  if(Number(response.headers.get('content-length')) > maximumProfileBytes) {
    await response.body?.cancel();
    throw new Error('Profile is too large.');
  }
  const reader = response.body?.getReader();
  if(!reader) throw new Error('The domain returned an empty profile.');
  const bytes = new Uint8Array(maximumProfileBytes);
  let size = 0;
  try {
    while(true) {
      const {done, value} = await reader.read();
      if(done) return bytes.slice(0, size);
      if(size + value.length > maximumProfileBytes) throw new Error('Profile is too large.');
      bytes.set(value, size);
      size += value.length;
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

export function fetchProfile(domain: string): Promise<Uint8Array | undefined> {
  return fetchCBOR(`https://${domain}/.well-known/blah/profile.cbor`);
}

/** The runtime cannot decode the bytes: a profile signed before Diem v5, which it no longer reads. */
export function unreadableProfile(error: unknown) {
  return (error as Error)?.message === 'invalidEncoding';
}

export function profileDomain(value?: string) {
  const domain = value?.trim().toLowerCase();
  if(!domain || domain.length > 253 || !domain.includes('.') || !/^[a-z0-9.-]+$/.test(domain)) {
    throw new Error('Enter the domain that will serve your public profile.');
  }
  return domain;
}
