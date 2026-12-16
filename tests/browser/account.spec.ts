import { expect, test } from '@playwright/test';
import type { Browser, Locator, Page } from '@playwright/test';
import { ACCOUNT_SESSIONS_PATH, SESSION_COOKIE_NAME } from '../../shared/protocol.ts';
import { passphraseFor, uniqueText } from '../e2e/fixtures.ts';
import { browserNickname, journeyRoomName } from './fixtures.ts';
import { COMPOSER_PLACEHOLDER } from './words.ts';
import { createRoom, person, rowsHolding, roomPath, signIn, startStack } from './support.ts';
import type { SeededPerson, Stack } from './support.ts';

let stack: Stack;

test.beforeAll(async () => {
  stack = await startStack({
    people: [
      // 1 person per concern: the name of an account is shared by every case that uses it, so a case
      // that renames one must not be able to change what another case reads.
      { role: 'renamer' },
      { role: 'witness' },
      // 2 people for the name registration: 1 holds a name, the other tries to register the same 1.
      { role: 'claimer' },
      { role: 'claimrival' },
      { role: 'member' },
      { role: 'joiner' },
      { role: 'host' },
      // 2 credentials on 1 account: the list has to tell these apart, because 1 of them is the one in
      // hand and the page must not offer to throw that 1 away.
      { role: 'dual', credentials: 2 },
      // Verified but without a password, which is the state a room link can land on.
      { role: 'rookie', password: null },
    ],
  });
});

test.afterAll(async () => {
  await stack.dispose();
});

async function enterRoom(browser: Browser, handle: string, who: SeededPerson): Promise<Page> {
  const context = await browser.newContext();
  await signIn(context, who);
  const page = await context.newPage();
  await page.goto(roomPath(handle));
  return page;
}

/** The presence area, whichever of its 2 shapes is on screen. */
function presence(page: Page): Locator {
  return page.getByRole('complementary').filter({ visible: true });
}

/** Opens the account panel, which lives on the room page and is reachable only through its chip. */
async function openPanel(page: Page): Promise<void> {
  const chip = page.getByRole('button', { name: '已登入', exact: true });
  await expect(chip).toBeVisible();
  await chip.click();
}

/** The 用識別符進入 card, so a case does not read the 進入 links of the room lists as its own control. */
function joinCard(page: Page): Locator {
  return page.locator('section').filter({ has: page.getByRole('heading', { name: '用識別符進入' }) });
}

test('a name another account holds is refused in the room, out loud', async ({ browser }) => {
  const holder = person(stack, 'claimer');
  const rival = person(stack, 'claimrival');
  const handle = await createRoom(holder, journeyRoomName('名稱登記'), 'public');

  const holderPage = await enterRoom(browser, handle, holder);
  const rivalPage = await enterRoom(browser, handle, rival);
  await expect(presence(rivalPage)).toContainText('在場 2 人');

  await rivalPage.getByRole('button', { name: '改名' }).click();
  const field = rivalPage.getByLabel('新的名字');
  await expect(field).toHaveValue(rival.nickname);
  await field.fill(holder.nickname);
  await rivalPage.getByRole('button', { name: '確認' }).click();

  // Before ownership existed this click answered 200 for everybody, so "the name is somebody else's"
  // could not be told from "the name was saved". The notice is the only thing that separates them now.
  await expect(rivalPage.getByRole('alert')).toContainText('已經登記');

  // And the refusal changes nothing: the draft stays where it can be fixed, the room still shows the
  // person as their own account, and the holder is untouched.
  await expect(field).toHaveValue(holder.nickname);
  await expect(rivalPage.locator('header').getByText(rival.nickname)).toBeVisible();
  await expect(presence(holderPage)).toContainText(rival.nickname);
  await expect(presence(holderPage)).toContainText(holder.nickname);
  await expect(presence(holderPage)).toContainText('在場 2 人');
});

test('the name in a room can be changed from the room page, and the roster follows', async ({ browser }) => {
  const alice = person(stack, 'renamer');
  const bob = person(stack, 'witness');
  const handle = await createRoom(alice, journeyRoomName('改名'), 'public');
  const renamed = browserNickname('換名');

  const alicePage = await enterRoom(browser, handle, alice);
  const bobPage = await enterRoom(browser, handle, bob);
  await expect(presence(alicePage)).toContainText('在場 2 人');

  await alicePage.getByRole('button', { name: '改名' }).click();
  await expect(alicePage.getByRole('button', { name: '改名' })).toHaveCount(0);
  const field = alicePage.getByLabel('新的名字');
  await expect(field).toHaveValue(alice.nickname);

  // Empty is not a name, so the control that would submit it has to say so instead of sending nothing.
  await field.fill('   ');
  await expect(alicePage.getByRole('button', { name: '確認' })).toBeDisabled();

  await field.fill(renamed);
  await alicePage.getByRole('button', { name: '確認' }).click();

  await expect(alicePage.getByRole('button', { name: '改名' })).toBeVisible();
  await expect(alicePage.locator('header').getByText(renamed)).toBeVisible();

  // The other page has to follow without reloading: the name belongs to the account, and the roster is
  // the only place anybody learns it from.
  await expect(presence(bobPage)).toContainText(renamed);
  await expect(presence(bobPage)).toContainText('在場 2 人');
  await expect(presence(bobPage)).not.toContainText(alice.nickname);
});

test('signing out from inside a room stops the page from reading as still inside it', async ({ browser }) => {
  const who = person(stack, 'member');
  const handle = await createRoom(who, journeyRoomName('簽出'), 'public');
  const roomPage = await enterRoom(browser, handle, who);
  await expect(roomPage.getByPlaceholder(COMPOSER_PLACEHOLDER)).toBeVisible();
  await expect(presence(roomPage)).toContainText('在場 1 人');

  await openPanel(roomPage);
  await roomPage.getByRole('button', { name: '簽出' }).click();

  // The room keeps its frame on screen but says plainly that this browser is no longer in it, and the
  // roster agrees. What must not happen is the previous state continuing to look live.
  const status = roomPage.getByRole('status');
  await expect(status).toContainText('這個房間要先登入才能進入');
  await expect(roomPage.getByRole('button', { name: '未登入', exact: true })).toBeVisible();
  await expect(presence(roomPage)).toContainText('在場 0 人');

  const readable = await roomPage.evaluate(() => document.cookie);
  expect(readable).not.toContain(SESSION_COOKIE_NAME);

  // A reload is where the page finally admits it has nothing to show.
  await roomPage.reload();
  await expect(roomPage.getByRole('heading', { name: '先登入' })).toBeVisible();
  await expect(roomPage.getByPlaceholder(COMPOSER_PLACEHOLDER)).toHaveCount(0);
});

test('the credential list tells the one in hand apart, and revoking the other takes effect', async ({ browser }) => {
  const dual = person(stack, 'dual');
  const handle = await createRoom(dual, journeyRoomName('憑證'), 'public');
  const page = await enterRoom(browser, handle, dual);

  await openPanel(page);
  await expect(page.getByText('我的憑證')).toBeVisible();
  const mine = page.getByRole('listitem').filter({ hasText: '這一份' });
  await expect(mine).toHaveCount(1);
  await expect(mine.getByRole('button', { name: '撤銷' })).toHaveCount(0);

  const other = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: '撤銷' }) });
  const otherHandle = (await other.locator('code').innerText()).trim();
  await other.getByRole('button', { name: '撤銷' }).click();

  await expect(page.getByRole('listitem').filter({ has: page.getByRole('button', { name: '撤銷' }) }))
    .toHaveCount(0);
  await expect(mine).toHaveCount(1);
  expect(otherHandle.length).toBeGreaterThan(0);

  // The row leaving the screen is what the page claims; this is the claim underneath it.
  const answer = await (await browser.newContext()).request.get(ACCOUNT_SESSIONS_PATH, {
    headers: { cookie: `${SESSION_COOKIE_NAME}=${dual.tokens[1] ?? ''}` },
  });
  expect(answer.status()).toBe(403);

  // And the credential still in hand keeps working, which is the difference between revoking 1 of them
  // and revoking the account.
  await page.reload();
  await expect(presence(page)).toContainText('在場 1 人');
});

test('the join field offers a real disabled control until there is something to join', async ({ page }) => {
  // Not the same person as the case above: that 1 signed its own credential out, and a case that reuses
  // a dead credential proves nothing except that the server is consistent.
  const who = person(stack, 'joiner');
  const handle = await createRoom(who, journeyRoomName('識別符'), 'public');
  await signIn(page.context(), who);
  await page.goto('/');

  const card = joinCard(page);
  await expect(card.getByRole('button', { name: '進入' })).toBeDisabled();
  await expect(card.getByRole('link', { name: '進入' })).toHaveCount(0);

  await page.locator('#join-handle').fill(handle);
  const link = card.getByRole('link', { name: '進入' });
  await expect(link).toHaveCount(1);
  await expect(link).toHaveAttribute('href', new RegExp(`room=${handle}$`));
  await link.click();

  await expect(page).toHaveURL(new RegExp(`room=${handle}`));
  await expect(page.getByPlaceholder(COMPOSER_PLACEHOLDER)).toBeVisible();
  await expect(presence(page)).toContainText('在場 1 人');
});

test('a room link opened before the account was finished lands in that room once it is', async ({ page }) => {
  const owner = person(stack, 'host');
  const rookie = person(stack, 'rookie');
  const handle = await createRoom(owner, journeyRoomName('補完'), 'public');
  const fresh = passphraseFor(rookie.role);

  await signIn(page.context(), rookie);
  await page.goto(roomPath(handle));

  // Not signed in enough for a room, and the page says which step is missing rather than showing an
  // empty room or a refusal.
  await expect(page.getByRole('heading', { name: '設定密碼' })).toBeVisible();
  await expect(page.getByPlaceholder(COMPOSER_PLACEHOLDER)).toHaveCount(0);

  await page.locator('#new-password').fill(fresh);
  await page.locator('#new-password-twice').fill(fresh);
  await page.getByRole('button', { name: '設定密碼並繼續' }).click();

  await expect(presence(page)).toContainText('在場 1 人', { timeout: 15_000 });
  await expect(page.locator('header').getByText(rookie.nickname)).toBeVisible();

  // And the room is genuinely joined, not merely drawn: something typed here ends up on the record.
  const marker = uniqueText('補完後');
  await page.getByPlaceholder(COMPOSER_PLACEHOLDER).fill(marker);
  await page.keyboard.press('Enter');
  await rowsHolding(page, marker).toEqual([expect.stringContaining(marker)]);
});
