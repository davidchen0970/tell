import { expect, test } from '@playwright/test';
import { startStack } from './support.ts';
import type { Stack } from './support.ts';

let stack: Stack;

test.beforeAll(async () => {
  stack = await startStack();
});

test.afterAll(async () => {
  await stack.dispose();
});

test('the first page asks for signing in and reads its own session through the proxy', async ({ page }) => {
  const answers: { status: number; type: string }[] = [];
  page.on('response', (response) => {
    if (new URL(response.url()).pathname === '/verify/session') {
      answers.push({ status: response.status(), type: response.headers()['content-type'] ?? '' });
    }
  });

  await page.goto('/');

  await expect(page.getByRole('heading', { name: '先登入' })).toBeVisible();
  await expect(page.getByText('房間要先登入才看得到')).toBeVisible();
  await expect(page.getByRole('heading', { name: '我的房間' })).toHaveCount(0);

  if (answers.length === 0) {
    throw new Error('the page never asked for its own session, so the proxy path was not exercised at all');
  }
  expect(answers[0]?.status).toBe(200);
  expect(answers[0]?.type).toContain('application/json');
});

test('the page frame reaches the bottom of the viewport on every engine', async ({ page }) => {
  await page.goto('/');

  const viewport = page.viewportSize();
  if (viewport === null) {
    throw new Error('the page reported no viewport size, so the measurement means nothing');
  }

  // Read again and again rather than once: a single early read happens while the stylesheet has not
  // been applied yet, and the frame is then only as tall as its content. That is not a fact about the
  // layout, and it made this case wobble on a fast machine.
  await expect
    .poll(async () => {
      const frame = await page.locator('main').boundingBox();
      return frame === null ? 0 : frame.height;
    }, { message: 'the page frame never reached the bottom of the viewport' })
    .toBeGreaterThanOrEqual(viewport.height - 1);
});

test('nothing overflows sideways at the desktop width', async ({ page }) => {
  await page.goto('/');

  const widths = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));

  expect(widths.scroll).toBeLessThanOrEqual(widths.client);
});
