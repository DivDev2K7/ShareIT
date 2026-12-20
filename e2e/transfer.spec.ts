import fs from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';

function trackRequests(page: Page, log: { url: string; headers: string; postData: string }[]) {
  page.on('request', (req) => {
    log.push({
      url: req.url(),
      headers: JSON.stringify(req.headers()),
      postData: req.postData() ?? '',
    });
  });
}

test('full encrypted transfer flow with passkey, limit 1, history, and analytics', async ({
  page,
  browser,
}) => {
  const recordedRequests: { url: string; headers: string; postData: string }[] = [];
  trackRequests(page, recordedRequests);

  const email = `e2e-${Date.now()}@example.com`;
  await page.goto('/signup');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button', { name: 'Sign up' }).click();
  await expect(page).toHaveURL(/\/home$/);

  // Add two files
  const fileInput = page.getByLabel('Choose files');
  await fileInput.setInputFiles([
    { name: 'alpha.txt', mimeType: 'text/plain', buffer: Buffer.from('alpha-bytes-123') },
    { name: 'beta.txt', mimeType: 'text/plain', buffer: Buffer.from('beta-bytes-456') },
  ]);

  // Open Options, set limit 1 and passkey
  await page.getByRole('button', { name: /Options/i }).click();
  await page.getByRole('button', { name: '1', exact: true }).click();
  await page.getByLabel('Passkey (optional)').fill('secret-pass-42');

  await page.getByRole('button', { name: 'Transfer' }).click();
  await expect(page.getByText('Your link is ready')).toBeVisible({ timeout: 20_000 });

  const shareLink = await page.getByLabel('Share link').inputValue();
  const hashKey = shareLink.split('#')[1]!;
  expect(hashKey).toHaveLength(43);

  // Open link in a fresh browser context
  const receiverContext = await browser.newContext({ acceptDownloads: true });
  const receiverPage = await receiverContext.newPage();
  trackRequests(receiverPage, recordedRequests);

  await receiverPage.goto(shareLink);
  await expect(receiverPage.getByText('Passkey required')).toBeVisible();

  // Wrong passkey fails
  await receiverPage.getByLabel('Passkey').fill('wrong-passkey');
  await receiverPage.getByRole('button', { name: 'Unlock' }).click();
  await expect(receiverPage.getByText(/Invalid passkey/i)).toBeVisible();

  // Right passkey works
  await receiverPage.getByLabel('Passkey').fill('secret-pass-42');
  await receiverPage.getByRole('button', { name: 'Unlock' }).click();
  await expect(receiverPage.getByText('shareit-files.zip')).toBeVisible();
  await expect(receiverPage.getByText('This uses 1 of 1 remaining downloads.')).toBeVisible();

  // Download and verify original bytes
  const [download] = await Promise.all([
    receiverPage.waitForEvent('download'),
    receiverPage.getByRole('button', { name: 'Download' }).click(),
  ]);
  const downloadPath = await download.path();
  const zipBytes = await fs.readFile(downloadPath!);
  const unzipped = unzipSync(new Uint8Array(zipBytes));
  expect(Buffer.from(unzipped['alpha.txt']!).toString('utf8')).toBe('alpha-bytes-123');
  expect(Buffer.from(unzipped['beta.txt']!).toString('utf8')).toBe('beta-bytes-456');

  // Reopening says unavailable
  const reopenPage = await receiverContext.newPage();
  trackRequests(reopenPage, recordedRequests);
  await reopenPage.goto(shareLink);
  await expect(reopenPage.getByText('This file is no longer available.')).toBeVisible();
  await receiverContext.close();

  // History and analytics show 1 upload and 1 download
  await page.getByRole('link', { name: 'History' }).click();
  await expect(page.getByText('shareit-files.zip')).toBeVisible();

  await page.getByRole('link', { name: 'Analytics' }).click();
  await expect(page.getByRole('heading', { name: /Uploads per day/i })).toBeVisible();
  const uploadsTile = page.locator('div', { hasText: /^Uploads\d+$/ }).first();
  await expect(uploadsTile).toContainText('1');
  const downloadsTile = page.locator('div', { hasText: /^Downloads received\d+$/ }).first();
  await expect(downloadsTile).toContainText('1');

  // Verify the encryption key never appeared in any request
  for (const req of recordedRequests) {
    expect(req.url).not.toContain(hashKey);
    expect(req.headers).not.toContain(hashKey);
    expect(req.postData).not.toContain(hashKey);
  }
});
