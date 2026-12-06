import { describe, expect, it } from 'vitest';
import { SESSION_KEY, clearSession, loadSession, saveSession } from './sessionStore.js';

// A chrome.storage area with the same promise API.
function fakeArea(initial = {}) {
  const data = { ...initial };
  return {
    data,
    get: async (key) => (key in data ? { [key]: data[key] } : {}),
    set: async (obj) => { Object.assign(data, obj); },
    remove: async (key) => { delete data[key]; },
  };
}

const session = { user_uuid: 'u1', token: 't1', cable: 'wss://switch.example/cable' };

describe('sessionStore', () => {
  it('saves and loads the session', async () => {
    const area = fakeArea();
    await saveSession(area, session);
    expect(await loadSession(area)).toEqual(session);
  });

  it('keeps only what the worker needs', async () => {
    const area = fakeArea();
    await saveSession(area, { ...session, password: 'never' });
    expect(area.data[SESSION_KEY]).toEqual(session);
  });

  it('does not save an incomplete session', async () => {
    const area = fakeArea();
    await saveSession(area, { user_uuid: 'u1', token: '', cable: 'wss://x/cable' });
    expect(area.data[SESSION_KEY]).toBeUndefined();
  });

  it('loads nothing when nothing was stored, or it is incomplete or malformed', async () => {
    expect(await loadSession(fakeArea())).toBeNull();
    expect(await loadSession(fakeArea({ [SESSION_KEY]: { user_uuid: 'u1' } }))).toBeNull();
    expect(await loadSession(fakeArea({ [SESSION_KEY]: 'garbage' }))).toBeNull();
  });

  it('keeps the Device QR the worker signs back in with', async () => {
    const area = fakeArea();
    const device = { cloud_username: 'cu', cloud_password: 'cp' };
    await saveSession(area, { ...session, device: { ...device, extra: 'no' } });
    expect(await loadSession(area)).toEqual({ ...session, device });
  });

  it('keeps the stored Device QR when the popup re-sends the session without it', async () => {
    const device = { cloud_username: 'cu', cloud_password: 'cp' };
    const area = fakeArea({ [SESSION_KEY]: { ...session, device } });
    await saveSession(area, { ...session, token: 't2' });
    expect(await loadSession(area)).toEqual({ ...session, token: 't2', device });
  });

  it("does not hand one user's Device QR to another", async () => {
    const device = { cloud_username: 'cu', cloud_password: 'cp' };
    const area = fakeArea({ [SESSION_KEY]: { ...session, device } });
    await saveSession(area, { ...session, user_uuid: 'u2' });
    expect((await loadSession(area)).device).toBeUndefined();
  });

  it('clears it', async () => {
    const area = fakeArea({ [SESSION_KEY]: session });
    await clearSession(area);
    expect(await loadSession(area)).toBeNull();
  });

  it('is a no-op without a storage area (the popup shim, tests)', async () => {
    await expect(saveSession(undefined, session)).resolves.toBeUndefined();
    expect(await loadSession(undefined)).toBeNull();
    await expect(clearSession(undefined)).resolves.toBeUndefined();
  });
});
