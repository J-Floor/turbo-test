//! The process that evaluates the config lives as long as the run, as Vitest's own does: what the
//! config makes and removes in `process.on('exit')` is there for the tests and gone after them, and
//! plugins close after the tests. A handle the config leaves open does not hold the run up.
#![cfg(unix)]

mod common;
mod modes;
use common::{json_report, repo_root, turbo_test, Project};

const CONFIG: &str = "import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
const dir = new URL('./made-by-config', import.meta.url).pathname
mkdirSync(dir)
process.on('exit', () => rmSync(dir, { recursive: true }))
console.log('a config may print')
setInterval(() => {}, 1000)
const late = {
  name: 'late',
  async closeBundle() {
    process.stdout.write('closing\\n')
    await new Promise((done) => setTimeout(done, 20))
    writeFileSync(new URL('./closed', import.meta.url), String(existsSync(dir)))
  },
}
export default { plugins: [late], test: { env: { MADE: dir } } }
";
const TEST: &str = "import { existsSync } from 'node:fs'
import { expect, it } from 'vitest'
it('finds the folder', () => expect(existsSync(process.env.MADE)).toBe(true))
it('runs before the plugins close', () => expect(existsSync('closed')).toBe(false))
";

fn the_folder_lives_for_the_run(mode: &str) {
    let p = Project::new(&format!("config-host-life-{}", mode.to_lowercase()));
    std::os::unix::fs::symlink(repo_root().join("node_modules"), p.dir.join("node_modules"))
        .unwrap();
    p.file("package.json", "{ \"type\": \"module\" }\n");
    p.file("vitest.config.ts", CONFIG);
    p.file("folder.test.ts", TEST);
    let run = turbo_test(&p.dir, &["--reporter", "json"], &[(mode, "1")]);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], 2, "{}", run.all());
    assert!(!p.dir.join("made-by-config").exists(), "{}", run.all());
    let closed = std::fs::read_to_string(p.dir.join("closed")).unwrap_or_default();
    assert_eq!(closed, "true", "{}", run.all());
}

#[test]
fn a_config_keeps_its_folder_until_the_run_ends() {
    the_folder_lives_for_the_run("TURBO_VITE_HOST");
}

#[test]
fn a_config_keeps_its_folder_with_the_module_runner() {
    the_folder_lives_for_the_run("TURBO_VITE_MODULES");
}

/// Bun runs as `node` under `bunx --bun`. A Socket of Bun's never reads from a given descriptor;
/// the one here throws, so that a host that needs it fails and does not wait for ever. Only our scripts see
/// Bun here: Vite would call what only the real one has.
const BUN: &str = "import net from 'node:net'
import { syncBuiltinESMExports } from 'node:module'
const versions = Object.create(process.versions, {
  bun: { get: () => (new Error().stack.split('\\n')[2].match(/vite-(config-host|global-setup)/) ? '1.4.2' : undefined) },
})
Object.defineProperty(process, 'versions', { value: versions })
net.Socket = class extends net.Socket {
  constructor(options) {
    if (options?.fd > 2) throw new Error('no socket from a descriptor')
    super(options)
  }
}
syncBuiltinESMExports()
";

#[test]
fn the_host_runs_in_bun() {
    for mode in &modes::MODES[1..] {
        let test = "import { expect, inject, it } from 'vitest';
it('runs', () => expect([inject('a'), inject('b')]).toEqual([{ one: [1] }, undefined]));";
        let files = [
            ("package.json", r#"{"type":"module"}"#),
            (
                "vitest.config.js",
                "export default { test: { provide: { a: { one: [1] } } } };",
            ),
            ("bun.mjs", BUN),
            ("a.test.js", test),
        ];
        let p = modes::project("config-host-bun", &files);
        let options = format!("--import {}", p.dir.join("bun.mjs").display());
        let env: Vec<_> = mode
            .iter()
            .copied()
            .chain([("NODE_OPTIONS", options.as_str())])
            .collect();
        modes::passes_in(&p, &env, 1);
    }
}
