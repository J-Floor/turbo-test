//! While a real handle is open, timers and timeouts follow the wall clock.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

#[test]
fn timers_and_timeouts_keep_real_time_with_an_open_handle() {
    let p = Project::new("io-real-time");
    p.with_esbuild();
    p.file("package.json", r#"{"type":"module"}"#);
    p.file(
        "clock.test.js",
        r#"
import { test, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import { spawn } from 'node:child_process'

let server
beforeAll(() => new Promise((resolve) => { server = http.createServer().listen(0, '127.0.0.1', resolve) }))
afterAll(() => new Promise((resolve) => server.close(resolve)))

const measure = async () => {
  const start = performance.now()
  await new Promise((resolve) => setTimeout(resolve, 1000))
  return performance.now() - start
}

test('a timer beside a listening server', async () => {
  const took = await measure()
  expect(took).toBeGreaterThanOrEqual(990)
  expect(took).toBeLessThan(1200)
})

test('a timer beside a running child', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  const took = await measure()
  child.kill()
  expect(took).toBeGreaterThanOrEqual(990)
  expect(took).toBeLessThan(1200)
})

test('a timeout', async () => { await new Promise(() => {}) }, 1000)
"#,
    );
    p.file(
        "dom.test.js",
        r#"// @vitest-environment jsdom
import { test, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'

let server
beforeAll(() => new Promise((resolve) => { server = http.createServer().listen(0, '127.0.0.1', resolve) }))
afterAll(() => new Promise((resolve) => server.close(resolve)))

test('a timer beside a listening server', async () => {
  const start = performance.now()
  await new Promise((resolve) => setTimeout(resolve, 1000))
  const took = performance.now() - start
  expect(took).toBeGreaterThanOrEqual(990)
  expect(took).toBeLessThan(1200)
})
"#,
    );
    let run = turbo_test(&p.dir, &["--reporter", "json"], &[]);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], 3, "{}", run.all());
    let file = report["testResults"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"].as_str().unwrap().ends_with("clock.test.js"))
        .unwrap();
    let timeout = &file["assertionResults"][2];
    assert_eq!(timeout["status"], "failed", "{}", run.all());
    let took = timeout["duration"].as_f64().unwrap();
    assert!((990.0..1200.0).contains(&took), "{took} {}", run.all());
}
