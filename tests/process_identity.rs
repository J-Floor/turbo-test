//! `process.argv` and the reported Node version, as a test file and its children see them.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

fn passes(p: &Project, test: &str, env: &[(&str, &str)]) {
    p.with_esbuild();
    p.file("package.json", r#"{"type":"module"}"#);
    p.file("identity.test.js", test);
    let run = turbo_test(&p.dir, &["--reporter", "json"], env);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], 1, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
}

#[test]
fn argv_names_node_and_an_existing_program() {
    passes(
        &Project::new("process-argv"),
        r#"
import { test, expect } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'

test('identity', () => {
  expect(process.argv).toHaveLength(2)
  expect(process.argv[0]).toBe(process.execPath)
  expect(process.argv0).toBe(process.execPath)
  expect(isAbsolute(process.argv[1])).toBe(true)
  expect(realpathSync(process.argv[1])).toBeTruthy()
  expect(process.execArgv).toEqual([])
  expect(process.title).toBe('node')
  for (const node of [process.execPath, process.argv[0], 'node']) {
    expect(execFileSync(node, ['-p', '1'], { encoding: 'utf8' })).toBe('1\n')
    expect(spawnSync(node, ['-p', '2'], { encoding: 'utf8' }).stdout).toBe('2\n')
  }
})
"#,
        &[],
    );
}

#[test]
fn version_follows_the_node_executable_override() {
    let p = Project::new("process-version");
    let node = p.file("fake-node", "#!/bin/sh\necho v24.9.0\n");
    std::fs::set_permissions(&node, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    passes(
        &p,
        r#"
import { test, expect } from 'vitest'

test('version', () => {
  expect(process.version).toBe('v24.9.0')
  expect(process.versions.node).toBe('24.9.0')
})
"#,
        &[("TURBO_NODE_EXECUTABLE", node.to_str().unwrap())],
    );
}
