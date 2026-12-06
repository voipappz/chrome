import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect, allowFakeHost, submitSignInLink, useFakeDirectory } from './helpers/extension';
import { startFakeNode, type FakeNode } from './helpers/fake-node';

test.describe('Login page', () => {
  let node: FakeNode;
  test.beforeAll(async () => { node = await startFakeNode(); });
  test.afterAll(async () => { await node.close(); });

  test('offers sign-in with the Device QR link or image', async ({ popupPage }) => {
    await expect(popupPage.getByRole('textbox', { name: 'Device QR link' })).toBeVisible();
    await expect(popupPage.getByRole('button', { name: 'Use QR image' })).toBeVisible();
    await expect(popupPage.locator('input[type="password"]')).toHaveCount(0);
  });

  test('invalid links display an error', async ({ popupPage }) => {
    await submitSignInLink(popupPage, 'https://example.com');
    await expect(popupPage.getByTestId('login-error')).toHaveText(/Device QR/);
  });

  test('an unknown device displays the directory error', async ({ context, popupPage }) => {
    await useFakeDirectory(context, 'https://registered.example');
    await submitSignInLink(popupPage, 'csc:sip.test:00000000-0000-0000-0000-000000000009@VOIPAPPZ-SEALED');
    await expect(popupPage.getByTestId('login-error')).toHaveText('Unknown device');
  });

  test('a Device QR link signs in and applies the portal branding', async ({ context, popupPage }) => {
    const origin = node.origin;
    await useFakeDirectory(context, origin, 'chrome-code');
    const devicePath = '/tasks/qrcode_extension/00000000-0000-0000-0000-000000000001.png';
    await context.route(`${origin}/**`, (route) => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      if (pathname === '/auth/user_qr_login') {
        expect(request.postData()).toBe('token=chrome-code&client=chrome');
        return route.fulfill({ json: { token: 'test-session', user: { uuid: 'nimbus-agent', name: 'Nimbus Agent' } } });
      }
      if (pathname === devicePath) {
        expect(new URL(request.url()).searchParams.get('va_token')).toBe('phone-code');
        return route.fulfill({ contentType: 'image/png', body: readFileSync(resolve(import.meta.dirname, '../fixtures/device-qr.png')) });
      }
      if (pathname === '/tasks/customer_portal_data') {
        expect(request.headers().authorization).toBeUndefined();
        return route.fulfill({ json: { logo_title: 'NimbusIP', logo_color: '#592583', logo_url: '/logo.svg', logo_icon: '/favicon.svg' } });
      }
      if (pathname === '/logo.svg' || pathname === '/favicon.svg') {
        return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>' });
      }
      return route.fulfill({ json: [] });
    });
    await popupPage.reload();
    await allowFakeHost(popupPage);
    await submitSignInLink(popupPage, `${origin}${devicePath}?va_token=phone-code`);
    await expect(popupPage.getByTestId('user-name')).toContainText('Nimbus Agent');
    await expect(popupPage).toHaveTitle('NimbusIP');
    await expect(popupPage.getByRole('img', { name: 'NimbusIP' })).toBeVisible();
    await expect(popupPage.locator('header')).toHaveCSS('background-color', 'rgb(89, 37, 131)');
    await expect(popupPage.locator('link[rel=icon]')).toHaveAttribute('href', `${origin}/favicon.svg`);
    await popupPage.reload();
    await expect(popupPage).toHaveTitle('NimbusIP');
  });

  test('a Device QR image signs in and selects its server', async ({ context, popupPage }) => {
    const origin = node.origin;
    await useFakeDirectory(context, origin);
    await allowFakeHost(popupPage);
    await context.route(`${origin}/**`, async (route) => {
      const request = route.request();
      if (new URL(request.url()).pathname === '/auth/user_qr_login') {
        expect(request.method()).toBe('POST');
        expect(request.postData()).toBe('token=test-code&client=chrome');
        await route.fulfill({ json: { token: 'test-session', user: { uuid: 'qr-agent', name: 'QR Agent' } } });
      } else {
        await route.fulfill({ json: [] });
      }
    });
    await popupPage.getByLabel('Device QR image').setInputFiles(resolve(import.meta.dirname, '../fixtures/device-qr.png'));
    await expect(popupPage).toHaveURL(/main/);
    await expect(popupPage.getByTestId('user-name')).toContainText('QR Agent');
    expect(await popupPage.evaluate(() => localStorage.getItem('_domain'))).toBe(origin);
  });
});
