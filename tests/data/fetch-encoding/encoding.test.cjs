// What fetch does with content codings in Node 24. The same file runs in Node and in turbo-test.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const http = require('node:http');
const zlib = require('node:zlib');
const { Transform } = require('node:stream');

const text = 'one line of a made-up file\n'.repeat(800);
const mixed = Buffer.from(Array.from({ length: 9000 }, (_, i) => ((i * i * 31 + (i >> 3) * 7) & 63) | 32));
const { gzipSync, deflateSync, deflateRawSync, brotliCompressSync, zstdCompressSync } = zlib;
const packers = { gzip: gzipSync, 'x-gzip': gzipSync, deflate: deflateSync, br: brotliCompressSync, zstd: zstdCompressSync };
const packed = (codings, data = text) => codings.reduce((bytes, coding) => packers[coding](bytes), data);

// Serves `answer(request, response)` to `run(base)`.
async function serve(answer, run) {
  const server = http.createServer(answer);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try { await run(`http://127.0.0.1:${server.address().port}/`); }
  finally { server.closeAllConnections(); server.close(); }
}
// The bodies of `answers` ([coding, bytes, status]) under their index.
const serveBodies = (answers, run) => serve((request, response) => {
  const [coding, bytes, status = 200] = answers[Number(request.url.slice(1))];
  response.writeHead(status, { 'content-encoding': coding, 'content-length': bytes.length });
  response.end(request.method === 'HEAD' ? undefined : bytes);
}, run);
const terminated = (code) => (error) => {
  assert.deepStrictEqual([error.constructor, error.message, error.cause.code], [TypeError, 'terminated', code]);
  return true;
};

test('every coding is decoded, and the headers stay', async () => {
  const answers = [
    ...Object.keys(packers).map((coding) => [coding, packed([coding])]),
    ['deflate', deflateRawSync(text)],
    ['GZip', packed(['gzip'])],
    ['gzip, br', packed(['gzip', 'br'])],
    ['deflate , gzip,zstd', packed(['deflate', 'gzip', 'zstd'])],
    ['gzip,gzip,gzip,gzip,gzip', packed(Array(5).fill('gzip'))],
    [['gzip', 'br'], packed(['gzip', 'br'])],
    ['gzip', packed(['gzip']), 404],
  ];
  await serveBodies(answers, async (base) => {
    for (const [index, [coding, bytes, status = 200]] of answers.entries()) {
      const response = await fetch(base + index);
      assert.strictEqual(response.status, status);
      assert.strictEqual(response.headers.get('content-encoding'), [coding].flat().join(', '));
      assert.strictEqual(response.headers.get('content-length'), String(bytes.length));
      assert.strictEqual(await response.text(), text, `coding ${coding}`);
    }
  });
});

test('an unknown coding leaves the body as it was sent, and six are too many', async () => {
  const bytes = packed(['gzip']);
  const names = ['identity', 'made-up', 'made-up, gzip', 'gzip, identity', 'gzip,', ''];
  await serveBodies([...names, Array(6).fill('gzip').join()].map((name) => [name, bytes]), async (base) => {
    for (const index of names.keys()) {
      const body = await (await fetch(base + index)).arrayBuffer();
      assert.ok(bytes.equals(Buffer.from(body)), names[index]);
    }
    await assert.rejects(fetch(base + names.length), (error) => {
      assert.deepStrictEqual([error.constructor, error.message], [TypeError, 'fetch failed']);
      assert.strictEqual(error.cause.message, 'too many content-encodings in response: 6, maximum allowed is 5');
      return true;
    });
  });
});

test('the request says which codings it takes', async () => {
  await serve((request, response) => response.end(String(request.headers['accept-encoding'])), async (base) => {
    const sent = async (headers) => (await fetch(base, { headers })).text();
    assert.strictEqual(await sent({}), 'gzip, deflate');
    assert.strictEqual(await sent({ 'Accept-Encoding': 'br' }), 'br');
    assert.strictEqual(await sent({ 'accept-encoding': '' }), '');
    assert.strictEqual(await sent({ Range: 'bytes=0-1' }), 'identity');
    assert.strictEqual(await sent({ range: 'bytes=0-1', 'accept-encoding': 'gzip' }), 'gzip, identity');
  });
});

test('no body, an empty body and an empty text', async () => {
  const none = Buffer.alloc(0);
  const codings = ['gzip', 'deflate', 'br'];
  await serveBodies([...codings.map((coding) => [coding, none]), ...codings.map((coding) => [coding, packers[coding]('')]),
    ['gzip', none, 204], ['gzip', none, 304], ['gzip', packed(['gzip'])]], async (base) => {
    for (let index = 0; index < 6; index++) {
      const response = await fetch(base + index);
      assert.notStrictEqual(response.body, null);
      assert.strictEqual(await response.text(), '');
    }
    for (const [index, init] of [[6], [7], [8, { method: 'HEAD' }]]) {
      const response = await fetch(base + index, init);
      assert.deepStrictEqual([response.body, response.headers.get('content-encoding'), await response.text()], [null, 'gzip', '']);
    }
  });
});

test('a corrupt body fails its read, not the fetch', async () => {
  const badSum = gzipSync(text);
  badSum[badSum.length - 6] ^= 1;
  const answers = [
    ['gzip', Buffer.from(text), 'Z_DATA_ERROR'], ['gzip', badSum, 'Z_DATA_ERROR'], ['deflate', Buffer.from(text), 'Z_DATA_ERROR'],
    ['br', Buffer.from('z'.repeat(22)), 'ERR__ERROR_FORMAT_RESERVED'], ['zstd', Buffer.from(text), 'ZSTD_error_prefix_unknown'],
    ['zstd', zstdCompressSync(mixed).subarray(0, 60), 'Z_BUF_ERROR'], ['gzip', Buffer.concat([gzipSync(text), Buffer.from('junk')]), 'Z_DATA_ERROR'],
    ['gzip, br', brotliCompressSync(text), 'Z_DATA_ERROR'], ['gzip, br', gzipSync(text), 'ERR__ERROR_FORMAT_CL_SPACE'],
  ];
  await serveBodies(answers.map(([coding, bytes]) => [coding, bytes]), async (base) => {
    for (const [index, [, , code]] of answers.entries()) {
      for (const read of ['text', 'json', 'arrayBuffer', 'blob']) {
        const response = await fetch(base + index);
        assert.strictEqual(response.status, 200);
        await assert.rejects(response[read](), terminated(code), `${index} ${read}`);
        assert.strictEqual(response.bodyUsed, true);
      }
    }
  });
});

test('cut data gives what it holds, and what follows the end is as in Node', async () => {
  const cut = (pack) => pack(mixed).subarray(0, -1);
  const twice = text + text;
  const junk = Buffer.from('junk');
  const cases = [
    ['gzip', cut(gzipSync), String(mixed)], ['deflate', cut(deflateSync), String(mixed)], ['deflate', cut(deflateRawSync), String(mixed)],
    ['gzip', gzipSync(text).subarray(0, 1), ''],
    ['gzip', Buffer.concat([gzipSync(text), gzipSync(text)]), twice], ['zstd', Buffer.concat([zstdCompressSync(text), zstdCompressSync(text)]), twice],
    ['gzip', Buffer.concat([gzipSync(text), Buffer.alloc(20)]), text],
    ['deflate', Buffer.concat([deflateSync(text), junk]), text], ['br', Buffer.concat([brotliCompressSync(text), junk]), text],
  ];
  await serveBodies(cases.map(([coding, bytes]) => [coding, bytes]), async (base) => {
    for (const [index, [coding, , expected]] of cases.entries()) assert.strictEqual(await (await fetch(base + index)).text(), expected, `${index} ${coding}`);
  });
});

test('a body in small pieces, and a connection that breaks', async () => {
  await serve(async (request, response) => {
    const coding = request.url.split('/')[1];
    const bytes = packed([coding]);
    response.setHeader('content-encoding', coding);
    if (request.url.endsWith('/broken')) response.setHeader('content-length', bytes.length + 9);
    for (let at = 0; at < bytes.length; at += 5) {
      response.write(bytes.subarray(at, at + 5));
      await new Promise((resolve) => setImmediate(resolve));
    }
    if (request.url.endsWith('/broken')) setTimeout(() => response.socket.destroy(), 20);
    else response.end();
  }, async (base) => {
    for (const coding of Object.keys(packers)) {
      assert.strictEqual(await (await fetch(base + coding)).text(), text, coding);
      await assert.rejects((await fetch(`${base}${coding}/broken`)).text(), { name: 'TypeError', message: 'terminated' });
    }
  });
});

test('both sides of a clone are decoded', async () => {
  await serveBodies([['br', packed(['br'])], ['gzip', Buffer.from(text)]], async (base) => {
    const response = await fetch(base + 0);
    const clone = response.clone();
    assert.deepStrictEqual(await Promise.all([response.text(), clone.text()]), [text, text]);
    const broken = await fetch(base + 1);
    const copy = broken.clone();
    await Promise.all([broken, copy].map((side) => assert.rejects(side.text(), terminated('Z_DATA_ERROR'))));
  });
});

test('redirects: a body behind one is decoded, and one handed back is too', async () => {
  await serve((request, response) => {
    if (request.url === '/') response.writeHead(302, { location: '/end', 'content-encoding': 'gzip' });
    else response.setHeader('content-encoding', 'br');
    response.end(request.url === '/' ? gzipSync('moved') : brotliCompressSync(text));
  }, async (base) => {
    assert.strictEqual(await (await fetch(base)).text(), text);
    const manual = await fetch(base, { redirect: 'manual' });
    assert.deepStrictEqual([manual.status, await manual.text()], [302, 'moved']);
  });
});

// A response of 1 MiB of zeros under `coding`, whose end never comes: `closed` resolves when the
// client drops the connection.
const makers = { gzip: 'createGzip', br: 'createBrotliCompress', zstd: 'createZstdCompress' };
async function serveUnfinished(coding, run) {
  const packer = zlib[makers[coding]]();
  let drop;
  const closed = new Promise((resolve) => { drop = resolve; });
  await serve((request, response) => {
    response.on('close', drop);
    response.setHeader('content-encoding', coding);
    packer.on('data', (chunk) => response.write(chunk));
    packer.write(Buffer.alloc(1 << 20));
    packer.flush();
  }, (base) => run(base, closed));
  packer.destroy();
}
test('an abort in the middle of a body reaches the reader and the server', async () => {
  for (const coding of ['gzip', 'br', 'zstd']) {
    await serveUnfinished(coding, async (base, closed) => {
      const controller = new AbortController();
      const reader = (await fetch(base, { signal: controller.signal })).body.getReader();
      assert.ok((await reader.read()).value.length > 0);
      const reason = new Error('enough');
      controller.abort(reason);
      await assert.rejects(async () => { while (!(await reader.read()).done); }, (error) => error === reason);
      await closed;
    });
  }
});
test('a cancel in the middle of a body drops the connection', async () => {
  await serveUnfinished('gzip', async (base, closed) => {
    const reader = (await fetch(base)).body.getReader();
    await reader.read();
    await reader.cancel();
    assert.strictEqual((await reader.read()).done, true);
    await closed;
  });
});

test('a slow reader keeps a large output from being decoded ahead', async () => {
  const size = 300 << 20;
  const zeros = Buffer.alloc(1 << 20);
  for (const [coding, packer] of [['gzip', zlib.createGzip({ level: 1 })], ['br', zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 1 } })]]) {
    const chunks = [];
    packer.on('data', (chunk) => chunks.push(chunk));
    for (let at = 0; at < size; at += zeros.length) await new Promise((resolve) => packer.write(zeros, resolve));
    await new Promise((resolve) => { packer.on('end', resolve); packer.end(); });
    await serveBodies([[coding, Buffer.concat(chunks)]], async (base) => {
      const before = process.memoryUsage().rss;
      const reader = (await fetch(base + 0)).body.getReader();
      let read = 0;
      for (let turn = 0; turn < 5; turn++) {
        read += (await reader.read()).value.length;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      const grown = process.memoryUsage().rss - before;
      assert.ok(grown < 100 << 20, `${coding}: ${grown >> 20} MiB after ${read} bytes`);
      await reader.cancel();
    });
  }
});

test('node:http gives the bytes of the body as they are', async () => {
  const bytes = packed(['gzip']);
  let asked;
  await serve((request, response) => {
    asked = request.headers['accept-encoding'];
    response.setHeader('content-encoding', 'gzip');
    response.end(bytes);
  }, async (base) => {
    const response = await new Promise((resolve, reject) => http.get(base, resolve).on('error', reject));
    const chunks = [];
    for await (const chunk of response) chunks.push(chunk);
    assert.strictEqual(response.headers['content-encoding'], 'gzip');
    assert.ok(Buffer.concat(chunks).equals(bytes));
    assert.strictEqual(asked, undefined);
  });
});

const invalid = (message) => ({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message });
test('zlib names the input type it refuses', () => {
  const received = [[undefined, 'undefined'], [null, 'null'], [1, 'type number (1)'], [{}, 'an instance of Object'], [[], 'an instance of Array']];
  for (const [value, name] of received) {
    for (const call of ['gzipSync', 'inflateSync', 'brotliCompressSync', 'zstdDecompressSync']) {
      assert.throws(() => zlib[call](value), invalid(`The "buffer" argument must be of type string or an instance of Buffer, TypedArray, DataView, or ArrayBuffer. Received ${name}`));
    }
  }
  assert.throws(() => zlib.gzip(1, () => {}), invalid('The "chunk" argument must be of type string or an instance of Buffer, TypedArray, or DataView. Received type number (1)'));
  assert.throws(() => zlib.gzip('a'), invalid('The "callback" argument must be of type function. Received undefined'));
  assert.throws(() => zlib.gzip('a', {}, 1), invalid('The "callback" argument must be of type function. Received type number (1)'));
});
test('the callback helpers take an ArrayBuffer, any view, and nothing for an empty input', async () => {
  const run = (call, input) => new Promise((resolve, reject) => zlib[call](input, (error, result) => (error ? reject(error) : resolve(result))));
  assert.strictEqual(String(await run('gunzip', await run('gzip', new Uint8Array([97, 98]).buffer))), 'ab');
  assert.strictEqual((await run('gunzip', await run('gzip', new Float64Array(2)))).length, 16);
  assert.strictEqual((await run('gunzip', await run('gzip', undefined))).length, 0);
});

test('Brotli and Zstandard take flush options', async () => {
  const collect = async (stream, pieces) => {
    const chunks = [];
    stream.on('data', (chunk) => chunks.push(chunk));
    for (const piece of pieces) {
      const before = chunks.length;
      await new Promise((resolve) => stream.write(piece, resolve));
      chunks.flushed = (chunks.flushed ?? true) && chunks.length > before;
    }
    await new Promise((resolve, reject) => { stream.on('end', resolve); stream.on('error', reject); stream.end(); });
    return chunks;
  };
  for (const [pack, unpack, most] of [['BrotliCompress', 'brotliDecompressSync', 3], ['ZstdCompress', 'zstdDecompressSync', 2]]) {
    const chunks = await collect(new zlib[pack]({ flush: 1 }), ['first ', 'second']);
    assert.strictEqual(chunks.flushed, true, pack);
    assert.strictEqual(String(zlib[unpack](Buffer.concat(chunks))), 'first second');
    for (const name of ['flush', 'finishFlush']) {
      assert.throws(() => new zlib[pack]({ [name]: 9 }), { code: 'ERR_OUT_OF_RANGE', message: `The value of "options.${name}" is out of range. It must be >= 0 and <= ${most}. Received 9` });
      assert.throws(() => new zlib[pack]({ [name]: 'a' }), { code: 'ERR_INVALID_ARG_TYPE' });
    }
  }
  const cut = zstdCompressSync(text).subarray(0, -1);
  assert.throws(() => zlib.zstdDecompressSync(cut), { code: 'Z_BUF_ERROR' });
  zlib.zstdDecompressSync(cut, { finishFlush: 1 });
  zlib.brotliDecompressSync(brotliCompressSync(mixed).subarray(0, -1), { finishFlush: 1 });
});

const eventsOf = async (stream, input) => {
  const events = [];
  for (const name of ['prefinish', 'finish', 'end', 'close']) stream.on(name, () => events.push(name));
  stream.resume();
  stream.end(input);
  await new Promise((resolve) => stream.on('close', resolve));
  return events;
};
test('a zlib stream is finished before it ends', async () => {
  for (const [make, input] of [['createGzip', text], ['createGunzip', gzipSync(text)], ['createBrotliDecompress', brotliCompressSync(text)], ['createZstdDecompress', zstdCompressSync(text)]]) {
    assert.deepStrictEqual(await eventsOf(zlib[make](), input), ['prefinish', 'finish', 'end', 'close'], make);
  }
  const plain = () => ({ transform(chunk, encoding, callback) { callback(null, chunk); } });
  assert.deepStrictEqual(await eventsOf(new Transform(plain()), text), ['prefinish', 'end', 'finish', 'close']);
  const calls = [];
  const both = { ...plain(), final(callback) { calls.push('final'); callback(); }, flush(callback) { calls.push('flush'); callback(); } };
  await eventsOf(new Transform(both), text);
  assert.deepStrictEqual(calls, ['final', 'flush']);
});
