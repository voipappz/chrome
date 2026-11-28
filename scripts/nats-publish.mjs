import WebSocket from 'ws';

export function publishNats({ server, subject, message }) {
  const auth = process.env.NATS_TOKEN ? { auth_token: process.env.NATS_TOKEN }
    : process.env.NATS_USER ? { user: process.env.NATS_USER, pass: process.env.NATS_PASSWORD || '' } : {};
  const body = JSON.stringify(message);

  return new Promise((resolve, reject) => {
    const socket = new WebSocket(server);
    const timeout = setTimeout(() => finish(new Error('NATS publish acknowledgment timed out')), 15_000);
    let sent = false;

    function finish(error) {
      clearTimeout(timeout);
      socket.terminate();
      if (error) reject(error);
      else resolve();
    }

    socket.on('error', finish);
    socket.on('close', () => {
      clearTimeout(timeout);
      reject(new Error('NATS WebSocket closed before acknowledgment'));
    });
    socket.on('message', (data) => {
      for (const line of String(data).split('\r\n')) {
        if (line.startsWith('-ERR')) {
          finish(new Error(line));
          return;
        }
        if (line.startsWith('INFO ') && !sent) {
          sent = true;
          const connect = JSON.stringify({ verbose: false, protocol: 1, ...auth });
          socket.send(`CONNECT ${connect}\r\nPUB ${subject} ${Buffer.byteLength(body)}\r\n${body}\r\nPING\r\n`);
        } else if (line === 'PING') {
          socket.send('PONG\r\n');
        } else if (line === 'PONG' && sent) {
          finish();
          return;
        }
      }
    });
  });
}
