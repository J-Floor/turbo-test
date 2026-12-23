//! The human reporters print while the run goes on: what had finished stands in the output of a
//! run that was killed, and files beside each other print their tests as these finish.
#![cfg(unix)]

mod common;
use common::{command, turbo_test, Project, Run};
use std::process::Stdio;
use std::time::{Duration, Instant};

/// A test that ends the run from outside (`process.kill` refuses to).
const KILLED: &str = "import { execFileSync } from 'node:child_process';\n\
     it('killed', () => {\n\
     \x20 console.log('never shown');\n\
     \x20 execFileSync('kill', ['-9', String(process.pid)]);\n\
     });\n";

fn run(p: &Project, reporter: &str, more: &[(&str, &str)]) -> Run {
    let mut env = vec![
        ("NO_COLOR", "1"),
        ("TURBO_LEGACY_REPORTER", "0"),
        ("TURBO_JOBS", "1"),
    ];
    env.extend(more);
    let args: &[&str] = if reporter == "agent" {
        env.push(("AI_AGENT", "a-robot"));
        &[]
    } else {
        &["--reporter", reporter]
    };
    turbo_test(&p.dir, args, &env)
}

/// The lines of stdout without the banner and the times.
fn lines(r: &Run) -> Vec<String> {
    let time = |word: &&str| !word.ends_with("ms");
    let line = |l: &str| l.split(' ').filter(time).collect::<Vec<_>>().join(" ");
    r.stdout.lines().skip(3).map(line).collect()
}

#[test]
fn a_killed_run_has_printed_the_tests_that_finished() {
    let p = Project::new("live-killed");
    p.file(
        "fruit.test.js",
        &format!(
            "import {{ describe, expect, it }} from 'vitest';\n\
             console.log('basket');\n\
             it('pear', () => {{ console.log('sweet'); }});\n\
             it('plum', () => {{ expect(1).toBe(2); }});\n\
             it.skip('fig', () => {{}});\n\
             it.todo('kiwi');\n\
             let n = 0;\n\
             describe('sour', () => {{\n\
             \x20 it('lemon', {{ retry: 1 }}, () => {{ if (n++ < 1) throw new Error('once'); }});\n\
             \x20 it('lime', {{ repeats: 1 }}, () => {{}});\n\
             \x20 it('noted', (ctx) => {{ ctx.skip('no juice'); }});\n\
             \x20 it('marked', async ({{ annotate }}) => {{ await annotate('a note'); }});\n\
             }});\n{KILLED}"
        ),
    );
    let r = run(&p, "verbose", &[]);
    assert_eq!(r.code, None, "{}", r.all());
    assert_eq!(
        lines(&r),
        [
            "stdout | fruit.test.js",
            "basket",
            "",
            "stdout | fruit.test.js > pear",
            "sweet",
            "",
            " ✓ fruit.test.js > pear",
            " × fruit.test.js > plum",
            "   → expected 1 to be 2 // Object.is equality",
            " ↓ fruit.test.js > fig",
            " □ fruit.test.js > kiwi",
            " ✓ fruit.test.js > sour > lemon (retry x1)",
            " ✓ fruit.test.js > sour > lime (repeat x1)",
            " ↓ fruit.test.js > sour > noted [no juice]",
            " ✓ fruit.test.js > sour > marked",
            "",
            "   ❯ fruit.test.js:12:48 notice",
            "     ↳ a note",
            "",
        ],
        "{}",
        r.all()
    );
    let r = run(&p, "dot", &[]);
    assert_eq!(r.code, None, "{}", r.all());
    assert!(r.stdout.ends_with("sweet\n\n·x--··-·"), "{}", r.all());
}

/// `default` and the agent reporter print a file once it has ended.
#[test]
fn a_killed_run_has_printed_the_files_that_ended() {
    let p = Project::new("live-killed-file");
    let import = "import { it } from 'vitest';\n";
    // the larger file runs first
    let bad = "it('plum', () => { throw new Error('sour'); });\n";
    p.file(
        "a.test.js",
        &format!("{import}// the first file\n// {}\n{bad}", "-".repeat(200)),
    );
    p.file("b.test.js", &format!("{import}{KILLED}"));
    for reporter in ["default", "agent"] {
        let r = run(&p, reporter, &[]);
        assert_eq!(r.code, None, "{}", r.all());
        let want = [" ❯ a.test.js (1 test | 1 failed)", "   × plum"];
        assert_eq!(lines(&r), want, "{}", r.all());
    }
}

/// Each test waits for the one before it, in the other file.
#[test]
fn files_beside_each_other_print_their_tests_as_they_finish() {
    let p = Project::new("live-beside");
    let file = |own: [usize; 2]| {
        let step = |n: usize| {
            format!(
                "it('step {n}', () => {{\n\
                 \x20 while (!existsSync('step-{}')) execFileSync('sleep', ['0.02']);\n\
                 }});\n\
                 it('mark {n}', () => {{ writeFileSync('step-{n}', ''); }});\n",
                n - 1
            )
        };
        format!(
            "import {{ it }} from 'vitest';\n\
             import {{ execFileSync }} from 'node:child_process';\n\
             import {{ existsSync, writeFileSync }} from 'node:fs';\n{}{}",
            step(own[0]),
            step(own[1])
        )
    };
    p.file("step-0", "");
    p.file("a.test.js", &file([1, 3]));
    p.file("b.test.js", &file([2, 4]));
    let r = run(&p, "verbose", &[("TURBO_JOBS", "2")]);
    assert_eq!(r.code, Some(0), "{}", r.all());
    let steps: Vec<_> = lines(&r)
        .into_iter()
        .filter(|l| l.contains("step"))
        .collect();
    let want = ["a", "b", "a", "b"].iter().zip(1..);
    let want: Vec<_> = want
        .map(|(f, n)| format!(" ✓ {f}.test.js > step {n}"))
        .collect();
    assert_eq!(steps, want, "{}", r.all());
}

#[test]
fn concurrent_tests_print_in_the_order_they_finish() {
    let p = Project::new("live-concurrent");
    p.file(
        "a.test.js",
        "import { describe, it } from 'vitest';\n\
         const after = (ms) => new Promise((done) => setTimeout(done, ms));\n\
         describe.concurrent('race', () => {\n\
         \x20 it('last', () => after(60));\n\
         \x20 it('first', () => after(5));\n\
         \x20 it('second', () => after(30));\n\
         });\n",
    );
    let r = run(&p, "verbose", &[]);
    let want = ["first", "second", "last"].map(|t| format!(" ✓ a.test.js > race > {t}"));
    assert_eq!(lines(&r)[..3], want, "{}", r.all());
}

/// Under isolate reuse a file with an error that is no assertion runs again in a fresh isolate, and
/// a file that does not load is tried again.
#[test]
fn a_file_that_runs_again_prints_its_tests_once() {
    let p = Project::new("live-again");
    p.file(
        "a.test.js",
        "import { appendFileSync } from 'node:fs';\n\
         import { it } from 'vitest';\n\
         appendFileSync('runs', 'a');\n\
         it('good', () => { console.log('said once'); });\n\
         it('bad', () => { throw new TypeError('no fruit'); });\n\
         it('after', () => {});\n",
    );
    p.file(
        "b.test.js",
        "import { appendFileSync } from 'node:fs';\n\
         appendFileSync('runs', 'b');\n\
         console.log('starts ' + Math.random());\n\
         throw new Error('does not load');\n",
    );
    for (reporter, bad) in [("verbose", " × a.test.js > bad"), ("default", "   × bad")] {
        p.file("runs", "");
        let r = run(&p, reporter, &[("TURBO_REUSE_ISOLATE", "1")]);
        let runs = std::fs::read_to_string(p.path("runs")).unwrap();
        assert!(runs.matches('a').count() > 1, "{runs} {}", r.all());
        assert!(runs.matches('b').count() > 1, "{runs} {}", r.all());
        let lines = lines(&r);
        for once in ["said once", "starts ", bad] {
            let times = lines.iter().filter(|l| l.starts_with(once)).count();
            assert_eq!(times, 1, "{once}: {}", r.all());
        }
        for test in ["good", "after"] {
            let times = lines
                .iter()
                .filter(|l| l.contains('✓') && l.ends_with(test))
                .count();
            assert_eq!(times, 1, "{test}: {}", r.all());
        }
    }
}

/// A test's output stands before its line, a hook's where the hook ran.
#[test]
fn console_output_stands_with_its_test() {
    let p = Project::new("live-console");
    p.file(
        "a.test.js",
        "import { afterAll, beforeAll, describe, it } from 'vitest';\n\
         describe('box', () => {\n\
         \x20 beforeAll(() => { console.log('opened'); });\n\
         \x20 afterAll(() => { console.log('closed'); });\n\
         \x20 it('one', async () => {\n\
         \x20   console.log('early');\n\
         \x20   await new Promise((done) => setTimeout(done, 5));\n\
         \x20   console.log('late');\n\
         \x20 });\n\
         \x20 it('two', () => {});\n\
         \x20 describe('', () => { it('unnamed', () => {}); });\n\
         });\n\
         it.skip('three', () => {});\n",
    );
    let r = run(&p, "verbose", &[]);
    let block = |task: &str, text: &str| {
        let head = format!("stdout | a.test.js > {task}");
        [head, text.to_string(), String::new()]
    };
    let line = |task: &str| [format!(" ✓ a.test.js > {task}")];
    let want = [
        &block("box", "opened")[..],
        &block("box > one", "early"),
        &block("box > one", "late"),
        &line("box > one"),
        &line("box > two"),
        &line("box >  > unnamed"),
        &block("box", "closed"),
        &[" ↓ a.test.js > three".to_string()],
    ]
    .concat();
    assert_eq!(lines(&r)[..want.len()], want, "{}", r.all());
}

/// Isolate reuse gives a file the globals of the one before it: a failure that these cause goes away
/// in the file's second run, and so does all that the first one said.
#[test]
fn a_run_that_passes_shows_no_failure() {
    let p = Project::new("live-left");
    // the largest file runs first
    let left = format!("// {}\nglobalThis.left = 1;\n", "-".repeat(500));
    let import = "import { beforeAll, describe, expect, it } from 'vitest';\n";
    p.file(
        "a.test.js",
        &format!("{import}{left}it('leaves', () => {{}});\n"),
    );
    p.file(
        "b.test.js",
        &format!(
            "{import}it('first', () => {{}});\n\
             it('clean', () => {{ console.log('left is ' + globalThis.left); expect(globalThis.left).toBe(undefined); }});\n\
             if (globalThis.left) it('only then', () => {{ console.log('gone'); }});\n\
             it('typed', () => {{ if (globalThis.left) throw new TypeError('left over'); }});\n\
             it('last', () => {{ console.log('end ' + Math.random()); }});\n"
        ),
    );
    p.file(
        "c.test.js",
        &format!(
            "{import}describe('box', () => {{\n\
             \x20 beforeAll(() => {{ if (globalThis.left) throw new Error('left over'); }});\n\
             \x20 it('one', () => {{}});\n\
             \x20 it('two', () => {{}});\n\
             }});\n"
        ),
    );
    let r = run(&p, "verbose", &[("TURBO_REUSE_ISOLATE", "1")]);
    assert_eq!(r.code, Some(0), "{}", r.all());
    let words = |l: String| {
        l.split_once(" 0.")
            .map_or(l.clone(), |(word, _)| word.into())
    };
    let lines: Vec<String> = lines(&r).into_iter().map(words).collect();
    let want = [
        " ✓ a.test.js > leaves",
        " ✓ b.test.js > first",
        "stdout | b.test.js > clean",
        "left is undefined",
        "",
        " ✓ b.test.js > clean",
        " ✓ b.test.js > typed",
        "stdout | b.test.js > last",
        "end",
        "",
        " ✓ b.test.js > last",
        " ✓ c.test.js > box > one",
        " ✓ c.test.js > box > two",
        "",
    ];
    assert_eq!(lines[..want.len()], want, "{}", r.all());
}

/// An isolate without memory is stopped: what its tests seem to do then is no result.
#[test]
fn nothing_is_printed_once_the_heap_is_full() {
    let p = Project::new("live-heap");
    p.file(
        "a.test.js",
        "import { it } from 'vitest';\n\
         it('fine', () => {});\n\
         it('eats', async () => {\n\
         \x20 const kept = [];\n\
         \x20 for (;;) {\n\
         \x20   kept.push(new Array(1e5).fill({}));\n\
         \x20   if (kept.length % 5 === 0) await new Promise((done) => setTimeout(done, 0));\n\
         \x20 }\n\
         }, 1000);\n\
         it('after', () => { console.log('not true'); });\n",
    );
    let r = run(&p, "verbose", &[("TURBO_MAX_HEAP_MB", "64")]);
    assert_eq!(r.code, Some(1), "{}", r.all());
    assert!(r.stderr.contains("heap out of memory"), "{}", r.all());
    assert_eq!(lines(&r)[..2], [" ✓ a.test.js > fine", ""], "{}", r.all());
}

/// The agent reporter keeps quiet about a test that passed, also when the file is given up later.
#[test]
fn the_agent_shows_no_output_of_a_test_that_passed() {
    let p = Project::new("live-agent");
    p.file(
        "a.test.js",
        "import { it } from 'vitest';\n\
         console.log('of the file');\n\
         it('good', () => { console.log('of a good test'); });\n\
         it('never', () => new Promise(() => {}), 0);\n",
    );
    let r = run(&p, "agent", &[]);
    assert_eq!(r.code, Some(1), "{}", r.all());
    assert!(r.stdout.contains("of the file\n"), "{}", r.all());
    assert!(!r.stdout.contains("of a good test"), "{}", r.all());
}

/// What a test, or its child, writes to stdout itself comes behind the lines before it.
#[test]
fn raw_writes_keep_their_place() {
    let p = Project::new("live-raw");
    p.file(
        "a.test.js",
        "import { it } from 'vitest';\n\
         import { execFileSync } from 'node:child_process';\n\
         import { writeSync } from 'node:fs';\n\
         const turn = () => new Promise((done) => setTimeout(done, 0));\n\
         for (let n = 0; n < 50; n++) it('t' + n, async () => {\n\
         \x20 console.log('log'.padEnd(6000, 'x')); await turn();\n\
         \x20 if (n % 10 === 0) execFileSync('echo', ['raw'], { stdio: 'inherit' });\n\
         \x20 else if (n % 2) process.stdout.write('raw\\n');\n\
         \x20 else writeSync(1, 'raw\\n');\n\
         });\n",
    );
    let r = run(&p, "verbose", &[]);
    assert_eq!(r.code, Some(0), "{}", r.all().replace('x', ""));
    let word = |l: &String| l.trim_start().split([' ', 'x']).next().map(str::to_string);
    let mut words: Vec<String> = lines(&r).iter().filter_map(word).collect();
    words.retain(|w| ["log", "raw", "✓"].contains(&w.as_str()));
    assert_eq!(words, ["log", "raw", "✓"].repeat(50));
}

/// Tests that print more than a pipe holds, with 0.5 s for each.
fn talkative(name: &str, more: &str) -> (Project, std::process::Child) {
    let p = Project::new(name);
    let source = "import { it } from 'vitest';\n\
         import { writeSync } from 'node:fs';\n\
         const after = (ms) => new Promise((done) => setTimeout(done, ms));\n\
         for (let n = 0; n < 4; n++) it('talks ' + n, async () => {\n\
         \x20 for (let i = 0; i < 10; i++) { console.log('x'.repeat(10000)); await after(1); }\n\
         });\n\
         it('writes', async () => { process.stdout.write('raw one\\n'); await after(1); });\n";
    p.file("a.test.js", &format!("{source}{more}"));
    let child = command(
        env!("CARGO_BIN_EXE_turbo-test"),
        &p.dir,
        &["--reporter", "verbose", "--testTimeout", "500"],
        &[("NO_COLOR", "1"), ("TURBO_LEGACY_REPORTER", "0")],
        &[],
    )
    .stdout(Stdio::piped())
    .stderr(Stdio::null())
    .spawn()
    .unwrap();
    (p, child)
}

#[test]
fn a_reader_that_pauses_fails_no_test() {
    let more = "it('writes more', async () => { writeSync(1, 'raw two\\n'); await after(1); });\n";
    let (_p, child) = talkative("live-paused", more);
    std::thread::sleep(Duration::from_secs(3));
    let out = child.wait_with_output().unwrap();
    let text = String::from_utf8(out.stdout).unwrap();
    assert_eq!(out.status.code(), Some(0), "{}", text.replace('x', ""));
    assert_eq!(text.matches(&"x".repeat(10000)).count(), 40);
    assert_eq!(text.matches(" ✓ a.test.js > talks").count(), 4);
    assert!(text.contains("6 passed (6)"));
    let at = |part: &str| text.find(part).unwrap_or_else(|| panic!("no {part}"));
    assert!(at("> talks 3") < at("raw one\n"));
    assert!(at("raw one\n") < at("> writes ") && at("> writes ") < at("raw two\n"));
    assert!(at("raw two\n") < at("> writes more"));
}

#[test]
fn a_reader_that_is_gone_ends_no_run() {
    let (_p, mut child) = talkative("live-closed", "");
    drop(child.stdout.take());
    let start = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if start.elapsed() > Duration::from_secs(60) {
            child.kill().unwrap();
            panic!("the run hangs");
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(status.code(), Some(0));
}
