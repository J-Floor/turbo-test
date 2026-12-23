//! http.Server connection closing, net auto-select-family defaults, child_process
//! stdio modes and async execFile (Node 18.2 / 18.18 / 19.4 / 19.8; all in Node 22).
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

fn run_fixture(name: &str, source: &str, tests: u64) -> String {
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
    run.all()
}

#[test]
fn http_server_closes_idle_and_all_connections() {
    run_fixture(
        "http-close-connections",
        r#"
import http from 'node:http';
import net from 'node:net';
import { expect, it } from 'vitest';
const listen = (server: http.Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as any).port)));
it('closeIdleConnections closes only connections without a request', async () => {
  let answer: any;
  const requested = new Promise<void>((resolve) => { answer = resolve; });
  let pending: http.ServerResponse | undefined;
  const server = http.createServer((_request, response) => { pending = response; answer(); });
  const port = await listen(server);
  const accepted = new Promise<void>((resolve) => server.once('connection', () => resolve()));
  const idle = net.connect(port, '127.0.0.1');
  const idleClosed = new Promise<void>((resolve) => idle.on('close', () => resolve()));
  idle.on('error', () => {});
  await accepted;
  const body = new Promise<string>((resolve, reject) => {
    http.get({ port, host: '127.0.0.1' }, (response) => {
      let text = ''; response.setEncoding('utf8');
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => resolve(text));
    }).on('error', reject);
  });
  await requested;
  expect(server.closeIdleConnections()).toBeUndefined();
  await idleClosed;
  pending!.end('still served');
  expect(await body).toBe('still served');
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
it('close() drops connections that never sent a request', async () => {
  const server = http.createServer(() => {});
  const port = await listen(server);
  const accepted = new Promise<void>((resolve) => server.once('connection', () => resolve()));
  const idle = net.connect(port, '127.0.0.1');
  idle.on('error', () => {});
  const idleClosed = new Promise<void>((resolve) => idle.on('close', () => resolve()));
  await accepted;
  await new Promise<void>((resolve) => { server.close(() => resolve()); });
  await idleClosed;
});
it('closeAllConnections aborts requests in flight so close completes', async () => {
  let answer: any;
  const requested = new Promise<void>((resolve) => { answer = resolve; });
  const server = http.createServer(() => answer());
  const port = await listen(server);
  const failure = new Promise<NodeJS.ErrnoException>((resolve) => {
    http.get({ port, host: '127.0.0.1' }).on('error', resolve);
  });
  await requested;
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  expect(server.closeAllConnections()).toBeUndefined();
  expect((await failure).code).toBe('ECONNRESET');
  await closed;
});
"#,
        3,
    );
}

#[test]
fn net_default_auto_select_family_accessors() {
    run_fixture(
        "net-auto-select-family",
        r#"
import net from 'node:net';
import { expect, it } from 'vitest';
it('reads and sets the family default', () => {
  expect(net.getDefaultAutoSelectFamily()).toBe(true);
  net.setDefaultAutoSelectFamily(false);
  expect(net.getDefaultAutoSelectFamily()).toBe(false);
  net.setDefaultAutoSelectFamily(true);
  expect(() => (net as any).setDefaultAutoSelectFamily('yes')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }));
});
it('reads and sets the attempt timeout, raising small values to 10', () => {
  expect(net.getDefaultAutoSelectFamilyAttemptTimeout()).toBe(250);
  net.setDefaultAutoSelectFamilyAttemptTimeout(500);
  expect(net.getDefaultAutoSelectFamilyAttemptTimeout()).toBe(500);
  net.setDefaultAutoSelectFamilyAttemptTimeout(3);
  expect(net.getDefaultAutoSelectFamilyAttemptTimeout()).toBe(10);
  for (const value of [0, 1.5, 2147483648, '5']) {
    expect(() => net.setDefaultAutoSelectFamilyAttemptTimeout(value as number)).toThrow(expect.objectContaining({ code: 'ERR_OUT_OF_RANGE' }));
  }
});
"#,
        2,
    );
}

#[test]
fn child_process_stdio_modes_and_execfile() {
    let output = run_fixture(
        "child-process-stdio-execfile",
        r#"
import { execFile, execFileSync, execSync, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
const script = 'process.stdout.write("out");process.stderr.write("err")';
it('spawnSync takes a string mode or one mode per descriptor', () => {
  const piped = spawnSync(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  expect([piped.stdout, piped.stderr]).toEqual(['out', 'err']);
  const partial = spawnSync(process.execPath, ['-e', script], { stdio: ['pipe', 'ignore', 'pipe'], encoding: 'utf8' });
  expect([partial.stdout, partial.stderr]).toEqual([null, 'err']);
  const inherited = spawnSync(process.execPath, ['-e', '0'], { stdio: 'inherit' });
  expect([inherited.status, inherited.stdout, inherited.stderr]).toEqual([0, null, null]);
  expect(execFileSync(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' })).toBe('out');
  expect(spawnSync(process.execPath, ['-e', '0'], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'], encoding: 'utf8' }).output).toEqual([null, '', '', '']);
});
it('inherit and descriptor numbers at their own index reach the parent', () => {
  const inherit = spawnSync('/bin/sh', ['-c', 'echo inherit-marker >&2'], { stdio: 'inherit' });
  expect([inherit.status, inherit.stderr]).toEqual([0, null]);
  const numeric = spawnSync('/bin/sh', ['-c', 'echo numeric-marker >&2'], { stdio: [0, 1, 2] });
  expect([numeric.status, numeric.stderr]).toEqual([0, null]);
  const mixed = spawnSync('/bin/sh', ['-c', 'printf piped'], { stdio: [0, 'pipe', 'pipe'], encoding: 'utf8' });
  expect(mixed.stdout).toBe('piped');
  // any other open descriptor of the parent serves too; one that is not open is the result's error
  const other = spawnSync('/bin/sh', ['-c', 'printf piped'], { stdio: [1, 'pipe', 'pipe'], encoding: 'utf8' });
  expect(other.output).toEqual([null, 'piped', '']);
  const closed = spawnSync('/bin/sh', ['-c', ':'], { stdio: [0, 1, 977] });
  expect([closed.status, (closed.error as any).code]).toEqual([null, 'EBADF']);
});
it('execSync and execFileSync pass the child stderr on unless stdio is given', () => {
  expect(execSync('echo relay-default >&2; printf out', { encoding: 'utf8' })).toBe('out');
  execFileSync('/bin/sh', ['-c', 'echo relay-file >&2']);
  execSync('echo relay-explicit >&2', { stdio: 'pipe' });
  expect(() => execSync('echo relay-failed >&2; exit 4')).toThrow();
});
it('execFile reports output through a callback in every argument form', async () => {
  const results = await Promise.all([
    new Promise<any[]>((resolve) => { execFile(process.execPath, ['-e', script], (...done) => resolve(done)); }),
    new Promise<any[]>((resolve) => { execFile(process.execPath, ['-e', script], { encoding: 'buffer' }, (...done) => resolve(done)); }),
    new Promise<any[]>((resolve) => { execFile('/bin/pwd', { cwd: '/' } as any, (...done) => resolve(done)); }),
    new Promise<any[]>((resolve) => { (execFile as any)(process.execPath, ['-e', 'process.exit(3)'], (...done: any[]) => resolve(done)); }),
  ]);
  expect(results[0]).toEqual([null, 'out', 'err']);
  expect(results[1][1]).toEqual(Buffer.from('out'));
  expect(results[2]).toEqual([null, '/\n', '']);
  expect(results[3][0]).toMatchObject({ code: 3, cmd: process.execPath + ' -e process.exit(3)' });
});
it('promisified execFile resolves stdout and stderr and exposes the child', async () => {
  const pending = promisify(execFile)(process.execPath, ['-e', script]);
  expect(typeof pending.child.pid).toBe('number');
  expect(await pending).toEqual({ stdout: 'out', stderr: 'err' });
  await expect(promisify(execFile)(process.execPath, ['-e', 'process.stderr.write("bad");process.exit(2)'])).rejects.toMatchObject({ code: 2, stderr: 'bad' });
});
"#,
        5,
    );
    for shown in [
        "inherit-marker",
        "numeric-marker",
        "relay-default",
        "relay-file",
        "relay-failed",
    ] {
        assert!(output.contains(shown), "{shown} missing: {output}");
    }
    assert!(!output.contains("relay-explicit"), "{output}");
}

#[test]
fn http_messages_are_not_http2_messages() {
    run_fixture(
        "http2-classes",
        r#"
import http from 'node:http';
import http2 from 'node:http2';
import { expect, it } from 'vitest';
it('http/1 request and response objects are not http2 ones', async () => {
  const seen: boolean[] = [];
  const server = http.createServer((request, response) => {
    seen.push(request instanceof http2.Http2ServerRequest, response instanceof http2.Http2ServerResponse);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  await fetch(`http://127.0.0.1:${(server.address() as any).port}/`);
  expect(seen).toEqual([false, false]);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
"#,
        1,
    );
}
