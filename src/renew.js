import { ApiError, SignInRefused, redeemSignInLink, signInLinkFor } from './api.js';

/**
 * Staying signed in. A user session lasts the customer's
 * `login_session_hours` (8 by default, never more than a day). An open socket
 * outlives it, but the first reconnect after that (a laptop that slept, a
 * Wi-Fi drop, a browser restart) is refused, and until 2026-12 the extension
 * then signed the agent out without a word: tabs were published for agents
 * nobody was listening for.
 *
 * Now the worker keeps the Device QR code from the sign-in and trades it for a
 * new session, exactly as the first sign-in did, whenever the server refuses
 * the current token. The agent signs in once and stays signed in until they
 * press sign out, or until the device itself stops working (deleted, its
 * credentials changed): that, and only that, sends them back to the sign-in
 * page.
 *
 * `api` is injectable for the tests.
 */
export async function renewSession(device, api = { signInLinkFor, redeemSignInLink }) {
  if (!device?.cloud_username || !device?.cloud_password) throw new SignInRefused('No Device QR to sign in with.');
  const link = await api.signInLinkFor(device);
  const data = await api.redeemSignInLink(link);
  return { token: data.token, user: data.user, domain: link.domain };
}

/** True when signing in again will not work; false when it is worth retrying. */
export function deviceRefused(err) {
  return err instanceof SignInRefused || (err instanceof ApiError && [401, 403, 404].includes(err.status));
}

/** Only the two fields the Device QR carries, or null. */
export function deviceOf(value) {
  const u = value?.cloud_username;
  const p = value?.cloud_password;
  return typeof u === 'string' && u && typeof p === 'string' && p ? { cloud_username: u, cloud_password: p } : null;
}
