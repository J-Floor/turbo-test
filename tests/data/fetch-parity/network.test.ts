import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import http from 'node:http';
import net from 'node:net';
let server: http.Server;
let base = '';
let other = '';
const to = (code: number, target: string) => `/r/${code}/${encodeURIComponent(target)}`;
beforeAll(async () => {
  server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const path = request.url!.split('#')[0];
      if (path.startsWith('/r/')) {
        const [, , code, target] = path.split('/');
        response.statusCode = Number(code);
        response.setHeader('location', decodeURIComponent(target));
        response.end('moved');
        return;
      }
      if (path === '/loop') { response.statusCode = 302; response.setHeader('location', '/loop'); response.end(); return; }
      if (path === '/cookies') { response.setHeader('set-cookie', ['a=1', 'b=2']); response.setHeader('x-multi', 'q'); response.end('h'); return; }
      if (path === '/missing') { response.statusCode = 404; response.statusMessage = 'Nope'; response.end('nope'); return; }
      if (path === '/multipart-echo') { response.setHeader('x-content-type', String(request.headers['content-type'])); response.setHeader('content-type', String(request.headers['content-type'])); }
      else for (const name of ['content-type', 'authorization', 'cookie']) response.setHeader('x-' + name, String(request.headers[name]));
      response.setHeader('x-method', request.method!);
      response.end(Buffer.concat(chunks));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  base = `http://127.0.0.1:${port}`;
  other = `http://localhost:${port}`;
});
afterAll(() => { (server as any).closeAllConnections?.(); server.close(); });
const streamOf = (text: string) => new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(text)); controller.close(); } });
it('follows redirects with the method and body rules of the standard', async () => {
  const followed = await fetch(base + to(301, '/echo'));
  expect([followed.status, followed.redirected, followed.type, followed.url, followed.ok]).toEqual([200, true, 'basic', base + '/echo', true]);
  for (const [code, method, body] of [[301, 'GET', ''], [302, 'GET', ''], [303, 'GET', ''], [307, 'POST', 'payload'], [308, 'POST', 'payload']] as const) {
    const response = await fetch(base + to(code, '/echo'), { method: 'POST', body: 'payload', headers: { 'content-type': 'text/x' } });
    expect([code, response.headers.get('x-method'), await response.text(), response.headers.get('x-content-type')]).toEqual([code, method, body, body ? 'text/x' : 'undefined']);
  }
  expect((await fetch(base + to(303, '/echo'), { method: 'PUT', body: 'p' })).headers.get('x-method')).toBe('GET');
  expect((await fetch(base + to(301, '/echo'), { method: 'PUT', body: 'p' })).headers.get('x-method')).toBe('PUT');
  expect((await fetch(base + to(302, '/echo'), { method: 'HEAD' })).headers.get('x-method')).toBe('HEAD');
  const chain = await fetch(base + to(301, to(302, to(307, '/echo'))));
  expect([chain.status, chain.redirected, chain.url]).toEqual([200, true, base + '/echo']);
  expect((await fetch(base + to(302, '/echo#frag') + '#orig')).url).toBe(base + '/echo');
  expect((await fetch(base + '/echo#frag')).url).toBe(base + '/echo');
  expect((await fetch(base + '/echo')).redirected).toBe(false);
});
it('hands a redirect back in manual mode, refuses it in error mode and stops loops', async () => {
  const manual = await fetch(base + to(302, '/echo'), { redirect: 'manual' });
  expect([manual.status, manual.type, manual.headers.get('location'), manual.redirected, manual.url, await manual.text()]).toEqual([302, 'basic', '/echo', false, base + to(302, '/echo'), 'moved']);
  const error = await fetch(base + to(302, '/echo'), { redirect: 'error' }).catch((reason) => reason);
  expect([error.name, error.message, error.cause instanceof Error]).toEqual(['TypeError', 'fetch failed', true]);
  const loop = await fetch(base + '/loop').catch((reason) => reason);
  expect([loop.name, loop.message, loop.cause.message]).toEqual(['TypeError', 'fetch failed', 'redirect count exceeded']);
  const badTarget = await fetch(base + to(302, 'ftp://example.com/')).catch((reason) => reason);
  expect(badTarget.message).toBe('fetch failed');
  const stream = await fetch(base + to(307, '/echo'), { method: 'POST', body: streamOf('s'), duplex: 'half' } as never).catch((reason) => reason);
  expect([stream.name, stream.message]).toEqual(['TypeError', 'fetch failed']);
});
it('keeps credentials inside their origin', async () => {
  const headers = { authorization: 'Bearer x', cookie: 'a=1' };
  const same = await fetch(base + to(302, '/echo'), { headers });
  expect([same.headers.get('x-authorization'), same.headers.get('x-cookie')]).toEqual(['Bearer x', 'a=1']);
  const cross = await fetch(base + to(302, other + '/echo'), { headers });
  expect([cross.headers.get('x-authorization'), cross.headers.get('x-cookie')]).toEqual(['undefined', 'undefined']);
});
it('sends the content type a body implies', async () => {
  const sent = async (body: BodyInit, headers?: HeadersInit) => (await fetch(base + '/echo', { method: 'POST', body, headers })).headers.get('x-content-type');
  expect(await sent('x')).toBe('text/plain;charset=UTF-8');
  expect(await sent(new URLSearchParams({ a: '1' }))).toBe('application/x-www-form-urlencoded;charset=UTF-8');
  expect(await sent(new Blob(['x'], { type: 'x/y' }))).toBe('x/y');
  expect(await sent(new Uint8Array([1]))).toBe('undefined');
  expect(await sent('x', { 'Content-Type': 'my/type' })).toBe('my/type');
  const form = new FormData();
  form.append('k', 'v');
  form.append('f', new Blob(['zz'], { type: 'a/b' }), 'f.txt');
  const response = await fetch(base + '/multipart-echo', { method: 'POST', body: form });
  expect(response.headers.get('x-content-type')).toMatch(/^multipart\/form-data; boundary=----formdata-undici-0\d{11}$/);
  const parsed = await response.formData();
  expect([...parsed.keys()]).toEqual(['k', 'f']);
  expect(await (parsed.get('f') as File).text()).toBe('zz');
});
it('fetches a Request, whose own settings and body are used', async () => {
  const request = new Request(base + '/echo', { method: 'PUT', body: 'req!', headers: { a: 'b' } });
  const response = await fetch(request);
  expect([response.headers.get('x-method'), await response.text(), request.bodyUsed]).toEqual(['PUT', 'req!', true]);
  const overridden = await fetch(new Request(base + '/echo', { method: 'PUT', body: 'old' }), { method: 'POST', body: 'new' });
  expect([overridden.headers.get('x-method'), await overridden.text()]).toEqual(['POST', 'new']);
});
it('refuses what Node refuses before any request is made', async () => {
  await expect(fetch(base + '/echo', { body: 'x' })).rejects.toThrow('GET/HEAD');
  await expect(fetch(base + '/echo', { method: 'HEAD', body: 'x' })).rejects.toThrow(TypeError);
  await expect(fetch('/echo')).rejects.toThrow('Failed to parse URL');
  await expect(fetch(base + '/echo', { method: 'a b' })).rejects.toThrow(TypeError);
  await expect(fetch(base + '/echo', { headers: { 'a b': '1' } })).rejects.toThrow(TypeError);
  const controller = new AbortController();
  controller.abort(new Error('mine'));
  await expect(fetch(base + '/echo', { signal: controller.signal })).rejects.toThrow('mine');
  const request = new Request(base + '/echo', { signal: controller.signal });
  await expect(fetch(request)).rejects.toThrow('mine');
});
it('reports a failed connection as fetch failed with a cause', async () => {
  const failure = await fetch('http://127.0.0.1:1/x').catch((reason) => reason);
  expect([failure.name, failure.message, failure.cause instanceof Error, typeof failure.cause.message]).toEqual(['TypeError', 'fetch failed', true, 'string']);
  const unsupported = await fetch('ftp://example.com/').catch((reason) => reason);
  expect([unsupported.name, unsupported.message, unsupported.cause instanceof Error]).toEqual(['TypeError', 'fetch failed', true]);
});
it('hands back immutable headers, joined cookies and a status text', async () => {
  const response = await fetch(base + '/cookies');
  expect(response.headers.get('set-cookie')).toBe('a=1, b=2');
  expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
  expect(() => response.headers.set('a', 'b')).toThrow('immutable');
  expect(() => response.clone().headers.set('a', 'b')).toThrow('immutable');
  const missing = await fetch(base + '/missing');
  expect([missing.status, missing.statusText, missing.ok]).toEqual([404, 'Nope', false]);
  const data = await fetch('data:text/plain;base64,aGk=');
  expect([await data.text(), data.url, data.type]).toEqual(['hi', 'data:text/plain;base64,aGk=', 'basic']);
  expect(() => data.headers.set('a', 'b')).toThrow('immutable');
  const clone = (await fetch(base + to(302, '/echo'))).clone();
  expect([clone.url, clone.redirected, clone.type]).toEqual([base + '/echo', true, 'basic']);
});
// macOS caps a listener's backlog at kern.ipc.somaxconn, 128 by default.
const parallel = process.platform === 'linux' ? 200 : 100;
it('serves many parallel requests to a server in the same file', async () => {
  const responses = await Promise.all(Array.from({ length: parallel }, (_, index) => fetch(base + '/echo', { method: 'POST', body: String(index) }).then((response) => response.text())));
  expect(responses).toEqual(Array.from({ length: parallel }, (_, index) => String(index)));
}, 30000);
it('keeps the internal hooks off the global object', () => {
  const hooks = ['__ttSetResponseUrl', '__ttBodyBytes', '__ttFetchHttp', '__ttSetStatusText'];
  expect(Object.keys(globalThis).filter((name) => hooks.includes(name))).toEqual([]);
});
const endless = () => new ReadableStream({ pull: () => new Promise<void>(() => {}) });
const slow = () => {
  let timer: ReturnType<typeof setTimeout>;
  return new ReadableStream({
    start(controller) { timer = setTimeout(() => { controller.enqueue(new Uint8Array([1])); controller.close(); }, 100); },
    cancel() { clearTimeout(timer); },
  });
};
it('rejects an abort while the request body is read, and sends nothing', async () => {
  const paths: string[] = [];
  const record = (request: http.IncomingMessage) => paths.push(request.url!);
  server.on('request', record);
  for (const body of [endless(), slow()]) {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const failure = await fetch(base + '/aborted', { method: 'POST', body, duplex: 'half', signal: controller.signal } as never).catch((reason) => reason);
    expect(failure.name).toBe('AbortError');
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
  server.off('request', record);
  expect(paths).toEqual([]);
});
it('drops Host across origins and refuses credentials in a cross-origin location', async () => {
  const hosts: (string | undefined)[] = [];
  const record = (request: http.IncomingMessage) => hosts.push(request.headers.host);
  server.on('request', record);
  await fetch(base + to(302, other + '/echo'), { headers: { host: 'custom.example' } });
  server.off('request', record);
  expect(hosts[1]).toBe(new URL(other).host);
  const refused = await fetch(base + to(302, other.replace('//', '//u:p@') + '/echo')).catch((reason) => reason);
  expect([refused.name, refused.message]).toEqual(['TypeError', 'fetch failed']);
});
it('follows a 303 as a GET after a stream body', async () => {
  const response = await fetch(base + to(303, '/echo'), { method: 'POST', body: streamOf('s'), duplex: 'half' } as never);
  expect([response.headers.get('x-method'), await response.text()]).toEqual(['GET', '']);
});
const rawServer = async (answer: (path: string, socket: net.Socket) => void) => {
  const raw = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', (data) => answer(String(data).split(' ')[1], socket));
  });
  await new Promise<void>((resolve) => raw.listen(0, '127.0.0.1', resolve));
  return { raw, url: `http://127.0.0.1:${(raw.address() as net.AddressInfo).port}` };
};
const reply = (status: string, header = 'x-a: b') => `HTTP/1.1 ${status}\r\n${header}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`;
it('fails on a head Node cannot parse and keeps the reason phrase it can', async () => {
  const heads: Record<string, string> = {
    '/nul': reply('200 OK', 'x-a: a\0b'), '/ctl': reply('200 OK', 'x-a: a\x01b'), '/trailing-ff': reply('200 OK', 'x-a: a\x0c'),
    '/trailing-nbsp': reply('200 OK', 'x-a: \t a\xa0'),
    '/lf': reply('200 OK', 'x-a: a\nb'),
    '/reason-lf': reply('200 O\nK'), '/reason-ctl': reply('200 O\x01K'),
  };
  const { raw, url } = await rawServer((path, socket) => socket.end(Buffer.from(heads[path], 'latin1')));
  for (const path of ['/nul', '/ctl', '/trailing-ff', '/lf', '/reason-lf']) {
    const failure = await fetch(url + path).catch((reason) => reason);
    expect([path, failure.name, failure.message]).toEqual([path, 'TypeError', 'fetch failed']);
  }
  expect((await fetch(url + '/trailing-nbsp')).headers.get('x-a')).toBe('a\xa0');
  const response = await fetch(url + '/reason-ctl');
  expect([response.statusText, response.clone().statusText]).toEqual(['O\x01K', 'O\x01K']);
  raw.close();
});
it('closes the connection of a redirect it cannot follow', async () => {
  let closed = false;
  const { raw, url } = await rawServer((_, socket) => {
    socket.on('close', () => { closed = true; });
    socket.write('HTTP/1.1 302 Found\r\nlocation: ftp://example.com/\r\ncontent-length: 9\r\n\r\nx');
  });
  await expect(fetch(url)).rejects.toThrow('fetch failed');
  await vi.waitFor(() => expect(closed).toBe(true));
  raw.close();
});
it('keeps serving other connections after a response listener throws', async () => {
  const { raw, url } = await rawServer((_, socket) => { setTimeout(() => socket.end(reply('200 OK')), 200); });
  const seen: string[] = [];
  const onError = (error: Error) => seen.push(error.message);
  process.on('uncaughtException', onError);
  const later = fetch(url);
  http.get(base + '/echo', (response) => { response.resume(); throw new Error('listener'); });
  expect((await later).status).toBe(200);
  process.off('uncaughtException', onError);
  expect(seen).toEqual(['listener']);
  raw.close();
});
