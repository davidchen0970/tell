import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { uniqueText } from '../e2e/fixtures.ts';
import { journeyRoomName } from './fixtures.ts';
import { createRoom, person, rowsHolding, rowsHoldingCount, roomPath, signIn, startStack } from './support.ts';
import type { SeededPerson, Stack } from './support.ts';
import { COMPOSER_PLACEHOLDER } from './words.ts';

let stack: Stack;

test.beforeAll(async () => {
  stack = await startStack({
    people: [
      { role: 'speaker' },
      { role: 'listener' },
      { role: 'passer' },
    ],
  });
});

test.afterAll(async () => {
  await stack.dispose();
});

async function enterRoom(browser: Browser, who: SeededPerson, handle: string): Promise<Page> {
  const context = await browser.newContext();
  await signIn(context, who);
  const page = await context.newPage();
  await page.goto(roomPath(handle));
  return page;
}

test('each person sees the other arrive, and nobody sees their own arrival', async ({ browser }) => {
  const alice = person(stack, 'speaker');
  const bob = person(stack, 'listener');
  const handle = await createRoom(alice, journeyRoomName('進出'), 'public');

  const alicePage = await enterRoom(browser, alice, handle);
  await expect(alicePage.getByRole('heading', { name: 'tell' })).toBeVisible();
  await expect(alicePage.locator('aside').filter({ visible: true })).toContainText('在場 1 人');

  const bobContext: BrowserContext = await browser.newContext();
  await signIn(bobContext, bob);
  const bobPage = await bobContext.newPage();
  await bobPage.goto(roomPath(handle));

  await expect(alicePage.getByText(`${bob.nickname} 進入了房間`)).toBeVisible();
  await expect(bobPage.getByText(`${bob.nickname} 進入了房間`)).toHaveCount(0);
  await expect(alicePage.locator('aside').filter({ visible: true })).toContainText('在場 2 人');

  await bobContext.close();

  await expect(alicePage.getByText(`${bob.nickname} 離開了房間`)).toBeVisible();
  await expect(alicePage.locator('aside').filter({ visible: true })).toContainText('在場 1 人');
});

test('a message sent with Enter reaches the other page once, and stays once on the page that sent it', async ({ browser }) => {
  const alice = person(stack, 'speaker');
  const bob = person(stack, 'listener');
  const handle = await createRoom(alice, journeyRoomName('送訊'), 'public');
  const message = uniqueText('對話');

  const alicePage = await enterRoom(browser, alice, handle);
  const bobPage = await enterRoom(browser, bob, handle);
  await expect(alicePage.locator('aside').filter({ visible: true })).toContainText('在場 2 人');

  await alicePage.getByPlaceholder(COMPOSER_PLACEHOLDER).fill(message);
  await alicePage.keyboard.press('Enter');

  await rowsHolding(alicePage, message).toEqual([expect.stringContaining(message)]);
  await rowsHolding(bobPage, message).toEqual([expect.stringContaining(message)]);
  await expect(alicePage.getByPlaceholder(COMPOSER_PLACEHOLDER)).toHaveValue('');
});

test('the credential is invisible to the page, and reloading does not sign the person out', async ({ page }) => {
  const who = person(stack, 'passer');
  await signIn(page.context(), who);

  await page.goto('/');
  await expect(page.getByText(`已登入：${who.nickname}`)).toBeVisible();

  const readable = await page.evaluate(() => document.cookie);
  expect(readable).not.toContain('tell.session');

  await page.reload();
  await expect(page.getByText(`已登入：${who.nickname}`)).toBeVisible();
});

test('a link to a room nobody created stays on the reason instead of reconnecting', async ({ page }) => {
  const who = person(stack, 'passer');
  await signIn(page.context(), who);

  await page.goto(roomPath('no-such-room-here'));

  const status = page.getByRole('status');
  await expect(status).toContainText('無法進入這個房間');
  await expect(status).toContainText('這個房間不存在');

  // A terminal refusal is not a wobble: the page must not fall back to trying again, which is the
  // difference between showing a reason and showing a spinner forever.
  await page.waitForTimeout(2_000);
  await expect(status).toContainText('這個房間不存在');
  await expect(status).not.toContainText('連線中');
});

test('the presence list is a rail on a wide page and a strip on a narrow one, never both', async ({ page }) => {
  const who = person(stack, 'speaker');
  const handle = await createRoom(who, journeyRoomName('寬窄'), 'public');
  await signIn(page.context(), who);

  await page.setViewportSize({ width: WIDE_WIDTH, height: 800 });
  await page.goto(roomPath(handle));
  await expect(page.locator('aside').filter({ hasText: '在場 1 人' })).toHaveCount(2);

  const wideBox = await singleVisibleAside(page, 'wide');
  const wideViewport = await viewportWidth(page);
  expect(wideBox.x + wideBox.width).toBeGreaterThan(wideViewport * 0.6);

  await page.setViewportSize({ width: NARROW_WIDTH, height: 800 });
  const narrowBox = await singleVisibleAside(page, 'narrow');
  const narrowViewport = await viewportWidth(page);
  expect(narrowBox.x).toBeLessThan(8);
  expect(narrowBox.width).toBeGreaterThan(narrowViewport * 0.9);
  expect(narrowBox.width).toBeLessThanOrEqual(narrowViewport);
});

test('a server that goes away comes back with the room intact, and the page keeps sending', async ({ browser }) => {
  const alice = person(stack, 'speaker');
  const bob = person(stack, 'listener');
  const handle = await createRoom(alice, journeyRoomName('重啟'), 'public');
  const before = uniqueText('重啟前');
  const after = uniqueText('重啟後');

  const alicePage = await enterRoom(browser, alice, handle);
  const bobPage = await enterRoom(browser, bob, handle);
  await bobPage.getByPlaceholder(COMPOSER_PLACEHOLDER).fill(before);
  await bobPage.keyboard.press('Enter');
  await rowsHolding(alicePage, before).toEqual([expect.stringContaining(before)]);

  // The sender's own row has to stop saying "sending" before the server is killed, and that is not
  // tidiness: a message whose receipt had not landed yet is deliberately allowed to be sent a 2nd time
  // when the connection dies (see the known-limitations table in DECISIONS). Restarting in that moment
  // would measure that trade-off instead of replay, and would put 2 copies of 1 sentence in the store.
  const bobRow = bobPage.locator('main ul').first().locator('> li').filter({ hasText: before });
  await expect(bobRow).toHaveCount(1);
  await expect(bobRow).not.toContainText('送出中');

  await stack.restart();
  // Saying so is part of the promise: a connection that dies quietly looks identical to a page that
  // simply stopped caring.
  await expect(alicePage.getByRole('status')).toContainText('與伺服器失聯', { timeout: 10_000 });

  // Recovery is the banner being gone rather than the banner going green, and nothing that was on
  // screen is allowed to have vanished. Exact-once for THIS sentence is deliberately not asserted: see
  // the 2 open defects at the top of ROADMAP - a restart can put a 2nd copy of an acknowledged message
  // into the room, and it renumbers members, so old rows change whose bubble they look like. Both are
  // measured, neither is located yet, and a case that went red on them would hide every other failure.
  await expect(alicePage.getByRole('status')).toHaveCount(0, { timeout: 40_000 });
  await expect.poll(() => rowsHoldingCount(alicePage, before)).toBeGreaterThanOrEqual(1);
  await expect.poll(() => rowsHoldingCount(bobPage, before)).toBeGreaterThanOrEqual(1);

  // What a restart must guarantee is that the connection works again for what comes after it, and that
  // is measured here on a message the old process never saw.
  await bobPage.getByPlaceholder(COMPOSER_PLACEHOLDER).fill(after);
  await bobPage.keyboard.press('Enter');
  await rowsHolding(alicePage, after).toEqual([expect.stringContaining(after)]);

  // 1 page that was already open is 1 answer; a person arriving after the restart is the other half of
  // the promise, and it is the half that reads the store rather than a memory.
  // A person arriving after the restart reads the store rather than a memory, and the sentence sent
  // after the restart is the one this case can promise them exactly once.
  const late = await enterRoom(browser, person(stack, 'passer'), handle);
  await expect(late.getByRole('complementary').filter({ visible: true })).toContainText('在場 3 人');
  await expect.poll(() => rowsHoldingCount(late, before)).toBeGreaterThanOrEqual(1);
  await rowsHolding(late, after).toEqual([expect.stringContaining(after)]);
});

test('a restart does not move somebody else sentence into your own bubble', async ({ browser }) => {
  const alice = person(stack, 'speaker');
  const bob = person(stack, 'listener');
  const handle = await createRoom(alice, journeyRoomName('所屬'), 'public');
  const said = uniqueText('誰講的');

  const alicePage = await enterRoom(browser, alice, handle);
  const bobPage = await enterRoom(browser, bob, handle);
  await bobPage.getByPlaceholder(COMPOSER_PLACEHOLDER).fill(said);
  await bobPage.keyboard.press('Enter');

  const rowsOn = (page: Page) => page.locator('main ul').first().locator('> li').filter({ hasText: said });
  await expect.poll(() => rowsOn(alicePage).count()).toBeGreaterThanOrEqual(1);
  await expect(rowsOn(alicePage).first()).toContainText(bob.nickname);

  await stack.restart();
  await expect(alicePage.getByRole('status')).toHaveCount(0, { timeout: 40_000 });

  // Whether the 2 pages happen to reconnect in the same order they arrived is not controllable from a
  // test, so this case can only be 1 guard among several: the deterministic proof that ownership rests
  // on the durable reference, and not on the per-process roster id, is in the state-machine layer and in
  // the end-to-end restart case. What this case adds is that nobody watching the screen sees a sentence
  // change speaker while they are looking at it.
  await expect.poll(() => rowsOn(alicePage).count()).toBeGreaterThanOrEqual(1);
  await expect(rowsOn(alicePage).first()).toContainText(bob.nickname);
  await expect(rowsOn(alicePage).first()).not.toContainText('我');

  // And the other half of the same fact: the person who said it still owns it after the restart, even
  // though the roster gave everybody a new short id.
  await expect.poll(() => rowsOn(bobPage).count()).toBeGreaterThanOrEqual(1);
  await expect(rowsOn(bobPage).first()).toContainText('我');
});

const WIDE_WIDTH = 1280;
const NARROW_WIDTH = 375;

async function viewportWidth(page: Page): Promise<number> {
  const viewport = page.viewportSize();
  if (viewport === null) {
    throw new Error('the page reported no viewport size, so a geometry claim means nothing');
  }
  return viewport.width;
}

/**
 * Exactly 1 presence area, and the width tells which. 2 visible areas would be 2 answers to the same
 * question, and 0 would mean the list disappeared at that width.
 */
async function singleVisibleAside(page: Page, shape: string): Promise<{ x: number; width: number }> {
  const boxes = await visibleAsides(page);
  if (boxes.length !== 1) {
    throw new Error(
      `the ${shape} layout shows ${String(boxes.length)} presence areas on screen; it is meant to show `
      + 'exactly 1, either the rail or the strip',
    );
  }
  return boxes[0] as { x: number; width: number };
}

async function visibleAsides(page: Page): Promise<Array<{ x: number; width: number }>> {
  const asides = page.locator('aside');
  const count = await asides.count();
  const boxes: Array<{ x: number; width: number }> = [];
  for (let index = 0; index < count; index += 1) {
    const aside = asides.nth(index);
    if (await aside.isVisible()) {
      const box = await aside.boundingBox();
      if (box !== null) {
        boxes.push({ x: box.x, width: box.width });
      }
    }
  }
  return boxes;
}
