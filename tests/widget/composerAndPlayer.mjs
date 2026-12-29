import assert from 'node:assert/strict';
import {open, rm} from 'node:fs/promises';
import {expect as baseExpect} from '@playwright/test';

const expect = baseExpect.configure({timeout: 20_000});
const MARKDOWN = '# Steps\n**bold** and __italic__\n- [ ] a task\n| a | b |\n|---|---|\n| 1 | 2 |\n[a link](https://example.test)';

/** Pasted Markdown stays the text it was: no formatting, and no toast to take one back. */
export async function checkMarkdownPaste({page, frame}) {
  const input = frame.getByRole('textbox', {name: 'Message'});
  await input.fill('');
  await input.click();
  await input.evaluate((element, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    element.dispatchEvent(new ClipboardEvent('paste', {clipboardData, bubbles: true, cancelable: true}));
  }, MARKDOWN);
  await expect.poll(() => input.innerText().then((text) => text.replace(/\n+/g, '\n').trim())).toBe(MARKDOWN);
  await expect(input.locator('strong, b, em, i, h1, table, ul, ol, a, input')).toHaveCount(0);
  await page.waitForTimeout(500);
  await expect(frame.locator('.chat-toast, .toast')).toHaveCount(0);
  await input.fill('');
  console.log('PASS pasted Markdown stays text');
}

/** A file over the account's limit is refused before it is sent, with the limit named. */
export async function checkOversizedFile({page, frame, dir}) {
  const maxSize = await frame.evaluate(() => window.rootScope.managers.apiManager.getLimit('uploadFileParts')) * 512 * 1024;
  const path = dir + '/oversized.bin';
  const file = await open(path, 'w');
  await file.truncate(maxSize + 1); // sparse: takes no space
  await file.close();
  try {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'),
      frame.evaluate(() => window.appImManager.chat.input.onAttachClick(true, false, false))]);
    await picker.setFiles(path);
    const popup = frame.locator('.popup-limit');
    await expect(popup).toBeVisible();
    await expect(popup).toContainText(`larger than ${maxSize / 1024 ** 3 >= 1 ? +(maxSize / 1024 ** 3).toFixed(1) + ' GB' : +(maxSize / 1024 ** 2).toFixed(1) + ' MB'}`);
    await expect(popup).not.toContainText(/premium/i);
    await expect(frame.locator('.popup-new-media')).toHaveCount(0);
    await popup.getByRole('button', {name: 'OK', exact: true}).click();
    await expect(popup).toHaveCount(0);
  } finally {
    await rm(path);
  }
  console.log('PASS an oversized file is refused with its limit');
}

/** The video player keeps play, seek, volume and full screen, and has neither speed nor Picture-in-Picture. */
export async function checkVideoPlayer({page, frame, showMessage, mid}) {
  await showMessage(mid);
  await frame.locator(`.bubble[data-mid="${mid}"] video`).click();
  const viewer = frame.locator('.media-viewer-whole.active');
  await expect(viewer).toBeVisible();
  await expect.poll(() => frame.evaluate(() => !!window.appMediaViewer.videoPlayer)).toBe(true);
  await frame.evaluate(() => window.appMediaViewer.videoPlayer.lockControls(true));
  const controls = viewer.locator('.default__controls');
  await expect(controls.locator('.toggle')).toHaveCount(1);
  await expect(controls.locator('.player-volume')).toHaveCount(1);
  await expect(controls.locator('.progress-line')).not.toHaveCount(0);
  await expect(controls.locator('.right-controls button').filter({visible: true})).toHaveCount(1);
  await expect(viewer.locator('.pip, .playback-rate-button-menu, .speed-drag-handler, .speed-drag-handler__speed')).toHaveCount(0);
  const read = () => frame.evaluate(() => {
    const {video} = window.appMediaViewer.videoPlayer;
    return {rate: video.playbackRate, noPip: video.disablePictureInPicture};
  });
  await page.keyboard.press('Alt+Equal');
  assert.deepEqual(await read(), {rate: 1, noPip: true});
  await page.keyboard.press('Escape');
  await expect(frame.locator('.media-viewer-whole')).toHaveCount(0);
  console.log('PASS the video player has no speed or Picture-in-Picture control');
}
