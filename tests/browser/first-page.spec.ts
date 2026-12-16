import { expect, test } from '@playwright/test';
import { VERIFY_SESSION_PATH } from '../../shared/protocol.ts';
import { codeFromLog } from '../e2e/support.ts';
import { passphraseFor } from '../e2e/fixtures.ts';
import { freshAddress } from './fixtures.ts';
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

test('a person who earns a credential through the form is carried on to the next step', async ({ page }) => {
  // Every other case in this lane is handed a credential it already earned, by putting it in the cookie
  // jar. That walks straight past the 1 transition this case is about, which is how the form could sit
  // broken while the whole lane stayed green.
  const address = freshAddress('signin');
  let sessionReads = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === VERIFY_SESSION_PATH) {
      sessionReads += 1;
    }
  });

  await page.goto('/');
  await page.locator('#sign-in-address').fill(address);
  await page.getByRole('button', { name: '送驗證碼到我的信箱' }).click();

  const code = await codeFromLog(stack.logs(), address);
  await page.locator('#sign-in-code').fill(code);
  await page.getByRole('button', { name: '確認' }).click();

  // The next step has to arrive on its own. This used to hang here forever: saying "signed in" re-rendered
  // the page with a fresh callback, which re-ran the saying, which refreshed the session, which cancelled
  // the very read that would have moved the page on. The credential was fine the whole time - the cookie
  // was in the jar and the session answered verified - and no amount of looking at either would show why
  // the screen did not change.
  await expect(page.getByRole('heading', { name: '設定密碼' })).toBeVisible({ timeout: 10_000 });

  // The loop itself is asserted as a number, because that is the only form it can be caught in: a settled
  // page reads its session a few times, a dependency that re-fires does so without bound, and 2 seconds
  // of quiet is what separates them.
  await page.waitForTimeout(2_000);
  expect(sessionReads).toBeLessThan(12);

  // And the step is usable, not merely drawn.
  const password = passphraseFor('signin');
  await page.locator('#new-password').fill(password);
  await page.locator('#new-password-twice').fill(password);
  await page.getByRole('button', { name: '設定密碼並繼續' }).click();
  await expect(page.getByRole('heading', { name: '取 1 個名字' })).toBeVisible({ timeout: 10_000 });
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
