//! The process that evaluates the config lives as long as the run, as Vitest's own does: what the
//! config makes and removes in `process.on('exit')` is there for the tests and gone after them, and
//! plugins close after the tests. A handle the config leaves open does not hold the run up.
#![cfg(unix)]

mod common;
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
