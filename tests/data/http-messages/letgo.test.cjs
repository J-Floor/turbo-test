const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const http = require('node:http');
const stream = require('node:stream');
const { pipeline } = require('node:stream/promises');

const BODY = 'a'.repeat(1 << 21);
// Each stops reading before the body is over; a server can still answer then.
const STOPS = {
  'a loop that is left': async (request) => { for await (const chunk of request) if (chunk.length) break; },
  'a pipeline that fails': (request) => pipeline(request, new stream.Writable({ write(chunk, encoding, callback) { callback(new Error('full')); } })).catch(() => {}),
  'stream.destroy': async (request) => { await new Promise((resolve) => { request.once('data', resolve); }); stream.destroy(request); },
};

for (const [name, stop] of Object.entries(STOPS)) {
  test(`${name} leaves the connection to the answer`, async () => {
    const server = http.createServer(async (request, response) => {
      await stop(request);
      assert.deepEqual([request.destroyed, request.socket], [true, null]);
      response.writeHead(413, { connection: 'close' });
      response.end('too large');
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    for (const headers of [{ 'content-length': BODY.length }, { 'transfer-encoding': 'chunked' }]) {
      const answer = await new Promise((resolve, reject) => {
        const request = http.request({ port: server.address().port, method: 'POST', headers }, (response) => {
          let text = '';
          const done = () => resolve([response.statusCode, text]);
          response.on('data', (chunk) => { text += chunk; }).on('end', done).on('error', done);
        });
        request.on('error', (error) => { if (!['EPIPE', 'ECONNRESET'].includes(error.code)) reject(error); });
        request.on('socket', (socket) => { socket.on('error', () => {}); });
        request.end(BODY);
      });
      assert.deepEqual(answer, [413, 'too large']);
    }
    server.closeAllConnections();
    server.close();
  });
}
