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

test('logged-out visitor adds file, sets limit 1 + passkey, signs up in card, and gets working passkey link', async ({
  page,
  browser,
}) => {
  await page.goto('/');
  await page.getByLabel('Choose files').setInputFiles([
    { name: 'guest-doc.txt', mimeType: 'text/plain', buffer: Buffer.from('guest-secret') },
  ]);

  await page.getByRole('button', { name: /Options/i }).click();
  await page.getByRole('button', { name: '1', exact: true }).click();
  await page.getByLabel('Passkey (optional)').fill('guest-pass-99');

  await page.getByRole('button', { name: 'Transfer' }).click();

  // Switch to Sign up inside the card
  await page.getByRole('button', { name: /Sign up/i }).click();
  await page.getByLabel('Email').fill(`e2e-guest-${Date.now()}@example.com`);
  await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button', { name: /Sign up & Transfer/i }).click();

  await expect(page.getByText('Your link is ready')).toBeVisible({ timeout: 20_000 });
  const shareLink = await page.getByLabel('Share link').inputValue();

  const ctx2 = await browser.newContext();
  const p2 = await ctx2.newPage();
  await p2.goto(shareLink);
  await expect(p2.getByText('Passkey required')).toBeVisible();
  await ctx2.close();
});

test('navigating to History during an upload and returning keeps progress and finishes with 1 transfer', async ({
  page,
}) => {
  await page.goto('/signup');
  await page.getByLabel('Email').fill(`e2e-nav-${Date.now()}@example.com`);
  await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button', { name: 'Sign up' }).click();
  await expect(page).toHaveURL(/\/home$/);

  let releasePut!: () => void;
  const putGate = new Promise<void>((resolve) => {
    releasePut = resolve;
  });

  await page.route('**/api/blobs/*', async (route) => {
    if (route.request().method() === 'PUT') {
      await putGate;
    }
    await route.continue();
  });

  await page.getByLabel('Choose files').setInputFiles([
    { name: 'inflight.txt', mimeType: 'text/plain', buffer: Buffer.from('inflight-data') },
  ]);
  await page.getByRole('button', { name: 'Transfer' }).click();
  await expect(page.getByText('Uploading…')).toBeVisible({ timeout: 10_000 });

  // Navigate to History while PUT is held, then return to Send (/home)
  await page.getByRole('link', { name: 'History' }).click();
  await expect(page).toHaveURL(/\/history$/);

  await page.getByRole('link', { name: 'Send' }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByText('Uploading…')).toBeVisible();

  // Release PUT and verify link appears with exactly 1 active transfer
  releasePut();
  await expect(page.getByText('Your link is ready')).toBeVisible({ timeout: 20_000 });

  const items = page.locator('section[aria-label="Active transfers"] li');
  await expect(items).toHaveCount(1);
});

test('logging out after an upload clears link and files from the card', async ({ page }) => {
  await page.goto('/signup');
  await page.getByLabel('Email').fill(`e2e-logout-${Date.now()}@example.com`);
  await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button', { name: 'Sign up' }).click();
  await expect(page).toHaveURL(/\/home$/);

  await page.getByLabel('Choose files').setInputFiles([
    { name: 'secret-clear.txt', mimeType: 'text/plain', buffer: Buffer.from('secret') },
  ]);
  await page.getByRole('button', { name: 'Transfer' }).click();
  await expect(page.getByText('Your link is ready')).toBeVisible({ timeout: 20_000 });

  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText('Your link is ready')).toHaveCount(0);
  await expect(page.getByText('secret-clear.txt')).toHaveCount(0);
});

test('cancelling during Finishing returns to form, keeps files/options, and marks transfer deleted', async ({
  page,
}) => {
  await page.goto('/signup');
  await page.getByLabel('Email').fill(`e2e-fin-cancel-${Date.now()}@example.com`);
  await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button', { name: 'Sign up' }).click();
  await expect(page).toHaveURL(/\/home$/);

  let releaseComplete!: () => void;
  const completeGate = new Promise<void>((resolve) => {
    releaseComplete = resolve;
  });

  await page.route('**/api/transfers/*/complete', async (route) => {
    await completeGate;
    await route.continue();
  });

  await page.getByLabel('Choose files').setInputFiles([
    { name: 'finish-cancel.txt', mimeType: 'text/plain', buffer: Buffer.from('finish-data') },
  ]);
  await page.getByRole('button', { name: /Options/i }).click();
  await page.getByLabel('Passkey (optional)').fill('keep-my-passkey');

  await page.getByRole('button', { name: 'Transfer' }).click();
  await expect(page.getByText('Finishing…')).toBeVisible({ timeout: 10_000 });

  await page.getByRole('button', { name: 'Cancel' }).click();
  releaseComplete();

  await expect(page.getByText('Upload cancelled.')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('finish-cancel.txt')).toBeVisible();

  await page.getByRole('link', { name: 'History' }).click();
  await expect(page.getByText('finish-cancel.txt')).toBeVisible();
  await expect(page.getByText('deleted')).toBeVisible();
});

test('logging out during an upload leaves landing card empty with no message and marks transfer deleted', async ({
  page,
}) => {
  const email = `e2e-logout-mid-${Date.now()}@example.com`;
  await page.goto('/signup');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button', { name: 'Sign up' }).click();
  await expect(page).toHaveURL(/\/home$/);

  let releasePut!: () => void;
  const putGate = new Promise<void>((resolve) => {
    releasePut = resolve;
  });

  await page.route('**/api/blobs/*', async (route) => {
    if (route.request().method() === 'PUT') {
      await putGate;
    }
    await route.continue();
  });

  await page.getByLabel('Choose files').setInputFiles([
    { name: 'mid-logout.txt', mimeType: 'text/plain', buffer: Buffer.from('mid-logout-data') },
  ]);
  await page.getByRole('button', { name: 'Transfer' }).click();
  await expect(page.getByText('Uploading…')).toBeVisible({ timeout: 10_000 });

  await page.getByRole('button', { name: 'Log out' }).click();
  releasePut();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText('Upload cancelled.')).toHaveCount(0);
  await expect(page.getByText('mid-logout.txt')).toHaveCount(0);

  // Log back in and verify the transfer was deleted
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/home$/);

  await page.getByRole('link', { name: 'History' }).click();
  await expect(page.getByText('Encrypted file')).toBeVisible();
  await expect(page.getByText('deleted')).toBeVisible();
});
