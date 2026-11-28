import { afterEach, describe, expect, it, vi } from 'vitest';
import { getBreakStatuses, redeemSignInLink, resolveSignInLink, serialize } from './api.js';
import { secondsToString } from './timer.js';

afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); });

const okFetch = (body) => vi.fn().mockResolvedValue({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(body)) });

describe('serialize', () => {
  it('encodes nested params the Rails way', () => {
    expect(serialize({ search: { type: 'on_break' } })).toBe('search[type]=on_break');
    expect(serialize({ ids: ['a', 'b'] })).toBe('ids[]=a&ids[]=b');
  });
});

describe('requests', () => {
  it('resolves the portal centrally and sends the code only to the registered tenant', async () => {
    localStorage.setItem('_domain', 'https://previous.example');
    localStorage.setItem('_token', 'stale');
    const fetch = okFetch({ token: 't', user: { uuid: 'u' } });
    fetch.mockImplementationOnce(okFetch({ api_origin: 'https://portal.example' }));
    vi.stubGlobal('fetch', fetch);
    const signIn = await resolveSignInLink('https://portal.example/?login_token=one-time');
    expect(signIn).toEqual({ domain: 'https://portal.example', token: 'one-time' });
    await expect(redeemSignInLink(signIn)).resolves.toEqual({ token: 't', user: { uuid: 'u' } });
    const [[directoryUrl, directoryInit], [url, init]] = fetch.mock.calls;
    expect(directoryUrl.origin).toBe('https://voipappz.com');
    expect(directoryUrl.pathname).toBe('/api/acrobits');
    expect(Object.fromEntries(directoryUrl.searchParams)).toEqual({
      action: 'extension_route', origin: 'https://portal.example',
    });
    expect(directoryInit.body).toBeUndefined();
    expect(directoryInit.headers.Authorization).toBeUndefined();
    expect(String(url)).toBe('https://portal.example/auth/user_qr_login');
    expect(init.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(new URLSearchParams(init.body))).toEqual({ token: 'one-time' });
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.headers.Authorization).toBeUndefined();
  });

  it('does not redeem a link when the directory returns a different server', async () => {
    const fetch = okFetch({ api_origin: 'https://other.example' });
    vi.stubGlobal('fetch', fetch);
    await expect(resolveSignInLink('https://portal.example/?login_token=code')).rejects.toThrow('does not match');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(['http://portal.example/?login_token=code', 'https://portal.example/?login_token=a&login_token=b'])(
    'rejects an invalid sign-in link without making a request (%s)', async (link) => {
      const fetch = vi.fn();
      vi.stubGlobal('fetch', fetch);
      await expect(resolveSignInLink(link)).rejects.toThrow('Sign-in QR dialog');
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('uses the one-time sign-in code from a shared Device QR link', async () => {
    const fetch = okFetch({ api_origin: 'https://portal.example' });
    vi.stubGlobal('fetch', fetch);
    const deviceUrl = 'https://portal.example/tasks/qrcode_extension/00000000-0000-0000-0000-000000000001.png?va_token=phone-code';
    await expect(resolveSignInLink(`${deviceUrl}#login_token=chrome-code`)).resolves.toEqual({
      domain: 'https://portal.example', token: 'chrome-code',
    });
    expect(fetch.mock.calls[0][0].searchParams.get('origin')).toBe('https://portal.example');
    await expect(resolveSignInLink(deviceUrl)).rejects.toThrow('Copy phone and Chrome link');
    await expect(resolveSignInLink('csc:device')).rejects.toThrow('Copy phone and Chrome link');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('sends the raw token as Authorization', async () => {
    localStorage.setItem('_domain', 'https://portal.example');
    localStorage.setItem('_token', 'tok');
    const fetch = okFetch([]);
    vi.stubGlobal('fetch', fetch);
    await getBreakStatuses();
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe('https://portal.example/api/statuses?search[type]=on_break');
    expect(init.headers.Authorization).toBe('tok');
  });

  it('surfaces the server message on failure', async () => {
    const fetch = vi.fn().mockResolvedValue({
      ok: false, status: 401, text: async () => '{"message":"This sign-in code has expired"}',
    });
    vi.stubGlobal('fetch', fetch);
    await expect(redeemSignInLink({ domain: 'https://portal.example', token: 'old' })).rejects.toThrow('This sign-in code has expired');
  });
});

describe('secondsToString', () => {
  it('formats like the Angular popup', () => {
    expect(secondsToString(0)).toBe('00:00:00');
    expect(secondsToString(65)).toBe('00:01:05');
    expect(secondsToString(3725)).toBe('1:02:05');
  });
});
