import type * as Original from '@components/chat/feedActions';

// The widget reports no actions on channel posts: they rank News, which it does not have,
// and a support chat is no channel.
type Contract = Pick<Original.ChatFeedActions, 'openMedia' | 'copyLink' | 'setInFront' | 'end' | 'attach'>;

export class ChatFeedActions implements Contract {
  constructor(..._args: ConstructorParameters<typeof Original.ChatFeedActions>) {}

  public openMedia(..._args: Parameters<Contract['openMedia']>) {}

  public copyLink(..._args: Parameters<Contract['copyLink']>) {}

  public setInFront(..._args: Parameters<Contract['setInFront']>) {}

  public end() {}

  public attach(..._args: Parameters<Contract['attach']>) {}
}

export const notePlayPress: typeof Original.notePlayPress = () => {};
export const takePlayPress: typeof Original.takePlayPress = () => false;
export const getNewsVisitAttribution: typeof Original.getNewsVisitAttribution = (visit) => ({
  recommendation_id: visit.recommendationId,
  recommendation_rank: visit.rank,
  recommendation_role: 'neighbour'
});
