// Received voice messages and round videos are transcribed by the server or not at all:
// the DC serves no speech models, so the on-device engine stays out of the widget.
export const MAX_DEVICE_TRANSCRIPTION_DURATION = 20 * 60;
export type TranscriptionRoute = 'device' | 'cloud' | 'premium';

export function getTranscriptionRoute(isPremium: boolean): TranscriptionRoute {
  return isPremium ? 'cloud' : 'premium';
}

export async function resolveTranscriptionRoute(isPremium: boolean): Promise<TranscriptionRoute> {
  return getTranscriptionRoute(isPremium);
}

export async function planFileTranscription(): Promise<undefined> {
  return undefined;
}

// Never reached: the route is never the device's.
export function isTranscriptionCancelled(_error: unknown) {
  return false;
}

export function transcribeMessageOnDevice(..._args: unknown[]): Promise<string> {
  return Promise.reject(new Error('TRANSCRIPTION_ON_DEVICE_UNAVAILABLE'));
}

export function getStoredLocalTranscription(..._args: unknown[]): Promise<undefined> {
  return Promise.resolve(undefined);
}
