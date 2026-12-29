import type {AiTonesManager as Original} from '@appManagers/aiTonesManager';
import {AppManager} from '@appManagers/manager';
import unavailable from '@/widget/managers/unavailable';

type Contract = Pick<Original, 'composeMessageWithAi' | 'getTones' | 'getToneBySlug' | 'setChatStyle' |
  'applyDraftChatStyle'>;

// The AI editor and send styles are inert in the widget and AI style links do nothing.
export class AiTonesManager extends AppManager implements Contract {
  public composeMessageWithAi(..._args: Parameters<Contract['composeMessageWithAi']>): ReturnType<Contract['composeMessageWithAi']> {
    return unavailable();
  }

  public getTones(..._args: Parameters<Contract['getTones']>): ReturnType<Contract['getTones']> {
    return unavailable();
  }

  // No chat has a send style, so there is none to set or drop.
  public setChatStyle(..._args: Parameters<Contract['setChatStyle']>): ReturnType<Contract['setChatStyle']> {
    return unavailable();
  }

  public applyDraftChatStyle(..._args: Parameters<Contract['applyDraftChatStyle']>) {}

  public getToneBySlug(..._args: Parameters<Contract['getToneBySlug']>): ReturnType<Contract['getToneBySlug']> {
    return unavailable();
  }
}
