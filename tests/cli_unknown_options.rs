//! An option turbo-test does not know is an error, as in vitest 5.1.2 (`CACError: Unknown option`),
//! and nothing runs: a misspelled filter used to be warned about and ignored, running every test.
#![cfg(unix)]

mod common;
use common::{turbo_test, Project};

fn project() -> Project {
    let p = Project::new("cli-unknown-options");
    p.with_esbuild();
    p.file("package.json", "{}\n");
    p.file(
        "a.test.js",
        "test('a', () => { require('node:fs').writeFileSync('ran.txt', 'yes'); })\n",
    );
    p
}

#[test]
fn an_unknown_or_unsupported_option_stops_the_run() {
    let p = project();
    for (args, message) in [
        (
            vec!["--tags-filter !live"],
            "turbo-test: Unknown option `--tags-filter !live`\n",
        ),
        (
            vec!["--tagsFiltr", "x"],
            "turbo-test: Unknown option `--tagsFiltr`\n",
        ),
        (
            vec!["--typecheck"],
            "turbo-test: option `--typecheck` is a Vitest option that turbo-test does not support\n",
        ),
        (
            vec!["--exclude", "a.test.js"],
            "turbo-test: option `--exclude` is a Vitest option that turbo-test does not support\n",
        ),
        (
            vec!["--testTimeout"],
            "turbo-test: option `--testTimeout` value is missing\n",
        ),
    ] {
        let r = turbo_test(&p.dir, &args, &[]);
        assert_eq!(r.code, Some(1), "{args:?}\n{}", r.all());
        assert_eq!(r.stderr, message, "{args:?}");
        assert!(!p.path("ran.txt").exists(), "{args:?} ran the tests");
    }
}

#[test]
fn the_options_turbo_test_accepts_still_run() {
    let p = project();
    let r = turbo_test(
        &p.dir,
        &[
            "run",
            "--reporter=json",
            "--maxWorkers",
            "1",
            "--silent",
            "--bail",
            "1",
            "a.test.js",
        ],
        &[],
    );
    assert_eq!(r.code, Some(0), "{}", r.all());
    assert!(p.path("ran.txt").exists(), "{}", r.all());
}

/// Run one file whose two tests leave a mark each; the exit code and the marks.
fn marks(args: &[&str]) -> (Option<i32>, String) {
    let p = project();
    p.file(
        "a.test.js",
        "const fs = require('node:fs');\n\
         test('one', () => { fs.appendFileSync('ran.txt', 'one;'); console.log('said'); });\n\
         test('two', async () => { fs.appendFileSync('ran.txt', 'two;'); await new Promise((r) => setTimeout(r, 300)); });\n",
    );
    let r = turbo_test(&p.dir, args, &[]);
    let ran = std::fs::read_to_string(p.path("ran.txt")).unwrap_or_default();
    (r.code, ran)
}

#[test]
fn every_spelling_of_an_option_takes_effect() {
    let both = (Some(0), "one;two;".to_string());
    for args in [
        &["--test-timeout=50"][..],
        &["--test-timeout", "50"],
        &["--testTimeout=50"],
    ] {
        assert_eq!(marks(args).0, Some(1), "{args:?}");
    }
    for args in [
        &["--test-name-pattern=one"][..],
        &["-t=one"],
        &["-ut", "one"],
    ] {
        assert_eq!(marks(args), (Some(0), "one;".to_string()), "{args:?}");
    }
    // a pattern that starts with a dash: no test matches it, so none runs
    assert_eq!(marks(&["-t=--foo"]), (Some(0), String::new()));
    assert_eq!(marks(&["-u", "all"]), both);
    assert_eq!(
        marks(&["--silent", "passed-only"]),
        (Some(1), String::new())
    );
    assert_eq!(marks(&["nothing-here"]).0, Some(1));
    for args in [
        &["--pass-with-no-tests", "nothing-here"][..],
        &["--passWithNoTests=true", "nothing-here"],
    ] {
        assert_eq!(marks(args).0, Some(0), "{args:?}");
    }
    assert_eq!(
        marks(&["--passWithNoTests=false", "nothing-here"]).0,
        Some(1)
    );
    assert_eq!(marks(&["a.test.js", "--", "--nope", "-t", "one"]), both);
    for args in [
        &["--watch=false", "--isolate=false", "--globals=false"][..],
        &["--run=", "--coverage=", "--no-coverage", "--no-silent"],
        &["--coverage.enabled=false", "--watch", "false", "-c="],
    ] {
        assert_eq!(marks(args), both, "{args:?}");
    }
}

#[test]
fn a_switch_turned_off_undoes_the_earlier_one() {
    let p = project();
    p.file("a.test.js", "test('a', () => { console.log('said'); });\n");
    let said = |args: &[&str]| turbo_test(&p.dir, args, &[]).all().contains("said");
    assert!(!said(&["--silent"]));
    for off in ["--silent=false", "--no-silent"] {
        assert!(said(&["--silent", off]), "{off}");
    }
}
