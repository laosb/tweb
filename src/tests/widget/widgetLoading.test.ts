// @vitest-environment jsdom
import ChatLoadingSkeleton, {measureAboveAnchorBottomPadding} from '@/widget/omitted/loadingSkeleton';
import switchAccount, {canCloseForLock, closeForLock} from '@/widget/omitted/switchAccount';
import {getCurrentAccount} from '@lib/accounts/getCurrentAccount';

it('shows a spinner over a chat that is loading, and nothing above older messages', () => {
  const container = document.createElement('div');
  document.body.append(container);
  const loading = new ChatLoadingSkeleton();
  expect(loading.isVisible).toBe(false);
  loading.show(container, null, {} as any);
  expect(loading.isVisible).toBe(true);
  expect(container.querySelectorAll('.preloader-container')).toHaveLength(1);
  loading.hide();
  expect(loading.isVisible).toBe(false);
  expect(loading.hideTopPagination(true, loading.showTopPagination({} as any, container, {} as any))).toBe(false);
  // upstream draws nothing above the messages for a negative one
  expect(measureAboveAnchorBottomPadding(container, container, 0, 0)).toBeLessThan(0);
  loading.destroy();
});

it('stays with its one customer', async() => {
  expect(await switchAccount(getCurrentAccount())).toBe(true);
  expect(await switchAccount(getCurrentAccount() === 1 ? 2 : 1)).toBe(false);
  expect(canCloseForLock()).toBe(false);
  expect(await closeForLock()).toBe(false);
});
