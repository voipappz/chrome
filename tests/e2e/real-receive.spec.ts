import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import { publishNats } from '../../scripts/nats-publish.mjs';

const extension = resolve(import.meta.dirname, '../../dist');

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} for the queue screen-pop test`);
  return value;
}

test.describe.configure({ retries: 0 });

test('answering the configured queue opens a tab for the signed-in agent', async () => {
  test.skip(process.env.TEST_RECEIVE !== '1', 'set TEST_RECEIVE=1 with a configured test queue');
  test.setTimeout(150_000);

  const domain = required('TEST_DOMAIN');
  const username = required('TEST_USERNAME');
  const password = required('TEST_PASSWORD');
  const expectedUrl = new URL(required('TEST_SCREEN_POP_URL')).href;
  const server = process.env.TEST_NATS_URL;
  const queue = server ? required('TEST_QUEUE_UUID') : '';
  const environment = server ? required('TEST_ENVIRONMENT_UUID') : '';
  const node = server ? required('TEST_NODE_UUID') : '';
  const readyFile = server ? '' : required('SCREEN_POP_READY_FILE');
  const dir = mkdtempSync(resolve(tmpdir(), 'pw-queue-screen-pop-'));

  try {
    const context = await chromium.launchPersistentContext(dir, {
      headless: false,
      args: ['--headless=new', '--no-sandbox', `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`],
    });
    try {
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 15_000 });
      const id = new URL(worker.url()).host;
      const popup = await context.newPage();
      await popup.goto(`chrome-extension://${id}/index.html#/login`);
      await popup.evaluate(({ domain, cable }) => {
        localStorage.setItem('_domain', domain);
        if (cable) localStorage.setItem('_cable', cable);
      }, { domain, cable: process.env.TEST_CABLE_URL });
      await popup.locator('input[name="username"]').fill(username);
      await popup.locator('input[name="password"]').fill(password);
      await popup.getByRole('button', { name: /^sign in$/i }).click();
      await expect(popup).toHaveURL(/#\/main/, { timeout: 20_000 });
      await expect(popup.getByTestId('conn-dot')).toHaveAttribute('data-state', 'on', { timeout: 30_000 });

      const user = await popup.evaluate(() => localStorage.getItem('_id'));
      if (!user) throw new Error('The agent login returned no user UUID');
      const existingPages = new Set(context.pages());
      await context.route((url) => url.href === expectedUrl, (route) => route.fulfill({ body: 'Screen-pop test' }));
      if (server) {
        const call = randomUUID();
        // SessionCallCenter#event_record_json publishes user.answer to call_events.
        await publishNats({
          server,
          subject: 'call_events',
          message: {
            type: 'call',
            type_uuid: call,
            action: 'user.answer',
            created_at: String(Math.floor(Date.now() / 1000)),
            occurred_at: new Date().toISOString(),
            call_uuid: call,
            environment_uuid: environment,
            node_uuid: node,
            user_uuid: user,
            metadata: { call_uuid: call, environment_uuid: environment, queue_name: queue, user_uuid: user },
          },
        });
      } else {
        writeFileSync(readyFile, `${user}\n`, { mode: 0o600, flag: 'wx' });
        console.log('Chrome is ready. Answer a call to the configured test queue as this agent.');
      }

      await expect.poll(
        () => context.pages().filter((page) => !existingPages.has(page)).map((page) => page.url()),
        { timeout: server ? 20_000 : 75_000, message: 'The queue answer did not open the configured URL' },
      ).toContain(expectedUrl);
    } finally {
      await context.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
