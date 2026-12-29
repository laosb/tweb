import type {ConnectionType} from '@lib/mtproto/dcConfigurator';
import type MTPNetworker from '@lib/mtproto/networker';
import Modes from '@config/modes';
import {getBlahConfig, getBlahDc} from '@config/blah';
import makeError from '@helpers/makeError';
import type {InputFile} from '@layer';

/** A file connection at the media address with requests waiting and none answered for this long leaves it. */
export const MEDIA_SILENCE = 30 * 1000;
/** How long the account's file connections then go to the DC's main address, which serves them as well. */
export const MEDIA_AWAY = 10 * 60 * 1000;

// By account slot, for this worker's life: until when its file connections stay off the media address.
const awayUntil = new Map<number, number>();
const waits = new WeakMap<MTPNetworker, {requests: number, timer?: ReturnType<typeof setTimeout>}>();

/** What the account's ApiManager lends: `askMain` asks its client connection something only a signed-in session gets. */
export type MediaHost = {
  askMain: () => Promise<unknown>,
  /** Starts every file connection `isAtMedia` names again, at the address chosen now and over a new temporary key. */
  reconnect: () => void
};

/** How to upload a file again, by what names its upload in a request. */
const uploads = new WeakMap<object, () => Promise<InputFile>>();

export function rememberUpload(input: InputFile, again: () => Promise<InputFile>) {
  uploads.set(input, again);
}

const mediaDc = (dcId: number, slot: number) => getBlahConfig(slot)?.dcs.find((dc) => dc.id === dcId && dc.mediaUrl);

/** The DC to dial, `url` being the address for this type of connection. The media address takes temporary keys only. */
export function getBlahDcFor(connectionType: ConnectionType, dcId: number, slot = 1) {
  const dc = getBlahDc(dcId, slot);
  const media = connectionType !== 'client' && dc?.mediaUrl && Modes.pfs && Date.now() >= (awayUntil.get(slot) ?? 0);
  return media ? {...dc, url: dc.mediaUrl} : dc;
}

/** By where its transport goes, not by what would be chosen now: one that left stays away until it is made again. */
export function isAtMedia(networker: MTPNetworker, slot: number) {
  const dc = mediaDc(networker.dcId, slot);
  const address = networker.transport?.url;
  if(!dc || !address || !networker.isFileNetworker) return false;
  if(address.startsWith('ws')) return address === dc.mediaUrl;
  // Over HTTP only the origin is the endpoint's.
  const {host} = new URL(address);
  return host === new URL(dc.mediaUrl!).host && host !== new URL(dc.url).host;
}

function leaveMedia(slot: number, host: MediaHost) {
  awayUntil.set(slot, Date.now() + MEDIA_AWAY);
  host.reconnect();
}

/** Any answer counts, an error too; what never comes back (no connection, no key, a refused binding) does not. */
function watch(slot: number, networker: MTPNetworker, answer: Promise<unknown>, host: MediaHost) {
  let wait = waits.get(networker);
  if(!wait) waits.set(networker, wait = {requests: 0});

  const restart = () => {
    clearTimeout(wait.timer);
    wait.timer = wait.requests ? setTimeout(() => {
      restart();
      if(navigator.onLine !== false && isAtMedia(networker, slot)) leaveMedia(slot, host);
    }, MEDIA_SILENCE) : undefined;
  };

  if(!wait.requests++) restart();
  const answered = () => {
    --wait.requests;
    restart();
  };
  answer.then(answered, answered);
}

/** The answers a client signs the account out on. */
const isSignedOut = (error: ApiError) => error?.code === 401 || error?.type === 'AUTH_KEY_DUPLICATED';

/** The uploads `params` name, at any depth. */
function uploadsIn(params: unknown): InputFile[] {
  if(!params || typeof(params) !== 'object' || ArrayBuffer.isView(params)) return [];
  return uploads.has(params) ? [params as InputFile] : Object.values(params).flatMap(uploadsIn);
}

/**
 * The media address loses the parts it holds when its server dies, and the DC then refuses what was to use them, not
 * knowing the upload at all (FILE_ID_INVALID) if every part had gone there. The files are uploaded once more, over
 * whichever address answers now, and the request goes once more.
 */
function sendMindingUploads<T>(params: unknown, send: () => Promise<T>): Promise<T> {
  return send().catch(async(error: ApiError) => {
    const lost = /^FILE_(ID_INVALID|PARTS_INVALID|PART_\d+_MISSING)$/.test(error?.type) ? uploadsIn(params) : [];
    if(!lost.length) throw error;
    await Promise.all(lost.map(async(input) => {
      const {id, parts} = await uploads.get(input)!() as InputFile.inputFile;
      Object.assign(input, {id, parts});
    }));
    return send();
  });
}

/**
 * Sends a request, `send` being one attempt. On a file connection of a DC with a media address, a refusal of the
 * session is not taken from that connection: the client one, always at the main address, is asked. The refusal stands
 * only if it is refused too; otherwise the media address is left and the request goes once more. On the client
 * connection, `params` may name uploads that were lost there.
 */
export function sendMindingMedia<T>(slot: number, networker: MTPNetworker, params: unknown, send: () => Promise<T>, host: MediaHost): Promise<T> {
  if(!mediaDc(networker.dcId, slot)) return send();
  if(!networker.isFileNetworker) return sendMindingUploads(params, send);

  const attempt = () => {
    const answer = send();
    watch(slot, networker, answer, host);
    return answer;
  };

  return attempt().catch(async(refusal: ApiError) => {
    if(!isSignedOut(refusal)) throw refusal;

    const unconfirmed = () => makeError('MEDIA_SESSION_REFUSED', refusal.type);
    try {
      await host.askMain();
    } catch(error) {
      throw isSignedOut(error as ApiError) ? refusal : unconfirmed();
    }

    if(isAtMedia(networker, slot)) leaveMedia(slot, host);
    return attempt().catch((error: ApiError) => {
      throw isSignedOut(error) ? unconfirmed() : error;
    });
  });
}
