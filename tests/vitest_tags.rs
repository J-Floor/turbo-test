//! Vitest's test tags end to end: the `tags` option of `test` / `describe` (and its inheritance),
//! `@module-tag` file tags, the config's tag definitions and their `timeout` / `retry` options,
//! `--tagsFilter` (and the config's `tagsFilter`), `strictTags` and the errors. Every expectation
//! below was observed with vitest 5.1.2 on the same fixture (`--reporter json`), except where a
//! test says otherwise. A bad filter is reported per file, with Vitest's message (Vitest shows it
//! as an unhandled error of the run, with an empty file message).
#![cfg(unix)]

mod common;
use common::{json_report, turbo_test, Project, Run};
use serde_json::Value;

const CONFIG: &str = "export default { test: { tags: [{ name: 'fast' }, \
    { name: 'slow', description: 'takes long' }, { name: 'unit' }, { name: 'db' }] } }\n";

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

fn project(name: &str, config: &str, files: &[(&str, &str)]) -> Project {
    let p = Project::new(name);
    p.file("vitest.config.ts", config);
    for (path, text) in files {
        p.file(path, text);
    }
    p
}

fn run_json(p: &Project, flags: &[&str]) -> (Run, Value) {
    let mut args = vec!["--reporter", "json"];
    args.extend_from_slice(flags);
    let run = turbo_test(&p.dir, &args, &[]);
    let report = json_report(&run);
    (run, report)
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

fn passed(p: &Project, flags: &[&str]) -> Vec<String> {
    let (run, report) = run_json(p, flags);
    assert_eq!(run.code, Some(0), "{flags:?}: {}", run.all());
    named(&report, "passed")
}

/// The first file's load-error message of a run that must fail without running a test.
fn load_error(p: &Project, flags: &[&str]) -> String {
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

#[test]
fn tags_filter_selects_by_expression() {
    let p = project("tags-filter", CONFIG, &[("a.test.ts", TESTS)]);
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
    let p = project("tags-report", CONFIG, &[("a.test.ts", TESTS)]);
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
    let p = project("tags-hooks", CONFIG, &[("h.test.ts", hooked)]);
    assert_eq!(passed(&p, &["--tagsFilter=fast"]), ["free"]);
    let (run, report) = run_json(&p, &[]);
    assert_eq!(run.code, Some(1), "{}", run.all());
    assert_eq!(report["numPassedTests"], 1);
}

#[test]
fn config_tags_filter_applies_until_the_flag_replaces_it() {
    let config = "export default { test: { tags: [{ name: 'fast' }, { name: 'db' }], \
        tagsFilter: ['db'] } }\n";
    let tests = "import { it } from 'vitest'
it('db one', { tags: ['db'] }, () => {})
it('fast one', { tags: ['fast'] }, () => {})
";
    let p = project("tags-config-filter", config, &[("c.test.ts", tests)]);
    assert_eq!(passed(&p, &[]), ["db one"]);
    assert_eq!(passed(&p, &["--tagsFilter=fast"]), ["fast one"]);
    // the flags replace the config's filter (they are not added to it)
    let flags = ["--tagsFilter=db", "--tagsFilter=fast"];
    assert!(passed(&p, &flags).is_empty());
}

#[test]
fn module_tag_comments_tag_every_test_of_the_file() {
    let config = "export default { test: { tags: [{ name: 'db' }, { name: 'ui' }] } }\n";
    let tagged = "/**\n * @module-tag db\n * @module-tag ui\n */
import { it } from 'vitest'
it('in db file', () => {})
";
    let plain = "import { it } from 'vitest'\nit('in plain file', () => {})\n";
    let p = project(
        "tags-module",
        config,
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
    let config = "export default { test: { tags: [
  { name: 'slow', timeout: 50 },
  { name: 'flaky', retry: 2, priority: 1 },
  { name: 'once', retry: 0, priority: 2 },
] } }\n";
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
    let p = project("tags-options", config, &[("o.test.ts", tests)]);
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
    let p = project("tags-bad-filter", CONFIG, &[("a.test.ts", TESTS)]);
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
            "export default { test: { tags: [{ name: 'fast' }] } }\n",
            &[("b.test.ts", source)],
        );
        let error = load_error(&p, &[]);
        assert!(
            error.contains("The tag \"ghost\" is not defined in the configuration. Available tags are:\n- fast"),
            "{name}: {error}"
        );
        for flag in ["--no-strictTags", "--no-strict-tags"] {
            let (run, report) = run_json(&p, &[flag]);
            assert_eq!(run.code, Some(0), "{name} {flag}: {}", run.all());
            assert_eq!(report["numFailedTests"], 0, "{}", run.all());
        }
    }
}

#[test]
fn strict_tags_false_in_the_config_allows_undefined_tags() {
    let source = "import { it } from 'vitest'\nit('bad', { tags: ['ghost'] }, () => {})\n";
    let p = project(
        "tags-strict-config",
        "export default { test: { tags: [{ name: 'fast' }], strictTags: false } }\n",
        &[("b.test.ts", source)],
    );
    assert_eq!(passed(&p, &[]), ["bad"]);
    assert_eq!(passed(&p, &["--tagsFilter=fast"]), Vec::<String>::new());
}

#[test]
fn a_config_without_tags_rejects_every_tag() {
    let source = "import { it } from 'vitest'\nit('bad', { tags: ['ghost'] }, () => {})\n";
    let p = project(
        "tags-no-config",
        "export default { test: {} }\n",
        &[("b.test.ts", source)],
    );
    let error = load_error(&p, &[]);
    assert!(
        error.contains(
            "The Vitest config doesn't define any \"tags\", cannot apply \"ghost\" tag for this test. See: https://vitest.dev/guide/test-tags"
        ),
        "{error}"
    );
    let untagged = "import { it } from 'vitest'\nit('plain', () => {})\n";
    let p = project(
        "tags-no-config-filter",
        "export default { test: {} }\n",
        &[("b.test.ts", untagged)],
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
    let p = project("tags-conditional", CONFIG, &[("c.test.ts", tests)]);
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
fn a_config_tags_filter_must_be_an_array_and_tags_must_be_literal() {
    let source = "import { it } from 'vitest'\nit('a', () => {})\n";
    for (name, config, message) in [
        (
            "string",
            "export default { test: { tags: [{ name: 'a' }], tagsFilter: 'a' } }\n",
            "test.tagsFilter must be an array of expression strings",
        ),
        (
            "ident",
            "const tags = [{ name: 'a' }]\nexport default { test: { tags } }\n",
            "test.tags must be an array of object literals",
        ),
        (
            "spread",
            "export default { test: { tags: [...base] } }\n",
            "test.tags must be an array of object literals",
        ),
    ] {
        let p = project(
            &format!("tags-config-{name}"),
            config,
            &[("a.test.ts", source)],
        );
        let run = turbo_test(&p.dir, &["--reporter", "json"], &[]);
        assert_eq!(run.code, Some(1), "{name}: {}", run.all());
        assert!(run.all().contains(message), "{name}: {}", run.all());
    }
}
