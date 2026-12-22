//! Request and Response bodies as streams (Node 18+ fetch), and fetch resolving at the
//! response headers with a streamed body.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

fn run_fixture(name: &str, source: &str, tests: u64) {
    let p = Project::new(name);
    p.with_esbuild();
    p.file(
        "package.json",
        &format!(r#"{{"name":"{name}","type":"module"}}"#),
    );
    p.file(
        "vitest.config.ts",
        "export default {test:{environment:'node'}};",
    );
    p.file("fixture.test.ts", source);
    let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], tests, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
    assert!(!run.all().contains("Unhandled error"), "{}", run.all());
}

#[test]
fn response_and_request_bodies_follow_the_fetch_standard() {
    run_fixture(
        "fetch-body-states",
        r#"
import { expect, it } from 'vitest';
const readAll = async (stream: ReadableStream<Uint8Array>) => {
  const reader = stream.getReader();
  let text = '';
  for (let step = await reader.read(); !step.done; step = await reader.read()) text += new TextDecoder().decode(step.value);
  return text;
};
const streamOf = (text: string) => new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(text)); controller.close(); } });
it('Response.body is one lazy ReadableStream, or null without a body', async () => {
  const response = new Response('abc');
  expect(response.body).toBeInstanceOf(ReadableStream);
  expect(response.body).toBe(response.body);
  expect(await readAll(response.body!)).toBe('abc');
  for (const empty of [new Response(null), Response.redirect('http://example.com/', 302), Response.error()]) expect(empty.body).toBe(null);
  expect(new Response(null, { status: 204 }).body).toBe(null);
  for (const status of [204, 205, 304]) expect(() => new Response('x', { status })).toThrow(TypeError);
});
it('text() takes the body and a read stream marks it used', async () => {
  const taken = new Response('abc');
  expect(taken.bodyUsed).toBe(false);
  expect(await taken.text()).toBe('abc');
  expect(taken.bodyUsed).toBe(true);
  await expect(taken.text()).rejects.toThrow(TypeError);
  expect(() => taken.clone()).toThrow(TypeError);
  const streamed = new Response('abc');
  await readAll(streamed.body!);
  expect(streamed.bodyUsed).toBe(true);
  await expect(streamed.text()).rejects.toThrow(TypeError);
  const locked = new Response('abc');
  locked.body!.getReader();
  await expect(locked.text()).rejects.toThrow(TypeError);
  const cancelled = new Response('abc');
  await cancelled.body!.cancel();
  expect(cancelled.bodyUsed).toBe(true);
});
it('clone tees a stream body and copies a buffered one', async () => {
  const streamed = new Response(streamOf('xyz'));
  const copy = streamed.clone();
  expect([await streamed.text(), await copy.text()]).toEqual(['xyz', 'xyz']);
  const bytes = new Uint8Array([97, 98]);
  const buffered = new Response(bytes);
  const twin = buffered.clone();
  bytes[0] = 122;
  expect([await buffered.text(), await twin.text()]).toEqual(['ab', 'ab']);
});
it('Request.body is a stream or null and a stream body needs duplex half', async () => {
  const post = new Request('http://example.com/', { method: 'POST', body: 'abc' });
  expect(post.body).toBeInstanceOf(ReadableStream);
  expect(await post.text()).toBe('abc');
  expect(post.bodyUsed).toBe(true);
  expect(new Request('http://example.com/').body).toBe(null);
  expect(() => new Request('http://example.com/', { method: 'POST', body: streamOf('x') })).toThrow(TypeError);
  const streamed = new Request('http://example.com/', { method: 'POST', body: streamOf('xyz'), duplex: 'half' } as any);
  const copy = streamed.clone();
  expect([await streamed.text(), await copy.text()]).toEqual(['xyz', 'xyz']);
});
"#,
        4,
    );
}

#[test]
fn fetch_streams_the_response_body_from_the_headers_on() {
    run_fixture(
        "fetch-streaming",
        r#"
import http from 'node:http';
import { expect, it } from 'vitest';
const listen = (server: http.Server) => new Promise<string>((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as any).port}/`)));
const closed = (server: http.Server) => new Promise<void>((resolve) => server.close(() => resolve()));
it('resolves at the headers and delivers an event while the connection stays open', async () => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('data: one\n\n');
  });
  const response = await fetch(await listen(server));
  expect(response.headers.get('content-type')).toBe('text/event-stream');
  const reader = response.body!.getReader();
  const first = await reader.read();
  expect(new TextDecoder().decode(first.value)).toBe('data: one\n\n');
  await reader.cancel();
  await closed(server);
});
it('a body that ends is complete and a bodyless response has no stream', async () => {
  const server = http.createServer((request, response) => {
    if (request.url === '/empty') { response.statusCode = 204; response.end(); return; }
    response.end('whole body');
  });
  const base = await listen(server);
  expect(await (await fetch(base)).text()).toBe('whole body');
  expect((await fetch(base, { method: 'HEAD' })).body).toBe(null);
  expect((await fetch(`${base}empty`)).body).toBe(null);
  await closed(server);
});
it('posts a stream body and aborting fails the open body stream', async () => {
  let received = '';
  const server = http.createServer((request, response) => {
    request.on('data', (chunk) => { received += chunk; });
    request.on('end', () => { response.writeHead(200); response.write('go'); });
  });
  const url = await listen(server);
  const controller = new AbortController();
  const response = await fetch(url, { method: 'POST', body: 'payload', signal: controller.signal });
  const reader = response.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe('go');
  expect(received).toBe('payload');
  const pending = reader.read();
  controller.abort(new Error('stop'));
  await expect(pending).rejects.toThrow('stop');
  await closed(server);
});
"#,
        3,
    );
}

#[test]
fn body_state_is_private_clone_reads_independently_and_server_sockets_close() {
    run_fixture(
        "fetch-body-review",
        r#"
import http from 'node:http';
import { expect, it } from 'vitest';
const listen = (server: http.Server) => new Promise<string>((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as any).port}/`)));
const closed = (server: http.Server) => new Promise<void>((resolve) => server.close(() => resolve()));
it('cloning keeps the original readable after a branch is read', async () => {
  const r = new Response('hello');
  r.body;
  const c = r.clone();
  expect(await c.text()).toBe('hello');
  expect(r.bodyUsed).toBe(false);
  expect(await r.text()).toBe('hello');
});
it('after text() the body is the locked, disturbed stream', async () => {
  const r = new Response('hello');
  await r.text();
  expect(r.body!.locked).toBe(true);
  expect(r.bodyUsed).toBe(true);
});
it('a client that cancels or destroys a large response leaves no open server socket and no error', async () => {
  const open = new Set<any>();
  const server = http.createServer((_request, response) => { const big = Buffer.alloc(5 * 1024 * 1024, 97); response.setHeader('content-length', big.length); response.end(big); });
  server.on('connection', (socket) => { open.add(socket); socket.on('close', () => open.delete(socket)); });
  const url = await listen(server);
  for (let n = 0; n < 5; n++) { const response = await fetch(url); await response.body!.cancel(); }
  for (let n = 0; n < 3; n++) {
    await new Promise<void>((resolve) => { const request = http.get(url, (response) => { response.once('data', () => { request.destroy(); resolve(); }); }); request.on('error', () => {}); });
  }
  for (let waited = 0; open.size && waited < 300; waited++) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(open.size).toBe(0);
  await closed(server);
});
it('a Request handed to a new Request or to fetch is used up', async () => {
  const source = new Request('http://example.com/', { method: 'POST', body: 'x' });
  const next = new Request(source);
  expect(source.bodyUsed).toBe(true);
  expect(await next.text()).toBe('x');
  expect(() => new Request(source)).toThrow(TypeError);
  const server = http.createServer((request, response) => { request.pipe(response); });
  const url = await listen(server);
  const sent = new Request(url, { method: 'POST', body: 'payload' });
  expect(await (await fetch(sent)).text()).toBe('payload');
  expect(sent.bodyUsed).toBe(true);
  await expect(fetch(sent)).rejects.toThrow(TypeError);
  await closed(server);
});
it('internal state is not visible and the accessors are read-only', () => {
  const response = new Response('x');
  const request = new Request('http://example.com/', { method: 'POST', body: 'x' });
  expect(Object.keys(response)).toEqual([]);
  expect(Object.keys(request)).toEqual([]);
  expect(JSON.stringify(response)).toBe('{}');
  expect({ ...response }).toEqual({});
  expect(() => { (response as any).ok = false; }).toThrow(TypeError);
  expect(() => { (response as any).status = 500; }).toThrow(TypeError);
  expect(() => { (request as any).method = 'GET'; }).toThrow(TypeError);
});
"#,
        5,
    );
}
