import type {Message} from '@layer';

const HIDDEN_SERVICE_ACTIONS = new Set([
  // Pinned notices.
  'messageActionPinMessage',
  // Staff-only notices redacted to an empty action for customers' ordinary tokens.
  'messageActionEmpty',
  // Group housekeeping (raw TL and appMessagesManager.saveMessages normalized names).
  'messageActionChannelCreate', 'messageActionChatCreate',
  'messageActionChannelMigrateFrom', 'messageActionChatMigrateTo',
  'messageActionChatAddUser', 'messageActionChatAddUsers', 'messageActionChatDeleteUser',
  'messageActionChatJoined', 'messageActionChatJoinedYou',
  'messageActionChatReturn', 'messageActionChatReturnYou',
  'messageActionChatJoinedByLink', 'messageActionChatJoinedByRequest', 'messageActionChatJoinedViaCommunity',
  'messageActionChatLeave', 'messageActionChatLeaveYou', 'messageActionChannelJoined',
  'messageActionChatEditTitle', 'messageActionChannelEditTitle',
  'messageActionChatEditPhoto', 'messageActionChannelEditPhoto',
  'messageActionChatEditVideo', 'messageActionChannelEditVideo',
  'messageActionChatDeletePhoto', 'messageActionChannelDeletePhoto',
  'messageActionNewCreatorPending', 'messageActionChangeCreator',
  'messageActionTopicCreate', 'messageActionTopicEdit'
]);

export default function isHiddenServiceMessage(message: Message | undefined) {
  return message?._ === 'messageService' && !!message.action && HIDDEN_SERVICE_ACTIONS.has(message.action._);
}
