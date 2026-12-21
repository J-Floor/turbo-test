//! node:http accepts keep-alive on both sides (Node 22): the connection still closes after one
//! message pair, and the server timeout settings are readable.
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
}

#[test]
fn http_keep_alive_headers_and_agent_options_are_accepted() {
    run_fixture(
        "http-keep-alive-headers-and-agent-option",
        r#"
import http from 'node:http';
import { expect, it } from 'vitest';
const listen = (server: http.Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as any).port)));
const closed = (server: http.Server) => new Promise<void>((resolve) => server.close(() => resolve()));
const get = (options: http.RequestOptions) => new Promise<{ status: number; body: string; keepAlive: unknown }>((resolve, reject) => {
  http.get(options, (response) => {
    let body = ''; response.setEncoding('utf8');
    response.on('data', (chunk) => { body += chunk; });
    response.on('end', () => resolve({ status: response.statusCode!, body, keepAlive: response.headers['keep-alive'] }));
  }).on('error', reject);
});
it('serves and requests with keep-alive headers and agent options', async () => {
  const server = http.createServer((request, response) => {
    expect(request.headers.connection === 'keep-alive' || request.headers.connection === 'close').toBe(true);
    response.writeHead(200, { Connection: 'keep-alive', 'Keep-Alive': 'timeout=5' });
    response.end('alive');
  });
  const port = await listen(server);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 2, maxFreeSockets: 1 });
  const first = await get({ port, host: '127.0.0.1', agent, headers: { Connection: 'keep-alive' } });
  expect([first.status, first.body]).toEqual([200, 'alive']);
  const second = await get({ port, host: '127.0.0.1', agent });
  expect(second.body).toBe('alive');
  agent.destroy();
  await closed(server);
});
"#,
        1,
    );
}

#[test]
fn http_server_timeout_settings_have_node_defaults() {
    run_fixture(
        "http-server-timeout-settings-have-node-d",
        r#"
import http from 'node:http';
import { expect, it } from 'vitest';
const listen = (server: http.Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as any).port)));
const closed = (server: http.Server) => new Promise<void>((resolve) => server.close(() => resolve()));
const get = (options: http.RequestOptions) => new Promise<{ status: number; body: string; keepAlive: unknown }>((resolve, reject) => {
  http.get(options, (response) => {
    let body = ''; response.setEncoding('utf8');
    response.on('data', (chunk) => { body += chunk; });
    response.on('end', () => resolve({ status: response.statusCode!, body, keepAlive: response.headers['keep-alive'] }));
  }).on('error', reject);
});
it('exposes the server timeout settings', () => {
  const server = http.createServer();
  expect([server.keepAliveTimeout, server.headersTimeout, server.requestTimeout, server.maxRequestsPerSocket, server.timeout]).toEqual([5000, 60000, 300000, 0, 0]);
  expect(http.createServer({ keepAliveTimeout: 1234 }).keepAliveTimeout).toBe(1234);
  expect(server.setTimeout(10)).toBe(server);
  expect(server.timeout).toBe(10);
});
"#,
        1,
    );
}

#[test]
fn keep_alive_event_stream_ends_with_the_client_and_close_resolves() {
    run_fixture(
        "keep-alive-event-stream-ends-with-the-cl",
        r#"
import http from 'node:http';
import { expect, it } from 'vitest';
const listen = (server: http.Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as any).port)));
const closed = (server: http.Server) => new Promise<void>((resolve) => server.close(() => resolve()));
const get = (options: http.RequestOptions) => new Promise<{ status: number; body: string; keepAlive: unknown }>((resolve, reject) => {
  http.get(options, (response) => {
    let body = ''; response.setEncoding('utf8');
    response.on('data', (chunk) => { body += chunk; });
    response.on('end', () => resolve({ status: response.statusCode!, body, keepAlive: response.headers['keep-alive'] }));
  }).on('error', reject);
});
it('an event stream with keep-alive ends when the client disconnects and close() resolves', async () => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'Cache-Control': 'no-cache' });
    response.write('data: one\n\n');
  });
  const port = await listen(server);
  const request = http.get({ port, host: '127.0.0.1' });
  const event = await new Promise<string>((resolve) => request.on('response', (response) => response.once('data', (chunk) => resolve(String(chunk)))));
  expect(event).toBe('data: one\n\n');
  request.destroy();
  await closed(server);
});
"#,
        1,
    );
}
