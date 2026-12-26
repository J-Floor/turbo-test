//! Vitest's test tags at run time: the `tags` option of `test` / `describe` (and its inheritance),
//! `@module-tag` file tags, the options of tag definitions, `--tagsFilter`, `--strictTags` and the
//! errors. The definitions are given in `TURBO_TEST_TAGS`, as the launcher hands them to the
//! runner. Every expectation was observed with vitest 5.1.2 on the same files and definitions
//! (`--reporter json`), except where a test says otherwise. A bad filter is reported per file, with
//! Vitest's message (Vitest shows it as an unhandled error of the run).
#![cfg(unix)]

mod common;
use common::{json_report, turbo_test, Project, Run};
use serde_json::Value;

const TAGS: &str = r#"[{ "name": "fast" },
  { "name": "slow", "description": "takes long" }, { "name": "unit" }, { "name": "db" }]"#;

const TESTS: &str = "import { describe, it } from 'vitest'
it('plain', () => {})
it('fast one', { tags: ['fast'] }, () => {})
it('slow one', { tags: 'slow' }, () => {})
describe('db suite', { tags: ['db'] }, () => {
  it('inherits db', () => {})
  it('db and fast', { tags: ['fast'] }, () => {})
  describe('nested', { tags: ['unit'] }, () => { it('db unit', () => {}) })
})
it.skip('skipped fast', { tags: ['fast'] }, () => {})
it.each([1, 2])('each %i', { tags: ['unit'] }, () => {})
it.fails('fails fast', { tags: ['fast'] }, () => { throw new Error('x') })
";

/// A project, and the JSON of its tag definitions.
struct Tagged(Project, String);

fn project(name: &str, tags: &str, files: &[(&str, &str)]) -> Tagged {
    let p = Project::new(name);
    for (path, text) in files {
        p.file(path, text);
    }
    Tagged(p, tags.to_string())
}

fn run_json(p: &Tagged, flags: &[&str]) -> (Run, Value) {
    let args = [&["--reporter", "json"], flags].concat();
    let run = turbo_test(&p.0.dir, &args, &[("TURBO_TEST_TAGS", &p.1)]);
    let report = json_report(&run);
    (run, report)
}

/// The report of the test file `tests`.
fn report(name: &str, tags: &str, tests: &str, flags: &[&str]) -> Value {
    run_json(&project(name, tags, &[("a.test.ts", tests)]), flags).1
}

/// The `fullName`s of the tests with `status`, over every file.
fn named(report: &Value, status: &str) -> Vec<String> {
    report["testResults"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|file| file["assertionResults"].as_array().unwrap())
        .filter(|test| test["status"] == status)
        .map(|test| test["fullName"].as_str().unwrap().to_string())
        .collect()
}

fn passed(p: &Tagged, flags: &[&str]) -> Vec<String> {
    let (run, report) = run_json(p, flags);
    assert_eq!(run.code, Some(0), "{flags:?}: {}", run.all());
    named(&report, "passed")
}

/// The first file's load-error message of a run that must fail without running a test.
fn load_error(p: &Tagged, flags: &[&str]) -> String {
    let (run, report) = run_json(p, flags);
    assert_eq!(run.code, Some(1), "{flags:?}: {}", run.all());
    assert_eq!(report["numTotalTests"], 0, "{flags:?}: {}", run.all());
    report["testResults"][0]["message"]
        .as_str()
        .unwrap()
        .to_string()
}

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}

/// `(fullName, status)` of the tests of a report.
fn outcomes(report: &Value) -> Vec<(&str, &str)> {
    let files = report["testResults"].as_array().unwrap().iter();
    files
        .flat_map(|file| file["assertionResults"].as_array().unwrap())
        .map(|t| {
            (
                t["fullName"].as_str().unwrap(),
                t["status"].as_str().unwrap(),
            )
        })
        .collect()
}

#[test]
fn tags_filter_selects_by_expression() {
    let p = project("tags-filter", TAGS, &[("a.test.ts", TESTS)]);
    let fast = ["fast one", "db suite db and fast", "fails fast"];
    // every test but the skipped one passes without a filter
    assert_eq!(passed(&p, &[]).len(), 9);
    for flags in [
        &["--tagsFilter=fast"][..],
        &["--tags-filter", "fast"],
        &["--tagsFilter", "f*"],
    ] {
        assert_eq!(passed(&p, flags), fast, "{flags:?}");
    }
    let cases: [(&str, &[&str]); 5] = [
        (
            "slow||unit",
            &["slow one", "db suite nested db unit", "each 1", "each 2"],
        ),
        (
            "db&&!unit",
            &["db suite inherits db", "db suite db and fast"],
        ),
        (
            "!fast",
            &[
                "plain",
                "slow one",
                "db suite inherits db",
                "db suite nested db unit",
                "each 1",
                "each 2",
            ],
        ),
        ("fast and not db", &["fast one", "fails fast"]),
        ("fast && slow", &[]),
    ];
    for (expression, expected) in cases {
        let flag = format!("--tagsFilter={expression}");
        assert_eq!(passed(&p, &[&flag]), expected, "{expression}");
    }
    // a repeated flag requires every expression
    let both = ["--tagsFilter=fast", "--tagsFilter=db"];
    assert_eq!(passed(&p, &both), ["db suite db and fast"]);
}

#[test]
fn filtered_out_tests_are_skipped_and_every_test_reports_its_tags() {
    let p = project("tags-report", TAGS, &[("a.test.ts", TESTS)]);
    let (_, report) = run_json(&p, &["--tagsFilter=fast"]);
    assert_eq!(report["numPassedTests"], 3);
    assert_eq!(report["numPendingTests"], 7);
    assert_eq!(report["numFailedTests"], 0);
    let skipped = named(&report, "skipped");
    assert_eq!(skipped.len(), 7);
    assert!(skipped.contains(&"plain".to_string()));
    assert!(skipped.contains(&"skipped fast".to_string()));
    let tests = report["testResults"][0]["assertionResults"]
        .as_array()
        .unwrap();
    let tags_of = |name: &str| {
        let test = tests.iter().find(|t| t["fullName"] == name).unwrap();
        test["tags"].clone()
    };
    assert_eq!(tags_of("plain"), serde_json::json!([]));
    assert_eq!(tags_of("slow one"), serde_json::json!(["slow"]));
    assert_eq!(tags_of("db suite inherits db"), serde_json::json!(["db"]));
    assert_eq!(
        tags_of("db suite db and fast"),
        serde_json::json!(["db", "fast"])
    );
    assert_eq!(
        tags_of("db suite nested db unit"),
        serde_json::json!(["db", "unit"])
    );
    assert_eq!(tags_of("each 2"), serde_json::json!(["unit"]));
}

#[test]
fn a_suite_with_no_test_left_runs_no_hooks() {
    let hooked = "import { beforeAll, describe, it } from 'vitest'
describe('hooked', { tags: ['slow'] }, () => {
  beforeAll(() => { throw new Error('hook ran') })
  it('never when filtered', () => {})
})
it('free', { tags: ['fast'] }, () => {})
";
    let p = project("tags-hooks", TAGS, &[("h.test.ts", hooked)]);
    assert_eq!(passed(&p, &["--tagsFilter=fast"]), ["free"]);
    let (run, report) = run_json(&p, &[]);
    assert_eq!(run.code, Some(1), "{}", run.all());
    assert_eq!(report["numPassedTests"], 1);
}

#[test]
fn module_tag_comments_tag_every_test_of_the_file() {
    let tags = r#"[{ "name": "db" }, { "name": "ui" }]"#;
    let tagged = "/**\n * @module-tag db\n * @module-tag ui\n */
import { it } from 'vitest'
it('in db file', () => {})
";
    let plain = "import { it } from 'vitest'\nit('in plain file', () => {})\n";
    let p = project(
        "tags-module",
        tags,
        &[("d.test.ts", tagged), ("e.test.ts", plain)],
    );
    for filter in ["--tagsFilter=db", "--tagsFilter=db&&ui"] {
        let (run, report) = run_json(&p, &[filter]);
        assert_eq!(run.code, Some(0), "{}", run.all());
        assert_eq!(named(&report, "passed"), ["in db file"]);
        assert_eq!(named(&report, "skipped"), ["in plain file"]);
    }
    let (_, report) = run_json(&p, &[]);
    let tagged_file = report["testResults"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["name"].as_str().unwrap().ends_with("d.test.ts"))
        .unwrap();
    assert_eq!(
        tagged_file["assertionResults"][0]["tags"],
        serde_json::json!(["db", "ui"])
    );
}

#[test]
fn tag_options_apply_to_the_tests_with_the_tag() {
    let tags = r#"[
  { "name": "slow", "timeout": 50 },
  { "name": "flaky", "retry": 2, "priority": 1 },
  { "name": "once", "retry": 0, "priority": 2 } ]"#;
    let tests = "import { describe, it } from 'vitest'
let flaky = 0
let both = 0
const sleep = () => new Promise((r) => setTimeout(r, 300))
it('tag timeout fails', { tags: ['slow'] }, sleep)
it('own timeout beats the tag', { tags: ['slow'], timeout: 2000 }, sleep)
it('tag retry passes', { tags: ['flaky'] }, () => { if (++flaky < 3) throw new Error('flaky') })
it('lowest priority number wins', { tags: ['once', 'flaky'] }, () => { if (++both < 3) throw new Error('both') })
describe('suite', { timeout: 2000 }, () => {
  it('tag beats suite timeout', { tags: ['slow'] }, sleep)
  it('suite timeout alone', sleep)
})
describe('tagged suite', { tags: ['slow'] }, () => { it('inherits the tag timeout', sleep) })
";
    let p = project("tags-options", tags, &[("o.test.ts", tests)]);
    let (run, report) = run_json(&p, &[]);
    assert_eq!(run.code, Some(1), "{}", run.all());
    assert_eq!(
        named(&report, "passed"),
        strings(&[
            "own timeout beats the tag",
            "tag retry passes",
            "lowest priority number wins",
            "suite suite timeout alone",
        ])
    );
    assert_eq!(
        named(&report, "failed"),
        strings(&[
            "tag timeout fails",
            "suite tag beats suite timeout",
            "tagged suite inherits the tag timeout",
        ])
    );
}

#[test]
fn a_filter_naming_an_undefined_tag_or_malformed_is_an_error() {
    let p = project("tags-bad-filter", TAGS, &[("a.test.ts", TESTS)]);
    let undefined = load_error(&p, &["--tagsFilter=nope"]);
    assert!(
        undefined.contains(
            "The tag pattern \"nope\" is not defined in the configuration. Available tags are:\n\
             - fast\n- slow: takes long\n- unit\n- db"
        ),
        "{undefined}"
    );
    let wildcard = load_error(&p, &["--tagsFilter=zz*"]);
    assert!(
        wildcard.contains("The tag pattern \"zz*\" is not defined"),
        "{wildcard}"
    );
    // strictTags does not relax a filter
    let lax = load_error(&p, &["--no-strictTags", "--tagsFilter=ghost"]);
    assert!(
        lax.contains("The tag pattern \"ghost\" is not defined"),
        "{lax}"
    );
    for (expression, message) in [
        ("fast &&", "unexpected end of expression in \"fast &&\""),
        ("(fast", "missing closing \")\" in \"(fast\""),
        ("fast)", "unexpected \")\" in \"fast)\""),
        ("fast unit", "unexpected \"unit\" in \"fast unit\""),
        // vitest's tokenizer never returns on a lone `&` / `|`: an error here
        ("fast & unit", "unexpected \"&\" in \"fast & unit\""),
    ] {
        let error = load_error(&p, &[&format!("--tagsFilter={expression}")]);
        assert!(
            error.contains(&format!("Invalid tags expression: {message}")),
            "{expression:?}: {error}"
        );
    }
}

#[test]
fn an_undefined_tag_is_an_error_unless_strict_tags_is_off() {
    let test_level = "import { it } from 'vitest'
it('ok', () => {})
it('bad', { tags: ['ghost'] }, () => {})
";
    let suite_level = "import { describe, it } from 'vitest'
describe('bad', { tags: ['ghost'] }, () => { it('x', () => {}) })
";
    let file_level = "// @module-tag ghost\nimport { it } from 'vitest'\nit('x', () => {})\n";
    for (name, source) in [
        ("test", test_level),
        ("suite", suite_level),
        ("file", file_level),
    ] {
        let p = project(
            &format!("tags-strict-{name}"),
            r#"[{ "name": "fast" }]"#,
            &[("b.test.ts", source)],
        );
        let error = load_error(&p, &[]);
        assert!(
            error.contains("The tag \"ghost\" is not defined in the configuration. Available tags are:\n- fast"),
            "{name}: {error}"
        );
        for flag in ["--no-strictTags", "--no-strict-tags", "--strictTags=false"] {
            let (run, report) = run_json(&p, &[flag]);
            assert_eq!(run.code, Some(0), "{name} {flag}: {}", run.all());
            assert_eq!(report["numFailedTests"], 0, "{}", run.all());
        }
    }
}

#[test]
fn without_definitions_every_tag_is_undefined() {
    let source = "import { it } from 'vitest'\nit('bad', { tags: ['ghost'] }, () => {})\n";
    let p = project("tags-none", "[]", &[("b.test.ts", source)]);
    let message = "The Vitest config doesn't define any \"tags\", cannot apply \"ghost\" tag for this test. See: https://vitest.dev/guide/test-tags";
    assert!(load_error(&p, &[]).contains(message));
    p.0.file(
        "b.test.ts",
        "import { it } from 'vitest'\nit('plain', () => {})\n",
    );
    let filter = load_error(&p, &["--tagsFilter=ghost"]);
    assert!(
        filter.contains("cannot apply \"ghost\" tag pattern for this test"),
        "{filter}"
    );
}

#[test]
fn skip_if_and_run_if_take_options_with_tags_and_timeout() {
    let tests = "import { it, test } from 'vitest'
const sleep = () => new Promise((r) => setTimeout(r, 300))
it.skipIf(false)('cond fast', { tags: ['fast'] }, () => {})
it.runIf(true)('cond slow', { tags: ['slow'], timeout: 50 }, sleep)
it.skipIf(true)('cond skipped', { tags: ['fast'] }, () => {})
it.runIf(false)('cond not run', { tags: ['slow'] }, () => {})
const extended = test.extend({})
extended.skip('extended skipped', { tags: ['fast'] }, () => {})
";
    let p = project("tags-conditional", TAGS, &[("c.test.ts", tests)]);
    let (run, report) = run_json(&p, &[]);
    assert_eq!(run.code, Some(1), "{}", run.all());
    assert_eq!(named(&report, "passed"), ["cond fast"]);
    assert_eq!(named(&report, "failed"), ["cond slow"]);
    assert_eq!(
        named(&report, "skipped"),
        ["cond skipped", "cond not run", "extended skipped"]
    );
    let tests = report["testResults"][0]["assertionResults"]
        .as_array()
        .unwrap();
    let tags_of =
        |name: &str| tests.iter().find(|t| t["fullName"] == name).unwrap()["tags"].clone();
    assert_eq!(tags_of("cond skipped"), serde_json::json!(["fast"]));
    assert_eq!(tags_of("extended skipped"), serde_json::json!(["fast"]));
    // the filter leaves the slow test out, so nothing fails
    assert_eq!(passed(&p, &["--tagsFilter=fast"]), ["cond fast"]);
}

#[test]
fn conditional_each_and_for_tests_have_their_tags() {
    let tests = "import { describe, it, test } from 'vitest'
test.runIf(true).each([[1, 2], [3, 4]])('run each %i %i', { tags: ['fast'] }, (a, b) => {})
it.skipIf(false).each([{ a: 'x' }])('plain each $a', { tags: ['slow'] }, () => {})
it.runIf(true).for([[1, 2]])('run for %i', { tags: ['fast'] }, ([a, b]) => {})
describe.runIf(true).each([1, 2])('suite each %i', () => { it('inner', { tags: ['slow'] }, () => {}) })
";
    let p = project("tags-conditional-each", TAGS, &[("e.test.ts", tests)]);
    assert_eq!(
        passed(&p, &["--tagsFilter=fast"]),
        ["run each 1 2", "run each 3 4", "run for 1"]
    );
    assert_eq!(
        passed(&p, &["--tagsFilter=slow"]),
        ["plain each x", "suite each 1 inner", "suite each 2 inner"]
    );
}

const OPTION_TAGS: &str = r#"[
  { "name": "off", "skip": true },
  { "name": "later", "todo": true },
  { "name": "inv", "fails": true },
  { "name": "lowprio", "skip": true, "priority": 2 },
  { "name": "hiprio", "skip": false, "priority": 1 },
  { "name": "meta", "meta": { "owner": "qa" } },
  { "name": "plain" } ]"#;

#[test]
fn tag_definitions_apply_every_test_option_of_vitest() {
    let tests = "import { describe, it } from 'vitest'
it('skipped by tag', { tags: ['off'] }, () => { throw new Error('ran') })
it('own option beats the tag', { tags: ['off'], skip: false }, () => {})
it('todo by tag', { tags: ['later'] }, () => { throw new Error('ran') })
it('fails by tag', { tags: ['inv'] }, () => { throw new Error('expected') })
it('lowest priority number wins', { tags: ['lowprio', 'hiprio'] }, () => {})
it.skipIf(false)('chain beats the tag', { tags: ['off'] }, () => {})
it.runIf(false)('runIf false', { tags: ['plain'] }, () => {})
describe('described', { tags: ['off'] }, () => { it('inherits the skip', () => { throw new Error('ran') }) })
it('reads tag meta', { tags: ['meta'] }, (ctx) => { if (ctx.task.meta.owner !== 'qa') throw new Error('no meta') })
it('own skip', { skip: true }, () => { throw new Error('ran') })
it('own todo', { todo: true }, () => {})
it('own fails', { fails: true }, () => { throw new Error('x') })
";
    let p = project("tags-modes", OPTION_TAGS, &[("t.test.ts", tests)]);
    let (run, report) = run_json(&p, &[]);
    assert_eq!(run.code, Some(0), "{}", run.all());
    assert_eq!(
        named(&report, "passed"),
        strings(&[
            "own option beats the tag",
            "fails by tag",
            "lowest priority number wins",
            "chain beats the tag",
            "reads tag meta",
            "own fails",
        ])
    );
    assert_eq!(
        named(&report, "skipped"),
        strings(&[
            "skipped by tag",
            "runIf false",
            "described inherits the skip",
            "own skip"
        ])
    );
    assert_eq!(named(&report, "todo"), ["todo by tag", "own todo"]);
}

#[test]
fn a_tag_with_only_runs_only_its_tests() {
    let tags = r#"[{ "name": "solo", "only": true }, { "name": "other" }]"#;
    let tests = "import { it } from 'vitest'
it('plain', () => {})
it('other', { tags: ['other'] }, () => {})
it('solo one', { tags: ['solo'] }, () => {})
";
    let p = project("tags-only", tags, &[("s.test.ts", tests)]);
    let (run, report) = run_json(&p, &[]);
    assert_eq!(run.code, Some(0), "{}", run.all());
    assert_eq!(named(&report, "passed"), ["solo one"]);
    assert_eq!(named(&report, "skipped"), ["plain", "other"]);
}

const MODE_TAGS: &str = r#"[
  { "name": "off", "skip": true }, { "name": "on", "skip": false }, { "name": "later", "todo": true },
  { "name": "solo", "only": true }, { "name": "inv", "fails": true }, { "name": "plain" } ]"#;

#[test]
fn a_tags_mode_merges_with_the_modes_of_the_describe_and_the_test() {
    let tests = "import { describe, it } from 'vitest'
const fail = () => { throw new Error('ran') }
it('off and later', { tags: ['off', 'later'] }, fail)
it.skip('chain skip, tag on', { tags: ['on'] }, fail)
it.todo('todo', { tags: ['plain'] })
it('no function', { tags: ['plain'] })
describe('skipped', { skip: true }, () => { it('on', { tags: ['on'] }, fail) })
";
    let report = report("tags-one-mode", MODE_TAGS, tests, &[]);
    assert_eq!(
        outcomes(&report),
        [
            ("off and later", "skipped"),
            ("chain skip, tag on", "skipped"),
            ("todo", "todo"),
            ("no function", "todo"),
            ("skipped on", "skipped"),
        ]
    );
}

#[test]
fn a_tags_only_beats_skip_and_todo() {
    let tests = "import { it } from 'vitest'
it('plain', () => {})
it.skip('chain skip', { tags: ['solo'] }, () => {})
it('off', { tags: ['off', 'solo'] }, () => {})
it('later', { tags: ['later', 'solo'] }, () => {})
it.todo('todo', { tags: ['solo'] })
it('own only false', { tags: ['solo'], only: false }, () => {})
it.only('chain only', { tags: ['off'] }, () => {})
";
    let report = report("tags-only-first", MODE_TAGS, tests, &[]);
    assert_eq!(
        outcomes(&report),
        [
            ("plain", "skipped"),
            ("chain skip", "passed"),
            ("off", "passed"),
            ("later", "passed"),
            ("todo", "failed"),
            ("own only false", "skipped"),
            ("chain only", "passed"),
        ]
    );
}

#[test]
fn a_tags_timeout_applies_to_every_kind_of_test() {
    let tags = r#"[{ "name": "fast", "timeout": 50 }]"#;
    let tests = "import { it } from 'vitest'
const sleep = () => new Promise((r) => setTimeout(r, 300))
const extended = it.extend({ page: 1 })
extended('extended', { tags: ['fast'] }, async ({ page }) => { await sleep() })
extended.fails('extended fails', { tags: ['fast'] }, async ({ page }) => { await sleep() })
extended.todo('extended todo', { tags: ['fast'] })
it.fails('fails', { tags: ['fast'] }, sleep)
";
    let report = report("tags-timeouts", tags, tests, &[]);
    assert_eq!(
        outcomes(&report),
        [
            ("extended", "failed"),
            ("extended fails", "passed"),
            ("extended todo", "todo"),
            ("fails", "passed"),
        ]
    );
}

#[test]
fn a_retry_of_0_beats_the_runs() {
    let tags = r#"[{ "name": "once", "retry": 0 }]"#;
    let tests = "import { describe, it } from 'vitest'
const flaky = () => { let runs = 0; return () => { if (runs++ < 1) throw new Error('first') } }
it('default', flaky())
it('tag', { tags: ['once'] }, flaky())
it('own', { retry: 0 }, flaky())
it('own over tag', { tags: ['once'], retry: 1 }, flaky())
describe('suite', { retry: 0 }, () => { it('inherits', flaky()) })
";
    let report = report("tags-retry-0", tags, tests, &["--retry=1"]);
    assert_eq!(
        outcomes(&report),
        [
            ("default", "passed"),
            ("tag", "failed"),
            ("own", "failed"),
            ("own over tag", "passed"),
            ("suite inherits", "failed"),
        ]
    );
}

#[test]
fn a_todo_test_has_its_tags_and_they_are_checked() {
    let tests = "import { it } from 'vitest'\nit.todo('later', { tags: ['fast'] })\n";
    let p = project("tags-todo", TAGS, &[("a.test.ts", tests)]);
    let (_, report) = run_json(&p, &[]);
    let test = &report["testResults"][0]["assertionResults"][0];
    assert_eq!(test["status"], "todo");
    assert_eq!(test["tags"], serde_json::json!(["fast"]));
    // left out by a filter it is skipped
    let (_, report) = run_json(&p, &["--tagsFilter=slow"]);
    assert_eq!(named(&report, "skipped"), ["later"]);
    p.0.file("a.test.ts", &tests.replace("fast", "ghost"));
    let error = load_error(&p, &[]);
    assert!(
        error.starts_with("The tag \"ghost\" is not defined"),
        "{error}"
    );
}

#[test]
fn meta_comes_from_the_tags_then_the_describes_then_the_test() {
    let tags = r#"[{ "name": "m", "meta": { "a": "tag", "b": "tag", "c": "tag" } },
  { "name": "n", "meta": { "a": "low", "d": [1] }, "priority": 2 }]"#;
    let tests = "import { describe, expect, it } from 'vitest'
it('none', () => {})
it('tags', { tags: ['m', 'n'] }, () => {})
describe('outer', { meta: { b: 'outer', c: 'outer' } }, () => {
  describe('inner', { meta: { c: 'inner' } }, () => {
    it('all', { tags: ['m'], meta: { own: true } }, ({ task }) => {
      expect({ ...task.suite.meta }).toEqual({ b: 'outer', c: 'inner' })
      task.meta.late = 'set by the test'
    })
    it.skip('skipped', () => {})
  })
})
";
    let report = report("tags-meta", tags, tests, &[]);
    let tests = report["testResults"][0]["assertionResults"].as_array();
    let meta: Vec<&Value> = tests.unwrap().iter().map(|t| &t["meta"]).collect();
    assert_eq!(
        meta,
        [
            &serde_json::json!({}),
            &serde_json::json!({ "a": "low", "b": "tag", "c": "tag", "d": [1] }),
            &serde_json::json!({ "a": "tag", "b": "outer", "c": "inner", "own": true, "late": "set by the test" }),
            &serde_json::json!({ "b": "outer", "c": "inner" }),
        ]
    );
    assert_eq!(report["numPassedTests"], 3);
}

/// (a reused isolate has run its setup files before it gets to a file)
#[test]
fn an_undefined_tag_has_vitests_message_and_an_undefined_module_tag_stops_the_import() {
    let config = "export default { test: { setupFiles: ['./setup.ts'] } }\n";
    let tags = r#"[{ "name": "fast" }]"#;
    let mark = "import { appendFileSync } from 'node:fs'\nappendFileSync('ran.log', 'x')\n";
    let setup = mark.replace("ran.log", "setup.log");
    let message =
        "The tag \"ghost\" is not defined in the configuration. Available tags are:\n- fast";
    let module = format!("// @module-tag ghost\n{mark}");
    let test = "import { it } from 'vitest'\nit('bad', { tags: ['ghost'] }, () => {})\n";
    for (name, source, set_up) in [("module", module.as_str(), false), ("test", test, true)] {
        let files = [
            ("vitest.config.ts", config),
            ("setup.ts", setup.as_str()),
            ("a.test.ts", source),
        ];
        let p = project(&format!("tags-undefined-{name}"), tags, &files);
        let env = [("TURBO_TEST_TAGS", tags), ("TURBO_REUSE_ISOLATE", "1")];
        for reuse in [false, true] {
            let env = &env[..1 + usize::from(reuse)];
            let run = turbo_test(&p.0.dir, &["--reporter", "json"], env);
            let report = json_report(&run);
            assert_eq!(run.code, Some(1), "{name} {reuse}: {}", run.all());
            assert_eq!(report["testResults"][0]["message"], message, "{reuse}");
            assert!(!p.0.path("ran.log").exists(), "{name} {reuse}");
            let ran = std::fs::remove_file(p.0.path("setup.log")).is_ok();
            assert_eq!(ran, set_up || reuse, "{name} {reuse}");
        }
    }
}
