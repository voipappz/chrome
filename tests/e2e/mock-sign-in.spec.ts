import { resolve } from 'node:path';
import { test, expect, submitSignInLink, useFakeDirectory } from './helpers/extension';

test.describe('Login page', () => {
  test('offers sign-in with a link or QR image', async ({ popupPage }) => {
    await expect(popupPage.getByRole('textbox', { name: 'Sign-in link' })).toBeVisible();
    await expect(popupPage.getByRole('button', { name: 'Use QR image' })).toBeVisible();
    await expect(popupPage.locator('input[type="password"]')).toHaveCount(0);
  });

  test('invalid links display an error', async ({ popupPage }) => {
    await submitSignInLink(popupPage, 'https://example.com');
    await expect(popupPage.getByTestId('login-error')).toHaveText(/Sign-in QR dialog/);
  });

  test('unregistered portals display the directory error', async ({ context, popupPage }) => {
    await useFakeDirectory(context, 'https://registered.example');
    await submitSignInLink(popupPage, 'https://unknown.example/?login_token=unused');
    await expect(popupPage.getByTestId('login-error')).toHaveText('Unregistered portal');
  });

  test('a shared Nimbus Device QR link signs in without an extra permission prompt', async ({ context, popupPage }) => {
    const origin = 'https://nimbus-prod.voipappz.io';
    await useFakeDirectory(context, origin);
    await context.routeWebSocket('wss://nimbus-prod.voipappz.io/cable?**', (socket) => socket.close());
    await context.route(`${origin}/**`, (route) => {
      const request = route.request();
      if (new URL(request.url()).pathname === '/auth/user_qr_login') {
        expect(request.postData()).toBe('token=chrome-code');
        return route.fulfill({ json: { token: 'test-session', user: { uuid: 'nimbus-agent', name: 'Nimbus Agent' } } });
      }
      return route.fulfill({ json: [] });
    });
    const devicePath = '/tasks/qrcode_extension/00000000-0000-0000-0000-000000000001.png';
    await submitSignInLink(popupPage, `${origin}${devicePath}?va_token=phone-code#login_token=chrome-code`);
    await expect(popupPage.getByTestId('user-name')).toContainText('Nimbus Agent');
  });

  test('a QR image signs in and selects its registered server', async ({ context, popupPage }) => {
    const origin = 'https://qr-test.example';
    await useFakeDirectory(context, origin);
    await context.route(`${origin}/**`, async (route) => {
      const request = route.request();
      if (new URL(request.url()).pathname === '/auth/user_qr_login') {
        expect(request.method()).toBe('POST');
        expect(request.postData()).toBe('token=test-code');
        await route.fulfill({
          headers: { 'Access-Control-Allow-Origin': '*' },
          json: { token: 'test-session', user: { uuid: 'qr-agent', name: 'QR Agent' } },
        });
      } else {
        await route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: [] });
      }
    });
    await popupPage.getByLabel('Sign-in QR image').setInputFiles(resolve(import.meta.dirname, '../fixtures/sign-in-qr.png'));
    const authorize = popupPage.getByRole('button', { name: 'Allow server access' });
    await expect(authorize).toBeVisible();
    await popupPage.evaluate(() => {
      chrome.permissions.request = async ({ origins }) => origins?.[0] === 'https://qr-test.example/*';
    });
    await authorize.click();
    await expect(popupPage).toHaveURL(/main/);
    await expect(popupPage.getByTestId('user-name')).toContainText('QR Agent');
    expect(await popupPage.evaluate(() => localStorage.getItem('_domain'))).toBe(origin);
  });
});
