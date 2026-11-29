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
        // The sign-in redirect lands on the self-signed fake node (Playwright
        // does not route redirected requests), as in mock-realtime.spec.ts.
        '--ignore-certificate-errors',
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

// The phone's Device QR code. The fake voipappz.com provisions it and signs it
// in through the Custom Tab route, exactly like the live directory.
export const FAKE_DEVICE_QR = 'csc:sip.test:00000000-0000-0000-0000-000000000001@VOIPAPPZ-SEALED';

export async function useFakeDirectory(context: BrowserContext, origin: string, token = 'test-code') {
  await context.route('https://voipappz.com/api/acrobits?**', async (route) => {
    const p = new URL(route.request().url()).searchParams;
    if (p.get('action') === 'tab') {
      const known = p.get('domain') === 'sip.test' && p.get('username') === '1001' && p.get('password') === 'secret';
      return known
        ? route.fulfill({ status: 302, headers: { Location: `${origin}/auth/tab?login_token=${token}` } })
        : route.fulfill({ status: 404, body: 'Device sign-in unavailable' });
    }
    const known = p.get('cloud_username') === 'sip.test' && p.get('cloud_password') === '00000000-0000-0000-0000-000000000001';
    return known
      ? route.fulfill({ contentType: 'text/xml', body: '<account><host>sip.test</host><username>1001</username><password>secret</password></account>' })
      : route.fulfill({ status: 404, json: { id: 'not_found', message: 'Unknown device' } });
  });
}

export async function submitSignInLink(page: Page, link: string = FAKE_DEVICE_QR) {
  await page.getByRole('textbox', { name: 'Device QR link' }).fill(link);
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
