import type Original from '@appManagers/appNewsManager';
import {AppManager} from '@appManagers/manager';

type Contract = Pick<Original, 'dropForYouByChannelCutoff'>;

// The widget has no News: nothing reads the For you feed or channel recommendations,
// so no feed store, reading progress or post events are kept or reported.
export default class AppNewsManager extends AppManager implements Contract {
  public dropForYouByChannelCutoff(..._args: Parameters<Contract['dropForYouByChannelCutoff']>) {}
}
