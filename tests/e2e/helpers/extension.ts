import { test as base, chromium, BrowserContext, Page } from '@playwright/test';
import path from 'path';
import os from 'os';
import fs from 'fs';

const EXTENSION_PATH = path.resolve(import.meta.dirname, '../../../dist');

export const test = base.extend<{
  context: BrowserContext;
  extensionId: string;
  popupPage: Page;
}>({
  context: async ({}, use) => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-ext-'));
    const context = await chromium.launchPersistentContext(userDataDir, {
      // headless:false + --headless=new: extensions only load in the "new"
      // headless mode, which Playwright's headless:true does not use.
      headless: false,
      args: [
        '--headless=new',
        '--no-sandbox',
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`,
      ],
    });
    await use(context);
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  },

  extensionId: async ({ context }, use) => {
    let [background] = context.serviceWorkers();
    if (!background) {
      background = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    }
    await use(background.url().split('/')[2]);
  },

  popupPage: async ({ context, extensionId }, use) => {
    const page = await context.newPage();
    // navigate to /main — auth guard redirects to /login when not authenticated
    await page.goto(`chrome-extension://${extensionId}/index.html#/main`);
    await page.waitForURL(/login/);
    await use(page);
  },
});

export const expect = test.expect;

export async function useFakeDirectory(context: BrowserContext, origin: string) {
  await context.route('https://voipappz.com/api/acrobits?**', async (route) => {
    const { searchParams } = new URL(route.request().url());
    const known = searchParams.get('action') === 'extension_route'
      && searchParams.get('origin') === origin
      && searchParams.size === 2;
    await route.fulfill({
      status: known ? 200 : 404,
      headers: { 'Access-Control-Allow-Origin': '*' },
      json: known ? { api_origin: origin } : { error: 'Unregistered portal' },
    });
  });
}

export async function submitSignInLink(page: Page, link: string) {
  await page.getByRole('textbox', { name: 'Sign-in link' }).fill(link);
  await page.getByRole('button', { name: /^sign in$/i }).click();
}

export async function allowFakeHost(page: Page) {
  // Browsers show a native permission prompt for the test-only origin.
  // The mimicked server supplies CORS, so actual browser access needs no grant.
  await page.evaluate(() => { chrome.permissions.contains = async () => true; });
}

// Existing stack smoke tests use their provisioned test agent to exercise
// authenticated features. Product sign-in is exercised by the routed QR tests.
export async function seedTestAgent(page: Page, domain: string, email: string, password: string) {
  const origin = new URL(/^https?:\/\//.test(domain) ? domain : `https://${domain}`).origin;
  const response = await page.request.post(`${origin}/auth/user_login`, { form: { email, password } });
  expect(response.status(), 'test agent login failed').toBe(200);
  const { token, user } = await response.json();
  expect(Boolean(token && user?.uuid), 'test agent did not receive a user session').toBe(true);
  await page.evaluate(({ origin, token, uuid }) => {
    localStorage.setItem('_domain', origin);
    localStorage.setItem('_token', token);
    localStorage.setItem('_id', uuid);
  }, { origin, token, uuid: user.uuid });
  await page.goto(page.url().replace(/#.*$/, '#/main'));
}
