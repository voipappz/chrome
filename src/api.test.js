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
  const CSC = 'csc:sip.example:00000000-0000-0000-0000-000000000001@VOIPAPPZ-SEALED';
  const XML = '<account><host>sip.example</host><username>1001</username><password>p&amp;w</password></account>';
  const text = (body, extra = {}) => ({ ok: true, status: 200, text: () => Promise.resolve(body), ...extra });

  it('signs in like the phone: Device QR -> provisioning -> Custom Tab code -> portal session', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(text(XML))
      .mockResolvedValueOnce(text('<html>', { url: 'https://portal.example/auth/tab?login_token=one-time' }))
      .mockImplementationOnce(okFetch({ token: 't', user: { uuid: 'u' } }));
    vi.stubGlobal('fetch', fetch);
    const signIn = await resolveSignInLink(CSC);
    expect(signIn).toEqual({ domain: 'https://portal.example', token: 'one-time', device: { cloud_username: expect.any(String), cloud_password: expect.any(String) } });
    await expect(redeemSignInLink(signIn)).resolves.toEqual({ token: 't', user: { uuid: 'u' } });

    const [[provisionUrl, provisionInit], [tabUrl], [redeemUrl, redeemInit]] = fetch.mock.calls;
    expect(provisionUrl.origin).toBe('https://voipappz.com');
    expect(Object.fromEntries(provisionUrl.searchParams)).toEqual({
      cloud_username: 'sip.example', cloud_password: '00000000-0000-0000-0000-000000000001',
    });
    expect(provisionInit.headers.Authorization).toBeUndefined();
    expect(Object.fromEntries(new URL(tabUrl).searchParams)).toEqual({
      action: 'tab', domain: 'sip.example', username: '1001', password: 'p&w',
    });
    expect(String(redeemUrl)).toBe('https://portal.example/auth/user_qr_login');
    expect(Object.fromEntries(new URLSearchParams(redeemInit.body))).toEqual({ token: 'one-time', client: 'chrome' });
  });

  it('downloads and decodes a Device QR link', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, blob: () => Promise.resolve('png') })
      .mockResolvedValueOnce(text(XML))
      .mockResolvedValueOnce(text('', { url: 'https://portal.example/auth/tab?login_token=x' }));
    vi.stubGlobal('fetch', fetch);
    const decode = vi.fn().mockResolvedValue(CSC);
    const link = 'https://portal.example/tasks/qrcode_extension/00000000-0000-0000-0000-000000000001.png?va_token=v';
    await expect(resolveSignInLink(link, { decode })).resolves.toMatchObject({ domain: 'https://portal.example', token: 'x' });
    expect(String(fetch.mock.calls[0][0])).toBe(link);
    expect(decode).toHaveBeenCalledWith('png');
  });

  it('explains an expired Device QR link', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401 }));
    const link = 'https://portal.example/tasks/qrcode_extension/00000000-0000-0000-0000-000000000001.png?va_token=old';
    await expect(resolveSignInLink(link)).rejects.toThrow('expired');
  });

  it("signs in with the user's sign-in QR, link or image, without the directory", async () => {
    const fetch = vi.fn().mockImplementation(okFetch({ token: 't', user: { uuid: 'u' } }));
    vi.stubGlobal('fetch', fetch);
    const link = 'https://portal.example/?login_token=one-time';
    const signIn = await resolveSignInLink(link);
    expect(signIn).toEqual({ domain: 'https://portal.example', token: 'one-time', device: null });
    expect(fetch).not.toHaveBeenCalled();
    await expect(resolveSignInLink(new Blob(['png']), { decode: vi.fn().mockResolvedValue(link) })).resolves.toEqual(signIn);
    await redeemSignInLink(signIn);
    const [redeemUrl, redeemInit] = fetch.mock.calls[0];
    expect(String(redeemUrl)).toBe('https://portal.example/auth/user_qr_login');
    expect(Object.fromEntries(new URLSearchParams(redeemInit.body))).toEqual({ token: 'one-time', client: 'chrome' });
  });

  it.each(['http://portal.example/?login_token=code', 'https://portal.example/?other=1', 'http://portal.example/tasks/qrcode_extension/00000000-0000-0000-0000-000000000001.png', 'csc:bad'])(
    'rejects what is not a Device QR without a request (%s)', async (value) => {
      const fetch = vi.fn();
      vi.stubGlobal('fetch', fetch);
      await expect(resolveSignInLink(value)).rejects.toThrow('Device QR');
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('fails when the Custom Tab sign-in does not redirect to a portal', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(text(XML))
      .mockResolvedValueOnce({ ok: false, status: 404, url: 'https://voipappz.com/api/acrobits?action=tab', text: () => Promise.resolve('') }));
    await expect(resolveSignInLink(CSC)).rejects.toThrow('HTTP 404');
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
