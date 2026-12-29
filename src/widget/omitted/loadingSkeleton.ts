import type * as Original from '@components/chat/loadingSkeleton';
import ProgressivePreloader from '@components/preloader';

type Contract = Pick<Original.default, 'isVisible' | 'hasTopPagination' | 'show' | 'hide' | 'showTopPagination' | 'hideTopPagination' | 'updateLayout' | 'destroy'>;

export const SKELETON_OVERLAY_PADDING: typeof Original.SKELETON_OVERLAY_PADDING = 8;
// No room above the first message: older ones load there without a sign of it.
export const measureAboveAnchorBottomPadding: typeof Original.measureAboveAnchorBottomPadding = () => -1;

/** A spinner over the empty chat, where upstream draws bubbles in the place of the messages to come. */
export default class ChatLoadingSkeleton implements Contract {
  private preloader = new ProgressivePreloader({cancelable: false});
  public isVisible = false;
  public readonly hasTopPagination = false;

  constructor(..._args: ConstructorParameters<typeof Original.default>) {}

  public show(...[container]: Parameters<Contract['show']>) {
    this.isVisible = true;
    this.preloader.attach(container);
  }

  public hide(..._args: Parameters<Contract['hide']>) {
    this.isVisible = false;
    this.preloader.detach();
  }

  public showTopPagination(..._args: Parameters<Contract['showTopPagination']>) {
    return 0;
  }

  public hideTopPagination(..._args: Parameters<Contract['hideTopPagination']>) {
    return false;
  }

  public updateLayout() {}

  public destroy() {
    this.hide();
  }
}
