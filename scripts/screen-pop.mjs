// Send one screen pop to an agent through NATS, the way the platform does:
// a {"action":"tab:new","url":...} message on notifications:<user_uuid>. The
// node relays that subject straight into the agent's cable Notifications
// stream (va-crystal va-shared/src/cable_nats_backend.cr), and the extension
// opens the tab.
//
//   NATS_USER=... NATS_PASSWORD=... node scripts/screen-pop.mjs <user_uuid> [url]
//   NATS_TOKEN=...                  node scripts/screen-pop.mjs <user_uuid> [url]
//
// NATS_URL defaults to the build customer's wss://<host>/nats (EXT_CUSTOMER). An agent's own login
// token is NOT a NATS credential (the server answers Authorization Violation):
// this needs a NATS user allowed to publish on notifications:*. Plain NATS
// protocol over a WebSocket, so no NATS library is needed.
import { CONFIG } from '../src/config.js';
import { publishNats } from './nats-publish.mjs';

const [uuid, url = 'https://example.com/?screen-pop-test'] = process.argv.slice(2);
if (!uuid) { console.error('usage: node scripts/screen-pop.mjs <user_uuid> [url]'); process.exit(2); }
const server = process.env.NATS_URL || `wss://${new URL(CONFIG.API_ENDPOINT).host}/nats`;
const subject = `notifications:${uuid}`;
await publishNats({ server, subject, message: { action: 'tab:new', url } });
console.log(`Published tab:new on ${subject}`);
