//! `worker_threads.Worker`: each worker runs in a Node process of its own. The same file runs
//! under Node as the control; the parts that need one process throw an error that names them.
#![cfg(unix)]
mod common;
use common::{json_report, repo_root, turbo_test, Project};

const CASES: u64 = 26;

fn project(name: &str) -> Project {
    let p = Project::new(name);
    p.file("package.json", r#"{"type":"module"}"#);
    for (file, source) in [
        (
            "worker.test.mjs",
            include_str!("data/node-worker/worker.test.mjs"),
        ),
        ("echo.mjs", include_str!("data/node-worker/echo.mjs")),
        ("entry.ts", include_str!("data/node-worker/entry.ts")),
        ("helper.ts", include_str!("data/node-worker/helper.ts")),
    ] {
        p.file(file, source);
    }
    p
}

fn link_node_modules(p: &Project) {
    std::fs::create_dir_all(p.path("node_modules")).unwrap();
    for entry in std::fs::read_dir(repo_root().join("node_modules")).unwrap() {
        let entry = entry.unwrap();
        let link = p.path("node_modules").join(entry.file_name());
        if !link.exists() {
            std::os::unix::fs::symlink(entry.path(), link).unwrap();
        }
    }
}

fn passes(p: &Project, passed: u64, env: &[(&str, &str)]) {
    let env = [env, &[("WORKER_TEST_UNSUPPORTED", "1")]].concat();
    // (an RSA key takes a debug build seconds to make)
    let args = ["--reporter", "json", "--testTimeout", "30000"];
    let run = turbo_test(&p.dir, &args, &env);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], passed, "{env:?}\n{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{env:?}\n{}", run.all());
}

#[test]
fn the_fixture_passes_under_node() {
    let p = project("worker-node");
    let node = std::process::Command::new("node")
        .args(["--test", "worker.test.mjs"])
        .current_dir(&p.dir)
        .output()
        .unwrap();
    assert!(
        node.status.success(),
        "{}",
        String::from_utf8_lossy(&node.stdout)
    );
}

#[test]
fn workers_run_in_the_default_mode() {
    passes(&project("worker-default"), CASES, &[]);
}

#[test]
fn workers_run_under_the_vite_host_and_module_runner() {
    for variable in ["TURBO_VITE_HOST", "TURBO_VITE_MODULES"] {
        let p = project(&format!("worker-{}", variable.to_lowercase()));
        // the Vite host loads vitest from the project
        link_node_modules(&p);
        passes(&p, CASES, &[(variable, "1")]);
    }
}

#[test]
fn a_worker_in_a_dom_file_and_one_whose_process_is_killed() {
    let p = Project::new("worker-dom");
    p.file("package.json", r#"{"type":"module"}"#);
    p.file(
        "dom.test.js",
        r#"// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { Worker } from 'node:worker_threads';

it('answers', async () => {
  const worker = new Worker("require('node:worker_threads').parentPort.postMessage('up')", { eval: true });
  expect(await new Promise((resolve) => worker.once('message', resolve))).toBe('up');
});
it('reports a process that ended', async () => {
  const worker = new Worker("process.kill(process.pid, 'SIGKILL')", { eval: true });
  const exit = new Promise((resolve) => worker.once('exit', resolve));
  const error = await new Promise((resolve) => worker.once('error', resolve));
  expect(error.message).toContain('the Node process of a worker_threads.Worker ended: signal SIGKILL');
  expect(await exit).toBe(1);
});
"#,
    );
    passes(&p, 2, &[]);
}
