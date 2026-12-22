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
const get = (options: http.RequestOptions) => new Promise<{ status: number; body: string; connection: unknown; keepAlive: unknown }>((resolve, reject) => {
  http.get(options, (response) => {
    let body = ''; response.setEncoding('utf8');
    response.on('data', (chunk) => { body += chunk; });
    response.on('end', () => resolve({ status: response.statusCode!, body, connection: response.headers.connection, keepAlive: response.headers['keep-alive'] }));
  }).on('error', reject);
});
it('serves and requests with keep-alive headers and agent options', async () => {
  const received: unknown[] = [];
  const server = http.createServer((request, response) => {
    received.push(request.headers.connection);
    response.writeHead(200, { Connection: 'keep-alive', 'Keep-Alive': 'timeout=5' });
    response.end('alive');
  });
  const port = await listen(server);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 2, maxFreeSockets: 1 });
  const first = await get({ port, host: '127.0.0.1', agent, headers: { Connection: 'keep-alive' } });
  // Asked to keep alive, both sides still close: the documented difference from Node.
  expect(first).toEqual({ status: 200, body: 'alive', connection: 'close', keepAlive: 'timeout=5' });
  const second = await get({ port, host: '127.0.0.1', agent });
  expect(second.body).toBe('alive');
  expect(received).toEqual(['close', 'close']);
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

#[test]
fn http_server_options_are_checked_like_node() {
    run_fixture(
        "http-server-options-are-checked-like-nod",
        r#"
import http from 'node:http';
import { expect, it } from 'vitest';
const failing = (options: any) => { try { http.createServer(options); } catch (e: any) { return [e.name, e.code]; } };
it('derives headersTimeout and rejects bad server options', () => {
  expect(http.createServer({ requestTimeout: 1000 }).headersTimeout).toBe(1000);
  expect(http.createServer({ requestTimeout: 0 }).headersTimeout).toBe(0);
  expect(http.createServer({ requestTimeout: 0, headersTimeout: 400000 }).headersTimeout).toBe(400000);
  expect(failing({ headersTimeout: 400000 })).toEqual(['RangeError', 'ERR_OUT_OF_RANGE']);
  expect(failing({ requestTimeout: -1 })).toEqual(['RangeError', 'ERR_OUT_OF_RANGE']);
  expect(failing({ keepAliveTimeout: 1.5 })).toEqual(['RangeError', 'ERR_OUT_OF_RANGE']);
  expect(failing({ keepAliveTimeout: '5' })).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE']);
  expect(http.createServer({ maxRequestsPerSocket: 5 } as any).maxRequestsPerSocket).toBe(0);
});
"#,
        1,
    );
}

#[test]
fn http_idle_sockets_time_out_like_node() {
    run_fixture(
        "http-idle-sockets-time-out-like-node",
        r#"
import http from 'node:http';
import { expect, it } from 'vitest';
const listen = (server: http.Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as any).port)));
const closed = (server: http.Server) => new Promise<void>((resolve) => server.close(() => resolve()));
const failure = (request: http.ClientRequest) => new Promise<any>((resolve) => request.on('error', resolve));
const serve = async (handler: http.RequestListener, prepare: (server: http.Server) => void = () => {}) => {
  const server = http.createServer(handler);
  prepare(server);
  return { server, port: await listen(server) };
};
it('destroys an idle connection nobody listens on', async () => {
  const { server, port } = await serve(() => {}, (s) => { s.setTimeout(20); });
  expect((await failure(http.get({ port }))).code).toBe('ECONNRESET');
  await closed(server);
});
it('leaves a connection open when the server listens', async () => {
  let asked: unknown, told: unknown;
  const { server, port } = await serve((request, response) => { asked = request.socket; server.on('timeout', () => response.end('late')); }, (s) => {
    s.setTimeout(20, (socket: any) => { told = socket; });
  });
  const body = await new Promise<string>((resolve) => http.get({ port }, (response) => {
    let text = ''; response.on('data', (chunk) => { text += chunk; }); response.on('end', () => resolve(text));
  }));
  expect(body).toBe('late');
  expect(told).toBe(asked);
  await closed(server);
});
it('tells an unfinished request and its response, which then own the socket', async () => {
  const heard: unknown[] = [];
  const { server, port } = await serve((request, response) => {
    request.setTimeout(20, () => heard.push('request'));
    response.setTimeout(20, () => {
      heard.push('response');
      setTimeout(() => { heard.push(request.socket.destroyed); request.socket.destroy(); }, 10);
    });
  });
  const request = http.request({ port, method: 'POST' });
  request.write('part');
  await failure(request);
  expect(heard).toEqual(['request', 'response', false]);
  await closed(server);
});
it('sets and clears a timeout on the socket of a server-sent events response', async () => {
  const heard: string[] = [];
  const { server, port } = await serve((request, response) => {
    const socket = request.socket;
    expect([socket.setKeepAlive(true), socket.setNoDelay(true)]).toEqual([socket, socket]);
    const never = () => heard.push('cleared');
    socket.setTimeout(5, never);
    socket.setTimeout(0, never);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.write('data: one\n\n');
    setTimeout(() => response.end(), 40);
  }, (s) => { s.on('timeout', () => heard.push('server')); });
  const body = await new Promise<string>((resolve) => http.get({ port }, (response) => {
    let text = ''; response.on('data', (chunk) => { text += chunk; }); response.on('end', () => resolve(text));
  }));
  expect([body, heard]).toEqual(['data: one\n\n', []]);
  await closed(server);
});
it('times out a silent response on the client', async () => {
  const { server, port } = await serve((_request, response) => { response.write('one'); });
  const request = http.get({ port });
  const socket = await new Promise<any>((resolve) => request.on('response', (response) => {
    response.resume();
    response.setTimeout(20, () => resolve(response.socket));
  }));
  expect(socket.destroyed).toBe(false);
  request.destroy();
  await closed(server);
});
it('rejects a delay that is not a non-negative number', async () => {
  const codes: unknown[] = [];
  const { server, port } = await serve((request, response) => {
    for (const delay of [-1, Infinity, '1']) {
      try { request.socket.setTimeout(delay as number); } catch (e: any) { codes.push(e.code); }
    }
    response.end();
  });
  await new Promise<void>((resolve) => http.get({ port }, (response) => { response.resume(); response.on('end', resolve); }));
  expect(codes).toEqual(['ERR_OUT_OF_RANGE', 'ERR_OUT_OF_RANGE', 'ERR_INVALID_ARG_TYPE']);
  await closed(server);
});
it('keeps timing out other connections after a timeout listener throws', async () => {
  const seen: string[] = [];
  const onError = (error: Error) => seen.push(error.message);
  process.on('uncaughtException', onError);
  const { server, port } = await serve(() => {}, (s) => {
    s.setTimeout(20, (socket: any) => { socket.destroy(); throw new Error('idle'); });
  });
  const codes = await Promise.all([failure(http.get({ port })), failure(http.get({ port }))]);
  process.off('uncaughtException', onError);
  expect(codes.map((error) => error.code)).toEqual(['ECONNRESET', 'ECONNRESET']);
  expect(seen).toEqual(['idle', 'idle']);
  await closed(server);
});
it('lets closeAllConnections drop a connection that has a timeout running', async () => {
  const heard: string[] = [];
  const { server, port } = await serve(() => { server.closeAllConnections(); }, (s) => {
    s.setTimeout(20, () => heard.push('timeout'));
  });
  expect((await failure(http.get({ port }))).code).toBe('ECONNRESET');
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(heard).toEqual([]);
  await closed(server);
});
"#,
        8,
    );
}
