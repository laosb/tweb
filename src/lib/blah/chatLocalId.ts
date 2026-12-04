/** Resolves a chat identity's domain to the chat's number on the connected DC, if it is a channel there. */
export type ResolveChat = (domain: string) => Promise<ChatId | undefined>;

const resolved = new Map<string, Promise<ChatId | undefined>>();

/**
 * The chat's number on the connected DC. The saved number is the one its home allocated (the
 * runtime's `account`); it is this DC's own only while the identity is hosted here
 * (`homedHere`). Every other DC numbers the chat with its own alias, so a chat homed elsewhere is
 * found by its domain, which the DC resolves through the qualified relay. A successful lookup is
 * kept for the session under `cacheKey`.
 */
export function localChatId(chat: {domain?: string, chatId?: ChatId}, homedHere: boolean, resolve: ResolveChat, cacheKey?: string): Promise<ChatId | undefined> {
  if(homedHere) return Promise.resolve(chat.chatId);
  if(!chat.domain) return Promise.resolve(undefined);
  const key = cacheKey && `${cacheKey}:${chat.domain}`;
  const cached = key && resolved.get(key);
  if(cached) return cached;
  const promise = resolve(chat.domain);
  if(key) {
    resolved.set(key, promise);
    promise.then((chatId) => chatId === undefined && resolved.delete(key), () => resolved.delete(key));
  }
  return promise;
}

/** Resolution through an account's `appUsersManager`, which also saves the chat and its access hash. */
export function channelResolver(users: {resolveUsername(username: string): unknown}): ResolveChat {
  return async(domain) => {
    const peer = await users.resolveUsername(domain) as {_?: string, id?: ChatId} | undefined;
    return peer?._ === 'channel' ? peer.id : undefined;
  };
}

/** Test hook: forget the session's lookups. */
export function forgetLocalChatIds() {
  resolved.clear();
}
