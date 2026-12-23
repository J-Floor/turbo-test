//! `worker_threads.Worker` with shared memory or a MessagePort: it runs on a thread of the test
//! process (src/worker_thread.rs). It lives as long as in Node, and never longer than its file.
#![cfg(unix)]
mod common;
mod modes;
use common::{json_report, turbo_test, Project};

#[test]
fn a_worker_lives_as_long_as_in_node() {
    let files = [
        (
            "life.test.mjs",
            include_str!("data/worker-life/life.test.mjs"),
        ),
        ("open.mjs", include_str!("data/worker-life/open.mjs")),
    ];
    modes::matches_node("worker-life", &files, 42);
}

#[test]
fn memory_and_ports_are_shared_as_in_node() {
    let files = [
        (
            "shared.test.mjs",
            include_str!("data/worker-life/shared.test.mjs"),
        ),
        ("open.mjs", include_str!("data/worker-life/open.mjs")),
        ("answer.cjs", include_str!("data/worker-life/answer.cjs")),
        ("answer.mjs", include_str!("data/worker-life/answer.mjs")),
        ("upper.cjs", include_str!("data/worker-life/upper.cjs")),
        ("fails.mjs", include_str!("data/worker-life/fails.mjs")),
        ("stuck.mjs", include_str!("data/worker-life/stuck.mjs")),
        ("argv.cjs", include_str!("data/worker-life/argv.cjs")),
        ("main.cjs", include_str!("data/worker-life/main.cjs")),
        ("child.cjs", include_str!("data/worker-life/child.cjs")),
        ("main.mjs", include_str!("data/worker-life/main.mjs")),
    ];
    modes::matches_node("worker-shared", &files, 29);
}

#[test]
fn what_differs_from_node_is_named_or_bounded() {
    let p = modes::project(
        "worker-limits",
        &[(
            "limits.test.mjs",
            include_str!("data/worker-life/limits.test.mjs"),
        )],
    );
    modes::passes_in(&p, &[], 6);
}

/// Leaves a worker behind that nothing but the end of the file stops.
const LEAVES: &str = r#"
import { MessageChannel, Worker } from 'node:worker_threads';
import { readdirSync, readFileSync } from 'node:fs';

const threads = () => readdirSync('/proc/self/task').filter((id) => {
  try { return readFileSync(`/proc/self/task/${id}/comm`, 'utf8').startsWith('node-worker'); } catch { return false; }
}).length;
const codes = [
  'for (;;);',
  'Atomics.wait(workerData.cells, 0, 0);',
  'setInterval(() => {}, 1);',
  '(function next() { process.nextTick(next); })();',
  "require('node:child_process').spawnSync('sleep', ['60']);",
  "workerData.port.on('message', () => { for (;;); });",
  "new threads.Worker('Atomics.wait(require(\"node:worker_threads\").workerData, 0, 0)', { eval: true, workerData: workerData.cells }); for (;;);",
];
it('starts after the workers of the file before have ended', async () => {
  // Linux lists a thread for a moment after it was joined. One that still runs does not go.
  await expect.poll(threads, { timeout: 2000, interval: 1 }).toBe(0);
  for (const code of codes) {
    const { port1, port2 } = new MessageChannel();
    const cells = new Int32Array(new SharedArrayBuffer(4));
    const worker = new Worker("const { parentPort, workerData, ...threads } = require('node:worker_threads'); parentPort.postMessage('up');" + code,
      { eval: true, workerData: { cells, port: port2 }, transferList: [port2] });
    await new Promise((resolve) => worker.once('message', resolve));
    port1.postMessage('go');
  }
  // one that has no time to start
  new Worker('for (;;);', { eval: true, workerData: new SharedArrayBuffer(4) });
  expect(threads()).toBeGreaterThanOrEqual(codes.length);
}, 60000);
"#;

#[test]
#[cfg(target_os = "linux")]
fn no_worker_outlives_its_file() {
    for isolation in [&["--no-isolate"][..], &[]] {
        let p = Project::new("worker-leaves");
        p.file("package.json", "{}");
        for name in ["a", "b", "c", "d"] {
            p.file(&format!("{name}.test.mjs"), LEAVES);
        }
        let args = [
            &["--globals", "--jobs", "1", "--reporter", "json"],
            isolation,
        ]
        .concat();
        let run = turbo_test(&p.dir, &args, &[]);
        let report = json_report(&run);
        assert_eq!(report["numPassedTests"], 4, "{isolation:?} {}", run.all());
        assert_eq!(report["numFailedTests"], 0, "{isolation:?} {}", run.all());
        // what is said of a worker that does not end within 5 seconds
        assert!(!run.all().contains("left behind"), "{}", run.all());
    }
}
