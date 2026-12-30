import apiManagerProxy from '@lib/apiManagerProxy';

// Names carry neither the Premium star nor the emoji status that stands in for it.
// Verified, scam and bot-verification marks do not depend on this and stay.
export function hidePremium() {
  if(typeof(apiManagerProxy.isPremiumFeaturesHidden) !== 'function') {
    throw new Error('WIDGET_RESTRICTION_TARGET_MISSING: isPremiumFeaturesHidden');
  }
  apiManagerProxy.isPremiumFeaturesHidden = () => true;
}
