import type showLimitPopup from '@components/popups/limit';
import showPeerPopup from '@components/popups/peer';
import formatBytes from '@helpers/formatBytes';
import rootScope from '@lib/rootScope';

const PART_SIZE = 512 * 1024;

// The one limit a customer meets is a file's size. Upstream's popup offers Premium to raise it.
const showWidgetLimitPopup: typeof showLimitPopup = async(type) => {
  if(type !== 'uploadFileParts') return;
  const parts = await rootScope.managers.apiManager.getLimit(type);
  showPeerPopup('popup-limit', {
    titleLangKey: 'AttachDocument',
    descriptionLangKey: 'LimitReachedFileSizePremium',
    descriptionLangArgs: [formatBytes(parts * PART_SIZE, 1)],
    buttons: [{langKey: 'OK', isCancel: true}]
  });
};
export default showWidgetLimitPopup;
