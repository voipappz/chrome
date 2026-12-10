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

// Chrome signs in exactly like the phone: the same Device QR, the same
// voipappz.com provisioning, the same Custom Tab sign-in.
const DIRECTORY = 'https://voipappz.com';
const DEVICE_QR = /^\/tasks\/qrcode_extension\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.png$/i;
const USE_DEVICE_QR = "Use the Device QR or the user's sign-in QR (link or image).";

export async function decodeQrImage(blob) {
  const { default: decodeQr } = await import('jsqr');
  const image = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    const result = decodeQr(data, width, height);
    if (!result) throw new Error('No QR code found. Try an image that shows the whole code.');
    return result.data;
  } finally {
    image.close();
  }
}

// csc:<cloud_username>:<cloud_password>@<cloud id> -- the phone's provisioning code.
function parseDeviceCode(text) {
  const match = /^csc:([^:@\s]+):([^@\s]+)@\S+$/.exec(String(text).trim());
  if (!match) throw new Error(USE_DEVICE_QR);
  return { cloud_username: match[1], cloud_password: match[2] };
}

// The user's sign-in QR (admin: Users -> Sign-in QR): https://<portal>/?login_token=<code>,
// a 10-minute single-use code for that user, redeemed like the Device QR's.
function userSignInLink(text) {
  const link = parseUrl(text);
  const domain = secureOrigin(link);
  const token = link?.searchParams.get('login_token');
  return domain && token ? { domain, token } : null;
}

async function deviceCode(input, decode) {
  if (typeof input !== 'string') return parseDeviceCode(await decode(input));
  const value = input.trim();
  if (value.startsWith('csc:')) return parseDeviceCode(value);
  const link = parseUrl(value);
  if (!secureOrigin(link) || !DEVICE_QR.test(link.pathname)) throw new Error(USE_DEVICE_QR);
  const res = await fetch(link, { credentials: 'omit', redirect: 'error' });
  if (res.status === 401) throw new Error('This Device QR link has expired. Open the Device QR again and copy a new link.');
  if (!res.ok) throw new Error(`Could not load the Device QR (HTTP ${res.status}).`);
  return parseDeviceCode(await decode(await res.blob()));
}

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function xmlField(xml, tag) {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(String(xml));
  return match ? match[1].trim().replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => XML_ENTITIES[name]) : '';
}

/**
 * The server will not sign this device in: it is not provisioned, its Device QR
 * credentials changed, or the portal refused it. Retrying will not help; any
 * other failure (offline, a 5xx) is worth retrying.
 */
export class SignInRefused extends Error {}

/**
 * Device QR (link, image or csc: text) -> { domain, token, device }:
 *   1. GET voipappz.com/api/acrobits?cloud_username&cloud_password -> the device's SIP account
 *   2. GET voipappz.com/api/acrobits?action=tab -> redirects to <portal>/auth/tab?login_token=...
 * redeemSignInLink then trades the one-time token for a session on that portal.
 *
 * `device` is the Device QR's own code. Like the phone, the extension keeps it:
 * it is the lasting credential, and the worker trades it for a fresh session
 * whenever the server refuses the current one (renew.js), so an agent who
 * signed in once stays signed in until they sign out.
 */
export async function resolveSignInLink(input, { decode = decodeQrImage } = {}) {
  const text = typeof input === 'string' ? input.trim() : String(await decode(input)).trim();
  // A user QR carries no device: nothing to renew with, and none is needed,
  // since the chrome session it gets never expires (voipappz/api#362).
  const user = userSignInLink(text);
  if (user) return { ...user, device: null };
  const device = await deviceCode(text, decode);
  return { ...(await signInLinkFor(device)), device };
}

/** A stored Device QR code -> a one-time { domain, token }. */
export async function signInLinkFor(device) {
  const xml = await request('/api/acrobits', { server: DIRECTORY, params: device, auth: false });
  const account = { domain: xmlField(xml, 'host'), username: xmlField(xml, 'username'), password: xmlField(xml, 'password') };
  if (!account.domain || !account.username || !account.password) throw new SignInRefused('This device is not set up for sign-in.');

  const tab = await fetch(`${DIRECTORY}/api/acrobits?${new URLSearchParams({ action: 'tab', ...account })}`, { credentials: 'omit' });
  const landed = parseUrl(tab.url);
  const domain = secureOrigin(landed);
  const token = landed?.searchParams.get('login_token');
  if (!domain || domain === DIRECTORY || !token) {
    if (tab.ok || [401, 403, 404].includes(tab.status)) {
      throw new SignInRefused(tab.ok ? 'The server did not return a sign-in code.' : `Device sign-in is unavailable (HTTP ${tab.status}).`);
    }
    throw new Error(`Device sign-in is unavailable (HTTP ${tab.status}).`);
  }
  return { domain, token };
}

export async function redeemSignInLink({ domain, token }) {
  const data = await request('/auth/user_qr_login', {
    // client=chrome: the server gives the extension a session that never
    // expires (voipappz/api#362); an older server ignores it.
    method: 'POST', form: { token, client: 'chrome' }, server: domain, auth: false, redirect: 'error',
  });
  if (!data?.token || !data.user?.uuid) throw new Error('The server did not return a user session.');
  return data;
}

function brandingImage(value, server) {
  try {
    const url = new URL(value, server);
    return secureOrigin(url) ? url.href : '';
  } catch {
    return '';
  }
}

export async function loadPortalBranding(server, signal) {
  try {
    const response = await fetch(new URL('/tasks/customer_portal_data', server), {
      credentials: 'omit', redirect: 'error', signal,
    });
    if (!response.ok) return null;
    const data = await response.json();
    const name = typeof data?.logo_title === 'string' ? data.logo_title.trim() : '';
    const color = typeof data?.logo_color === 'string' ? data.logo_color.trim() : '';
    return {
      name,
      color: /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(color) ? color : '',
      logo: typeof data?.logo_url === 'string' && data.logo_url.trim() ? brandingImage(data.logo_url, server) : '',
      icon: typeof data?.logo_icon === 'string' && data.logo_icon.trim() ? brandingImage(data.logo_icon, server) : '',
    };
  } catch {
    return null;
  }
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
