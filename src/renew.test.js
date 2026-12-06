import { describe, expect, it, vi } from 'vitest';
import { ApiError, SignInRefused } from './api.js';
import { deviceOf, deviceRefused, renewSession } from './renew.js';

const device = { cloud_username: 'cu', cloud_password: 'cp' };

describe('renewSession', () => {
  it('signs in again with the Device QR, as the first sign-in did', async () => {
    const api = {
      signInLinkFor: vi.fn(async () => ({ domain: 'https://portal.example', token: 'one-time' })),
      redeemSignInLink: vi.fn(async () => ({ token: 'fresh', user: { uuid: 'u1' } })),
    };
    await expect(renewSession(device, api)).resolves.toEqual({ token: 'fresh', user: { uuid: 'u1' }, domain: 'https://portal.example' });
    expect(api.signInLinkFor).toHaveBeenCalledWith(device);
    expect(api.redeemSignInLink).toHaveBeenCalledWith({ domain: 'https://portal.example', token: 'one-time' });
  });

  it('is refused without a Device QR (a session stored by an older build)', async () => {
    const err = await renewSession(null, {}).catch((e) => e);
    expect(deviceRefused(err)).toBe(true);
  });
});

describe('deviceRefused', () => {
  it('gives up when the server will not sign this device in', () => {
    expect(deviceRefused(new SignInRefused('not set up'))).toBe(true);
    [401, 403, 404].forEach((status) => expect(deviceRefused(new ApiError('no', status))).toBe(true));
  });

  it('keeps trying when it is the network or the server', () => {
    expect(deviceRefused(new TypeError('Failed to fetch'))).toBe(false);
    expect(deviceRefused(new ApiError('down', 502))).toBe(false);
    expect(deviceRefused(new ApiError('slow down', 429))).toBe(false);
    expect(deviceRefused(new Error('Device sign-in is unavailable (HTTP 503).'))).toBe(false);
  });
});

describe('deviceOf', () => {
  it('keeps only the two Device QR fields', () => {
    expect(deviceOf({ ...device, token: 'x' })).toEqual(device);
    expect(deviceOf({ cloud_username: 'cu' })).toBeNull();
    expect(deviceOf(null)).toBeNull();
  });
});
