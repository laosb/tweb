export const MEMBER_TAG_MAX_LENGTH = 16;

export type MemberTagRole = 'member' | 'admin' | 'owner';

export function getMemberTagRole(): MemberTagRole {
  return 'member';
}

export function removeMemberTagEmoji(text: string) {
  return text;
}

export function cleanMemberTag(text: string) {
  return text.trim();
}

export function canHaveMemberTags() {
  return false;
}

export function canEditMemberTag() {
  return false;
}

export function applyChatParticipantRank() {
  return 'old' as const;
}
