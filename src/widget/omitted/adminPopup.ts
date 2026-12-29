import type {isGroupOwnAuthor as isOwnAuthor} from '@components/popups/deleteMegagroupMessagesActions';
import type {getAuthorPeerIds as authorPeerIds} from '@components/popups/deleteMegagroupMessagesShared';

export default async function omittedAdminPopup() {}

// The delete popup asks for these only in a group.
export const isGroupOwnAuthor: typeof isOwnAuthor = () => Promise.resolve(false);
export const getAuthorPeerIds: typeof authorPeerIds = () => [];
