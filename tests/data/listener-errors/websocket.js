// @vitest-environment jsdom
import { test } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';

const fail = () => { throw new Error('reported: websocket message'); };

test('reports what a WebSocket onmessage throws', async () => {
  const server = http.createServer();
  server.on('upgrade', (request, socket) => {
    const accept = crypto.createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    socket.write(Buffer.from([0x81, 2, 0x68, 0x69]));
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const client = new WebSocket('ws://127.0.0.1:' + server.address().port);
  await new Promise((resolve) => { client.onmessage = () => { resolve(); fail(); }; });
  client.close();
  server.close();
});
