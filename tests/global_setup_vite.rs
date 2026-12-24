//! `globalSetup` where Vite serves the project: it runs in the process that holds Vitest, before
//! the files, and its teardowns run after them, for as long as they take. Expected values are Vitest's.
#![cfg(unix)]
mod common;
mod modes;
use common::{json_report, turbo_test, Project};

const CONFIG: &str = "import { appendFileSync } from 'node:fs';
globalThis.owner = process.pid;
globalThis.log = (text) => appendFileSync(new URL('./log', import.meta.url), text + '\\n');
export default { test: { provide: { given: 'config' }, globalSetup: ['./one.ts', './two.js'] } };
";
const ONE: &str = "import { word } from './word';
export default async function setup({ provide, config }: any) {
  await new Promise((done) => setTimeout(done, 5));
  globalThis.log(['one', word, globalThis.owner === process.pid, typeof config.root].join());
  process.env.TZ = 'Asia/Tokyo';
  process.env.MADE_UP = 'yes';
  provide('map', new Map([['a', 1n]]));
  return () => globalThis.log('one ends');
}
";
const TWO: &str = "export const setup = () => { globalThis.log('two'); };
export const teardown = async () => { await null; globalThis.log('two ends'); LAST };
";
const TEST: &str = "import { appendFileSync } from 'node:fs';
import { expect, inject, it } from 'vitest';
it('has what the setup made', () => {
  appendFileSync('log', 'test\\n');
  expect([process.env.MADE_UP, new Date(0).getHours()]).toEqual(['yes', 9]);
  expect([inject('given'), inject('map'), inject('none')]).toEqual(['config', new Map([['a', 1n]]), undefined]);
});
";

fn project(name: &str, last: &str) -> Project {
    modes::project(
        name,
        &[
            ("package.json", r#"{"type":"module"}"#),
            ("vitest.config.js", CONFIG),
            ("one.ts", ONE),
            ("word.ts", "export const word: string = 'word';"),
            ("two.js", &TWO.replace("LAST", last)),
            ("a.test.ts", TEST),
        ],
    )
}

fn log(p: &Project) -> String {
    std::fs::read_to_string(p.dir.join("log")).unwrap_or_default()
}

const WHOLE: &str = "one,word,true,string\ntwo\ntest\ntwo ends\none ends\n";

#[test]
fn it_runs_around_the_files() {
    for mode in &modes::MODES[1..] {
        let p = project("global-setup-vite", "");
        modes::passes_in(&p, mode, 1);
        assert_eq!(log(&p), WHOLE, "{mode:?}");
    }
}

/// It is the last of its project, and the run fails.
#[test]
fn a_teardown_that_throws_fails_the_run() {
    for mode in &modes::MODES[1..] {
        let p = project("global-setup-teardown", "throw new Error('made up')");
        let run = turbo_test(&p.dir, &["--reporter", "json"], mode);
        assert_eq!(run.code, Some(1), "{}", run.all());
        assert_eq!(json_report(&run)["numPassedTests"], 1, "{}", run.all());
        assert!(run.all().contains("made up"), "{}", run.all());
        assert_eq!(log(&p), WHOLE.replace("one ends\n", ""), "{mode:?}");
    }
}

/// No test runs when a setup fails; the teardowns of those before it do.
#[test]
fn a_setup_that_throws_ends_the_run() {
    for mode in &modes::MODES[1..] {
        let p = project("global-setup-throws", "");
        p.file(
            "two.js",
            "export default () => { throw new Error('made up'); };",
        );
        let run = turbo_test(&p.dir, &[], mode);
        assert_eq!(run.code, Some(1), "{}", run.all());
        assert!(run.all().contains("made up"), "{}", run.all());
        assert_eq!(log(&p), "one,word,true,string\none ends\n", "{mode:?}");
    }
}

/// What a setup prints, a process it starts and an error while the tests run are not the runner's
/// protocol; and only the projects of the chosen files are set up.
#[test]
fn a_setup_can_print_fail_later_and_take_its_time() {
    const SETUP: &str = "import { spawn, spawnSync } from 'node:child_process';
export default ({ name, provide }) => {
  globalThis.log(name + ' starts');
  process.stdout.write('a part of a line');
  console.log('x'.repeat(200000));
  spawn('sh', ['-c', 'printf more; sleep 2'], { stdio: 'inherit' });
  spawnSync('cat', [], { stdio: 'inherit' });
  process.stdin.on('data', () => {}).pause();
  provide('bytes', new Uint8Array([1, 2]));
  provide('text', Buffer.from('hi'));
  provide('port', name + 80);
  if (process.env.LATER) setTimeout(() => { throw new Error('made up') }, 20);
  return async () => { await new Promise((done) => setTimeout(done, 400)); globalThis.log(name + ' ends'); };
};
";
    const CONFIG: &str = "import { appendFileSync } from 'node:fs';
globalThis.log = (text) => appendFileSync(new URL('./log', import.meta.url), text + '\\n');
const project = (name) => ({ test: { name, include: [name + '/*.test.js'], globalSetup: ['./setup.js'] } });
export default { test: { teardownTimeout: 100, projects: [project('one'), project('two')] } };
";
    const TEST: &str = "// @vitest-environment NAME-dom
import { expect, inject, it } from 'vitest';
it('has what its project gave', async () => {
  await new Promise((done) => setTimeout(done, 200));
  expect([inject('port'), [...inject('bytes')], inject('text').toString()]).toEqual(['NAME80', [1, 2], 'hi']);
});
";
    let run = |mode: &[(&str, &str)], later: bool, args: &[&str]| {
        let p = modes::project(
            "global-setup-more",
            &[
                ("package.json", r#"{"type":"module"}"#),
                ("vitest.config.js", CONFIG),
                ("setup.js", SETUP),
                (
                    "one/a.test.js",
                    &TEST.replace("NAME-dom", "node").replace("NAME", "one"),
                ),
                (
                    "two/a.test.js",
                    &TEST.replace("NAME-dom", "happy-dom").replace("NAME", "two"),
                ),
            ],
        );
        let mut env = mode.to_vec();
        env.extend(later.then_some(("LATER", "1")));
        let run = turbo_test(&p.dir, &[args, &["--reporter", "json"]].concat(), &env);
        (
            run.code,
            json_report(&run)["numPassedTests"].clone(),
            log(&p),
        )
    };
    for mode in &modes::MODES[1..] {
        let both = "one starts\ntwo starts\ntwo ends\none ends\n";
        assert_eq!(run(mode, false, &[]), (Some(0), 2.into(), both.into()));
        let one = "one starts\none ends\n";
        assert_eq!(run(mode, true, &["one/"]), (Some(1), 1.into(), one.into()));
    }
}

/// A promise that nothing can settle ends the run, as it ends Vitest's process.
#[test]
fn a_promise_that_never_settles_does_not_hang_the_run() {
    let setup = "export default () => new Promise(() => {});";
    let teardown = "export default () => () => new Promise(() => {});";
    for mode in &modes::MODES[1..] {
        for (file, code) in [(setup, 1), (teardown, 0)] {
            let p = project("global-setup-stuck", "");
            p.file("one.ts", file);
            p.file(
                "a.test.ts",
                "import { it } from 'vitest'; it('runs', () => {});",
            );
            let run = turbo_test(&p.dir, &[], mode);
            assert_eq!(run.code, Some(code), "{mode:?} {}", run.all());
            assert!(run.all().contains("never comes"), "{}", run.all());
        }
    }
}

/// A runner that is ended while a setup works leaves no process, also when the setup opened a server.
#[test]
fn an_ended_runner_leaves_no_process() {
    for mode in &modes::MODES[1..] {
        let p = project("global-setup-ended", "");
        p.file(
            "one.ts",
            "import { createServer } from 'node:http';
export default async () => {
  await new Promise((done) => createServer().listen(0, '127.0.0.1', () => done()));
  globalThis.log(String(process.pid));
  await new Promise((done) => setTimeout(done, 700));
};",
        );
        let mut child = common::command(env!("CARGO_BIN_EXE_turbo-test"), &p.dir, &[], mode, &[])
            .spawn()
            .unwrap();
        let host = wait_for(|| log(&p).trim().parse::<i32>().ok());
        child.kill().unwrap();
        child.wait().unwrap();
        // SAFETY: signal 0 only asks whether the process is there
        wait_for(|| (unsafe { libc::kill(host, 0) } != 0).then_some(()));
    }
}

fn wait_for<T>(found: impl Fn() -> Option<T>) -> T {
    let end = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        if let Some(value) = found() {
            return value;
        }
        assert!(std::time::Instant::now() < end, "it did not come");
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}
