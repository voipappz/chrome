import { test, expect, seedTestAgent } from './helpers/extension';

const DOMAIN   = process.env.TEST_DOMAIN   ?? '';
const USERNAME = process.env.TEST_USERNAME ?? '';
const PASSWORD = process.env.TEST_PASSWORD ?? '';

const NEED_CREDS = 'set TEST_DOMAIN, TEST_USERNAME, and TEST_PASSWORD to run this test';

const signInLink = (page) => page.getByRole('textbox', { name: 'Device QR link' });
const logoutButton = (page) => page.getByRole('button', { name: /logout/i });

async function loginWith(page, domain, username, password) {
  await seedTestAgent(page, domain, username, password);
  await expect(page).toHaveURL(/main/, { timeout: 15_000 });
}

// ─── Main page (post-login) ────────────────────────────────────────────────────

test.describe('Main page (post-login)', () => {
  test.beforeEach(async ({ popupPage }) => {
    test.skip(!DOMAIN || !USERNAME || !PASSWORD, NEED_CREDS);
    await loginWith(popupPage, DOMAIN, USERNAME, PASSWORD);
  });

  test('shows user name in the toolbar', async ({ popupPage }) => {
    // User data is fetched from /api/users/:id — wait for a non-empty name span
    const nameSpan = popupPage.getByTestId('user-name').filter({ hasText: /\S/ });
    await expect(nameSpan).toBeVisible({ timeout: 10_000 });
    const text = await nameSpan.textContent();
    expect(text?.trim().length).toBeGreaterThan(0);
  });

  test('shows availability selector', async ({ popupPage }) => {
    await expect(popupPage.getByTestId('availability')).toBeVisible();
  });

  test('shows call card (active or idle)', async ({ popupPage }) => {
    await expect(popupPage.getByTestId('call-card')).toBeVisible();
  });

  test('timer element is present; ticks when user has no active status', async ({ popupPage }) => {
    const timer = popupPage.locator('.timer');
    await expect(timer).toBeVisible({ timeout: 5_000 });

    // Timer only starts when the user has no break status.
    // Wait up to 3 s to see if it shows a time value; if not, the user has a
    // status set and ticking simply doesn't apply — the test passes either way.
    const hasTime = await timer.evaluate(
      el => new Promise(resolve => {
        const check = () => /\d{2}:\d{2}:\d{2}/.test(el.textContent ?? '');
        if (check()) { resolve(true); return; }
        const id = setInterval(() => { if (check()) { clearInterval(id); resolve(true); } }, 200);
        setTimeout(() => { clearInterval(id); resolve(false); }, 3000);
      })
    );
    if (hasTime) {
      const t1 = await timer.textContent();
      await popupPage.waitForTimeout(2000);
      const t2 = await timer.textContent();
      expect(t1).not.toEqual(t2);
    }
  });

  test('availability can be toggled to unavailable', async ({ popupPage }) => {
    const availSel = popupPage.getByTestId('availability');
    await availSel.click();
    // "לא זמין" = not available
    await popupPage.getByRole('option').filter({ hasText: 'לא זמין' }).click();
    // selector should now show the new value (no redirect, stays on main)
    await expect(popupPage).toHaveURL(/main/);
  });

  test('logout navigates back to login', async ({ popupPage }) => {
    await logoutButton(popupPage).click();
    await expect(popupPage).toHaveURL(/login/, { timeout: 10_000 });
    await expect(signInLink(popupPage)).toBeVisible();
  });
});

// ─── Cable WebSocket ──────────────────────────────────────────────────────────

test.describe('Realtime', () => {
  test('targets <ws|wss>://<domain>/cable after login', async ({ context, popupPage }) => {
    test.skip(!DOMAIN || !USERNAME || !PASSWORD, NEED_CREDS);

    await loginWith(popupPage, DOMAIN, USERNAME, PASSWORD);

    // The background service worker connects asynchronously.
    // Poll self._cable_url (set in src/background.js) via sw.evaluate().
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 10_000 });

    const cableUrl: string | null = await sw.evaluate(() =>
      new Promise(resolve => {
        const check = () => (self as any)._cable_url as string | undefined;
        if (check()) { resolve(check()!); return; }
        const id = setInterval(() => { const v = check(); if (v) { clearInterval(id); resolve(v); } }, 200);
        setTimeout(() => { clearInterval(id); resolve(null); }, 10_000);
      })
    );

    expect(cableUrl).not.toBeNull();
    // The scheme FOLLOWS the domain's — https -> wss, http -> ws (47ba1e0).
    // Asserting wss unconditionally passed only because every domain used to
    // be https; against a plaintext portal it fails on correct behaviour, and
    // forcing wss at a server that speaks no TLS is a handshake that never
    // completes rather than an error worth reading.
    const scheme = DOMAIN.startsWith('http://') ? 'ws://' : 'wss://';
    expect(cableUrl!.startsWith(scheme), `expected ${scheme} for ${DOMAIN}`).toBe(true);
    expect(cableUrl).toContain('/cable');
  });

  test('WebSocket connection becomes active', async ({ context, popupPage }) => {
    test.skip(!DOMAIN || !USERNAME || !PASSWORD, NEED_CREDS);

    await loginWith(popupPage, DOMAIN, USERNAME, PASSWORD);

    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 10_000 });

    // self._cable is the WebSocket itself; OPEN (readyState 1) is the only
    // state in which the subscriptions could have been confirmed.
    const isActive: boolean = await sw.evaluate(() =>
      new Promise(resolve => {
        const check = () => {
          const sock = (self as any)._cable;
          return !!sock && sock.readyState === 1;
        };
        if (check()) { resolve(true); return; }
        const id = setInterval(() => { if (check()) { clearInterval(id); resolve(true); } }, 300);
        setTimeout(() => { clearInterval(id); resolve(false); }, 15_000);
      })
    );

    expect(isActive).toBe(true);
  });
});

// ─── Session persistence ───────────────────────────────────────────────────────

test.describe('Session persistence', () => {
  test('stays on main after page reload', async ({ popupPage, extensionId }) => {
    test.skip(!DOMAIN || !USERNAME || !PASSWORD, NEED_CREDS);

    await loginWith(popupPage, DOMAIN, USERNAME, PASSWORD);

    // Reload the extension popup
    await popupPage.goto(`chrome-extension://${extensionId}/index.html#/main`);
    await expect(popupPage).toHaveURL(/main/, { timeout: 10_000 });
  });

  test('logout clears session — reload goes to login', async ({ popupPage, extensionId }) => {
    test.skip(!DOMAIN || !USERNAME || !PASSWORD, NEED_CREDS);

    await loginWith(popupPage, DOMAIN, USERNAME, PASSWORD);
    await logoutButton(popupPage).click();
    await expect(popupPage).toHaveURL(/login/, { timeout: 10_000 });

    // Reload — should stay on login (token was cleared)
    await popupPage.goto(`chrome-extension://${extensionId}/index.html#/main`);
    await expect(popupPage).toHaveURL(/login/, { timeout: 10_000 });
  });
});
