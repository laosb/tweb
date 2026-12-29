// @vitest-environment jsdom
import showLimitPopup from '@/widget/omitted/limit';
import showPeerPopup from '@components/popups/peer';
import rootScope from '@lib/rootScope';

vi.mock('@components/popups/peer', () => ({default: vi.fn()}));

it('states the size limit of the account and offers no Premium', async() => {
  rootScope.managers = {apiManager: {getLimit: vi.fn(async() => 4000)}} as any;
  await showLimitPopup('pin');
  expect(showPeerPopup).not.toHaveBeenCalled();
  await showLimitPopup('uploadFileParts');
  expect(rootScope.managers.apiManager.getLimit).toHaveBeenCalledExactlyOnceWith('uploadFileParts');
  expect(showPeerPopup).toHaveBeenCalledExactlyOnceWith('popup-limit', expect.objectContaining({
    titleLangKey: 'AttachDocument',
    descriptionLangKey: 'LimitReachedFileSizePremium',
    buttons: [{langKey: 'OK', isCancel: true}]
  }));
});
