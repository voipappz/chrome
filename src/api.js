import { currentSession, endpoint } from './session.js';

/**
 * The three calls the popup makes, against `endpoint()`. Plain fetch, not the
 * app's apiService: that one resolves the base URL and token from the app's
 * own storage keys, and the extension's session lives under different ones
 * (see session.js) and points at a different host.
 */

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(path, { method = 'GET', body, form, params, auth = true, server = endpoint(), redirect } = {}) {
  const url = new URL(server + path);
  if (params) url.search = serialize(params);
  const headers = {};
  if (auth) headers.Authorization = currentSession().token;
  let payload;
  if (form !== undefined) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    payload = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  const res = await fetch(url, { method, headers, body: payload, redirect });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new ApiError(data?.message || data?.error || `HTTP ${res.status}`, res.status);
  return data;
}

function parseUrl(value) {
  try { return new URL(value); } catch { return null; }
}

function secureOrigin(url) {
  if (url?.protocol !== 'https:' || url.username || url.password) return null;
  return url.origin;
}

export async function resolveSignInLink(value) {
  const link = parseUrl(value.trim());
  const origin = secureOrigin(link);
  const deviceLink = /^\/tasks\/qrcode_extension\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.png$/i.test(link?.pathname || '');
  const codes = deviceLink ? new URLSearchParams(link.hash.slice(1)) : link?.searchParams;
  const tokens = codes?.getAll('login_token') ?? [];
  if (!origin || (link.pathname !== '/' && !deviceLink) || tokens.length !== 1 || !tokens[0]) {
    if (deviceLink || link?.protocol === 'csc:') {
      throw new Error('In the Device QR dialog, choose Copy phone and Chrome link.');
    }
    throw new Error('Use the link or QR from the VoipAppz Sign-in QR dialog.');
  }

  // The central directory gets only the portal origin. The tenant receives
  // the one-time token in a POST body, and redirects cannot forward it.
  const route = await request('/api/acrobits', {
    server: 'https://voipappz.com',
    params: { action: 'extension_route', origin },
    auth: false,
    redirect: 'error',
  });
  const domain = secureOrigin(parseUrl(route?.api_origin));
  if (domain !== origin) throw new Error('This sign-in link does not match a VoipAppz server.');
  return { domain, token: tokens[0] };
}

export async function redeemSignInLink({ domain, token }) {
  const data = await request('/auth/user_qr_login', {
    method: 'POST', form: { token }, server: domain, auth: false, redirect: 'error',
  });
  if (!data?.token || !data.user?.uuid) throw new Error('The server did not return a user session.');
  return data;
}

export const getUser = (uuid) => request(`/api/users/${uuid}`);

export const getBreakStatuses = () => request('/api/statuses', { params: { search: { type: 'on_break' } } });

export const hangUp = (callUuid) => request(`/v1/calls/${callUuid}`, { method: 'DELETE' });

/**
 * Rails-style nested params: { search: { type: 'x' } } -> search[type]=x,
 * arrays of strings -> key[]=v. Same encoding the Angular HandleRequestService
 * used, so the API sees identical query strings.
 */
export function serialize(obj, prefix) {
  const parts = [];
  for (const key of Object.keys(obj)) {
    const value = obj[key];
    const k = prefix
      ? Array.isArray(obj)
        ? typeof value === 'string' ? `${prefix}[]` : `${prefix}[${key}]`
        : `${prefix}[${encodeURIComponent(key)}]`
      : encodeURIComponent(key);
    parts.push(value !== null && typeof value === 'object' ? serialize(value, k) : `${k}=${value}`);
  }
  return parts.join('&');
}
