// Upgraded connections over http and https, raw and with the `ws` package, under Node and
// turbo-test.
const test = globalThis.test ?? require('node:test').test;
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { WebSocket, WebSocketServer } = require('ws');

// Generated per run and never stored in the repository.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-ws-upgrade-'));
const file = (name) => path.join(directory, name);
execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-keyout', file('key.pem'), '-out', file('cert.pem')], { stdio: 'ignore' });
const credentials = { key: fs.readFileSync(file('key.pem')), cert: fs.readFileSync(file('cert.pem')) };

const schemes = {
  http: { create: () => http.createServer(), client: http, ws: 'ws' },
  https: { create: () => https.createServer(credentials), client: https, ws: 'wss' },
};
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const closed = (server) => new Promise((resolve) => server.close(resolve));

for (const [name, scheme] of Object.entries(schemes)) {
  test(`a raw upgraded socket echoes and times out over ${name}`, async () => {
    const server = scheme.create();
    server.on('upgrade', (request, socket) => {
      socket.setTimeout(0);
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: raw\r\nConnection: Upgrade\r\n\r\n');
      socket.on('data', (data) => socket.write(data));
      socket.on('end', () => socket.end());
    });
    const port = await listen(server);
    const request = scheme.client.request({ host: '127.0.0.1', port, rejectUnauthorized: false, headers: { Connection: 'Upgrade', Upgrade: 'raw' } });
    const socket = await new Promise((resolve, reject) => {
      request.on('upgrade', (response, upgraded) => resolve(upgraded));
      request.on('error', reject);
      request.end();
    });
    socket.setTimeout(0);
    const echoed = new Promise((resolve) => socket.once('data', (data) => resolve(String(data))));
    socket.write('ping');
    assert.equal(await echoed, 'ping');
    await new Promise((resolve) => socket.setTimeout(30, resolve));
    socket.end();
    await closed(server);
  });

  test(`the ws package opens and echoes over ${scheme.ws}`, async () => {
    const server = scheme.create();
    const sockets = new WebSocketServer({ server });
    sockets.on('connection', (peer) => peer.on('message', (data) => peer.send('echo ' + data)));
    const port = await listen(server);
    const client = new WebSocket(`${scheme.ws}://127.0.0.1:${port}`, { rejectUnauthorized: false });
    await new Promise((resolve, reject) => { client.once('open', resolve); client.once('error', reject); });
    const reply = new Promise((resolve) => client.once('message', (data) => resolve(String(data))));
    client.send('hello');
    assert.equal(await reply, 'echo hello');
    await new Promise((resolve) => { client.once('close', resolve); client.close(); });
    sockets.close();
    await closed(server);
  });
}

test('node:http exports the WebSocket globals', async () => {
  const exported = await import('node:http');
  for (const name of ['WebSocket', 'CloseEvent', 'MessageEvent']) {
    assert.equal(exported[name].name, name);
    // Node 22 has no CloseEvent global
    if (globalThis[name]) assert.equal(exported[name], globalThis[name], name);
  }
});
