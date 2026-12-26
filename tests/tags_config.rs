//! Vitest's test tags, read from the config (`test.tags`, `test.tagsFilter`, `test.strictTags`),
//! end to end. The config is parsed, not run: what cannot be read is an error, never a guess. The
//! tests that pass were observed with vitest 5.1.2 on the same files.
#![cfg(unix)]

mod common;
use common::{json_report, turbo_test, Project, Run};
use serde_json::Value;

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
fn a_config_tags_filter_must_be_an_array() {
    let config = "export default { test: { tags: [{ name: 'a' }], tagsFilter: 'a' } }\n";
    let p = project("tags-config-string", config, &[("a.test.ts", UNTAGGED)]);
    let run = turbo_test(&p.dir, &["--reporter", "json"], &[]);
    assert_eq!(run.code, Some(1), "{}", run.all());
    let message = "test.tagsFilter must be an array of expression strings";
    assert!(run.all().contains(message), "{}", run.all());
}

#[test]
fn a_tag_whose_definition_cannot_be_read_is_an_error_of_its_tests() {
    let source = "import { it } from 'vitest'\nit('live', { tags: ['live'] }, () => {})\n";
    for (name, config, message) in [
        (
            "computed",
            "const LIVE = process.env.LIVE\nexport default { test: { tags: [{ name: 'live', skip: !LIVE }] } }\n",
            "test.tags: tag `live` option `skip` is `!LIVE`, which this runner cannot evaluate (it parses the config and does not run it); write a literal value",
        ),
        (
            "unknown",
            "export default { test: { tags: [{ name: 'live', shuffle: true }] } }\n",
            "test.tags: tag `live` option `shuffle` is not an option this runner applies to tagged tests; remove it",
        ),
        (
            "type",
            "export default { test: { tags: [{ name: 'live', skip: 'yes' }] } }\n",
            "test.tags: tag `live` option `skip` must be true or false, not \"yes\"",
        ),
    ] {
        let p = project(&format!("tags-unreadable-{name}"), config, &[("l.test.ts", source)]);
        for flags in [&[][..], &["--no-strictTags"]] {
            let error = load_error(&p, flags);
            assert!(error.starts_with("Cannot read the tag \"live\" from the config: vitest.config.ts:"), "{error}");
            assert!(error.contains(message), "{name}: {error}");
        }
        let error = load_error(&p, &["--tagsFilter=live"]);
        assert!(error.starts_with("Cannot read the tag"), "{error}");
        p.file("l.test.ts", UNTAGGED);
        assert_eq!(passed(&p, &[]), ["plain"], "{name}");
    }
}

#[test]
fn a_function_config_with_numeric_separators_is_read() {
    let config = "export default defineConfig(() => ({ test: { tags: [{ name: 'host', timeout: 600_000, skip: false }] } }))\n";
    let source = "import { it } from 'vitest'\nit('host', { tags: ['host'] }, () => {})\n";
    let p = project("tags-function-config", config, &[("h.test.ts", source)]);
    assert_eq!(passed(&p, &["--tagsFilter=host"]), ["host"]);
}

#[test]
fn only_the_test_options_of_the_exported_config_hold_tags() {
    let source = "import { it } from 'vitest'\nit('plain', () => {})\n";
    for (name, config) in [
        ("plugin", "const story = (o: any) => ({ name: 'story' })\n\
            export default { plugins: [story({ tags: { only: ['x'] }, tagsFilter: 'x' })], test: {} }"),
        ("provide", "export default { test: { provide: { tags: 'x' } } }"),
        ("define", "export default { define: { META: { tags: ['x'] } }, test: {} }"),
        ("constant", "const meta = { tags: ['x'] }\nexport default { define: { M: JSON.stringify(meta) } }"),
        ("undefined", "export default { test: { tags: undefined, tagsFilter: undefined } }"),
    ] {
        let p = project(&format!("tags-elsewhere-{name}"), config, &[("a.test.ts", source)]);
        assert_eq!(passed(&p, &[]), ["plain"], "{name}");
    }
    // and one elsewhere does not hide the real ones
    let config = "const p = (o: any) => ({ name: 'p' })\n\
        export default { plugins: [p({ tags: [{ name: 'other' }], strictTags: false })], test: { tags: [{ name: 'a' }] } }";
    let tagged = "import { it } from 'vitest'\nit('t', { tags: ['a'] }, () => {})\n";
    let p = project("tags-elsewhere-too", config, &[("a.test.ts", tagged)]);
    assert_eq!(passed(&p, &[]), ["t"]);
    p.file("a.test.ts", &tagged.replace("'a'", "'other'"));
    assert!(load_error(&p, &[]).starts_with("The tag \"other\" is not defined"));
}

#[test]
fn wrong_tag_definitions_are_startup_errors() {
    let source = "import { it } from 'vitest'\nit('plain', () => {})\n";
    let cases = [
        ("{ name: 'a' }, { name: 'a' }", "Tag name \"a\" is already defined in \"test.tags\". Tag names must be unique."),
        ("{ name: '' }", "Each tag defined in \"test.tags\" must have a \"name\" property, received: {\"name\":\"\"}"),
        ("{ name: 'a b' }", "Tag name \"a b\" is invalid. Tag names cannot contain spaces."),
        ("{ name: 'a*' }", "Tag name \"a*\" is invalid. Tag names cannot contain \"!\", \"*\", \"&\", \"|\", \"(\", or \")\"."),
        ("{ name: 'and' }", "Tag name \"and\" is invalid. Tag names cannot be a logical operator like \"and\", \"or\", \"not\"."),
        ("{ name: 'a', priority: -1 }", "Tag \"a\": priority must be a non-negative number."),
    ];
    for (index, (tags, message)) in cases.into_iter().enumerate() {
        let config = format!("export default {{ test: {{ tags: [{tags}] }} }}");
        let name = format!("tags-wrong-{index}");
        let p = project(&name, &config, &[("a.test.ts", source)]);
        let run = turbo_test(&p.dir, &["--reporter", "json"], &[]);
        assert_eq!(run.code, Some(1), "{tags}: {}", run.all());
        assert!(run.all().contains(message), "{tags}: {}", run.all());
        assert!(!run.all().contains("numTotalTests"), "{}", run.all());
    }
}

const TAGGED: &str = "import { it } from 'vitest'
it('t', { tags: ['a'] }, () => {})
it('plain', () => {})
";
const UNTAGGED: &str = "import { it } from 'vitest'\nit('plain', () => {})\n";

/// What a config that this runner only parses must give.
enum Expected {
    /// The same tests pass as in Vitest.
    Passes(&'static [&'static str]),
    /// The run does not start: another `tagsFilter` may apply.
    Stops,
    /// The test with a tag is an error.
    TagFault,
}
use Expected::{Passes, Stops, TagFault};

const BOTH: &[&str] = &["t", "plain"];
const SMOKE: &str = "{ test: { tags: [{ name: 'a' }, { name: 'smoke' }], tagsFilter: ['smoke'] } }";
const TAGS: &str = "{ test: { tags: [{ name: 'a' }, { name: 'smoke' }] } }";
const HELPERS: &str = "import { defineConfig, mergeConfig } from 'vitest/config'\n";

/// Run each `(name, config, x.ts, tests, expected)`; `SMOKE` and `TAGS` stand for the constants.
fn check_configs(cases: &[(&str, &str, &str, &str, Expected)]) {
    for (name, config, imported, tests, expected) in cases {
        let config = config.replace("SMOKE", SMOKE).replace("TAGS", TAGS);
        let config = config.replace("HELPERS;", HELPERS);
        let imported = imported.replace("TAGS", TAGS);
        let files = [("a.test.ts", *tests), ("x.ts", imported.as_str())];
        let p = project(&format!("tags-parsed-{name}"), &config, &files);
        match expected {
            Passes(names) => assert_eq!(passed(&p, &[]), *names, "{name}"),
            Stops => {
                let run = turbo_test(&p.dir, &["--reporter", "json"], &[]);
                assert_eq!(run.code, Some(1), "{name}: {}", run.all());
                let message = "cannot read test.tagsFilter from the config: vitest.config.ts:";
                assert!(run.all().contains(message), "{name}: {}", run.all());
                assert!(
                    run.all().contains("Pass --tagsFilter "),
                    "{name}: {}",
                    run.all()
                );
            }
            TagFault => {
                let error = load_error(&p, &[]);
                let start = "Cannot read the tag \"a\" from the config: vitest.config.ts:";
                assert!(error.starts_with(start), "{name}: {error}");
            }
        }
    }
}

/// (`Passes` is what vitest 5.1.2 gives. It passes every test of the others too, and stops at
/// none of them.)
#[test]
fn a_part_that_is_not_followed_never_leaves_a_test_out() {
    let none = "export default {}\n";
    check_configs(&[
        // several returns
        ("er-filter", "HELPERS;export default defineConfig(({ mode }) => { if (mode !== 'smoke') return {}; return SMOKE })", none, UNTAGGED, Stops),
        ("er-tagged", "HELPERS;const common = { define: {} }; export default defineConfig(({ mode }) => { if (mode !== 'smoke') return common; return SMOKE })", none, TAGGED, Stops),
        ("er-import", "HELPERS;import x from './x'; export default defineConfig(({ mode }) => { if (mode !== 'smoke') return x; return SMOKE })", "export default TAGS", TAGGED, Stops),
        ("er-importskip", "HELPERS;import x from './x'; export default defineConfig(({ mode }) => { if (mode !== 'smoke') return x; return { test: { tags: [{ name: 'a', skip: true }] } } })", "export default TAGS", TAGGED, TagFault),
        ("er-strict", "HELPERS;import x from './x'; export default defineConfig(({ mode }) => { if (mode !== 'smoke') return x; return { test: { strictTags: false } } })", none, TAGGED, TagFault),
        ("innerfn", "HELPERS;export default defineConfig(({ mode }) => { function smoke() { return SMOKE }; if (mode === 'smoke') return smoke(); return {} })", none, UNTAGGED, Stops),
        ("loop", "HELPERS;export default defineConfig(({ mode }) => { for (const m of ['smoke']) { if (m !== mode) continue; return SMOKE } return {} })", none, UNTAGGED, Stops),
        // calls of other functions
        ("pick", "const pick = (m: string, o: any) => { if (m === 'smoke') return o; return {} }; export default pick('x', SMOKE)", none, UNTAGGED, Stops),
        ("pickimp", "import x from './x'; export default x('x', SMOKE)", "export default (m: string, o: any) => m === 'smoke' ? o : {}", UNTAGGED, Stops),
        // something imported after the value
        ("imp-aftercfg", "import x from './x'; export default { ...SMOKE, ...x }", "export default TAGS", TAGGED, Stops),
        ("imp-after", "import x from './x'; export default { test: { ...SMOKE.test, ...x } }", "export default { tagsFilter: ['a'] }", TAGGED, Stops),
        ("imp-skiptag", "import x from './x'; export default { test: { tags: [{ name: 'a', skip: true }], ...x } }", "export default TAGS.test", TAGGED, TagFault),
        ("imp-strict", "import x from './x'; export default { test: { strictTags: false, ...x } }", "export default { strictTags: true }", TAGGED, TagFault),
        // conditions
        ("and", "export default { test: { ...TAGS.test, ...(process.env.NOPE && { tagsFilter: ['smoke'] }) } }", none, TAGGED, Stops),
        ("ternary", "export default { test: { tags: [{ name: 'a' }], ...(process.env.NOPE ? { strictTags: false } : {}) } }", none, TAGGED, TagFault),
        ("split", "export default { test: { tags: [{ name: 'smoke' }], tagsFilter: process.env.NOPE?.split(',') } }", none, UNTAGGED, Stops),
        // a change after the definition
        ("change", "const c: any = SMOKE; delete c.test.tagsFilter; export default c", none, TAGGED, Stops),
    ]);
}

#[test]
fn a_config_that_is_followed_gives_what_vitest_does() {
    let none = "export default {}\n";
    check_configs(&[
        ("let", "let config = { test: { tags: [{ name: 'a' }], tagsFilter: ['a'] } }; export default config", none, TAGGED, Passes(&["t"])),
        ("asdefault", "const config = { test: { tags: [{ name: 'a' }], tagsFilter: ['a'] } }; export { config as default }", none, TAGGED, Passes(&["t"])),
        ("iife", "export default (() => { const y = 1; return { test: { tags: [{ name: 'a' }], tagsFilter: ['a'] } } })()", none, TAGGED, Passes(&["t"])),
        ("names", "const tags = [{ name: 'a' }], f = ['a']; export default { test: { tags, tagsFilter: f } }", none, TAGGED, Passes(&["t"])),
        ("alias", "import { mergeConfig as m } from 'vitest/config'; export default m({ define: {} }, TAGS)", none, TAGGED, Passes(BOTH)),
        // the filter of another config, or of an overridden one, does not count
        ("other", "HELPERS;import x from './x'; export const lib = SMOKE; export default mergeConfig(x, TAGS)", none, TAGGED, Passes(BOTH)),
        ("base", "HELPERS;import x from './x'; const base = SMOKE; export default mergeConfig(x, { ...base, ...TAGS })", none, TAGGED, Passes(BOTH)),
    ]);
}

/// A `var` is `undefined` until its line runs, if it runs at all.
#[test]
fn a_var_is_read_only_where_it_is_certainly_set() {
    let none = "export default {}\n";
    check_configs(&[
        ("varblock", "if (process.env.NOPE) { var extra: any = SMOKE.test } export default { test: { ...TAGS.test, ...extra } }", none, TAGGED, Stops),
        ("varblockfn", "HELPERS;export default defineConfig(({ mode }) => { if (mode === 'smoke') { var extra: any = SMOKE.test } return { test: { ...TAGS.test, ...extra } } })", none, TAGGED, Stops),
        ("varfor", "for (const m of [] as any[]) { var extra: any = SMOKE.test } export default { test: { ...TAGS.test, ...extra } }", none, TAGGED, Stops),
        ("vartry", "try { null!.x; var extra: any = SMOKE.test } catch {} export default { test: { ...TAGS.test, ...extra } }", none, TAGGED, Stops),
        ("varlate", "const c = { test: { ...TAGS.test, ...late } }; var late: any = SMOKE.test; export default c", none, TAGGED, Stops),
        ("varhoisted", "const c = { test: { ...TAGS.test, ...get() } }; var late: any = SMOKE.test; function get() { return { ...late } } export default c", none, TAGGED, Stops),
        ("varskip", "if (process.env.NOPE) { var t: any = [{ name: 'a', skip: true }] } export default { test: { strictTags: false, tags: t } }", none, TAGGED, TagFault),
        ("varstrict", "if (process.env.NOPE) { var s: any = { strictTags: false } } export default { test: { tags: [{ name: 'b' }], ...s } }", none, TAGGED, TagFault),
        ("varok", "var extra: any = { tagsFilter: ['a'] }; export default { test: { ...TAGS.test, ...extra } }", none, TAGGED, Passes(&["t"])),
    ]);
}

/// What the file does with a part of the config but read it may change it.
#[test]
fn a_config_that_is_used_elsewhere_is_unknown() {
    let changes = [
        ("alias", "const t = c.test; t.tagsFilter = ['a']"),
        ("object", "const o = { c }; o.c.test.tagsFilter = ['a']"),
        ("copy", "const o = { ...c }; o.test.tagsFilter = ['a']"),
        (
            "returned",
            "const get = () => c; get().test.tagsFilter = ['a']",
        ),
        (
            "mutfn",
            "const off = (o: any) => { o.test.tagsFilter = undefined }; off(c)",
        ),
        (
            "foreach",
            "[c].forEach((o) => { delete o.test.tagsFilter })",
        ),
        ("destrmut", "const { test } = c; test.tagsFilter = ['a']"),
        (
            "condmut",
            "(process.env.NOPE ? {} as any : c).test.tagsFilter = ['a']",
        ),
        ("forofmut", "for (c.test.tagsFilter of [['a']]) {}"),
    ];
    let configs = changes.map(|(name, change)| {
        (
            name,
            format!("const c: any = SMOKE; {change}; export default c"),
        )
    });
    let cases: Vec<_> = configs
        .iter()
        .map(|(name, config)| (*name, config.as_str(), "", TAGGED, Stops))
        .collect();
    check_configs(&cases);
}

#[test]
fn a_filter_named_in_a_string_stops_the_run() {
    check_configs(&[
        ("compkey", "const k = 'tagsFilter'; export default { test: { ...TAGS.test, [k]: ['a'] } }", "", UNTAGGED, Stops),
        ("fromentries", "export default { test: { ...TAGS.test, ...Object.fromEntries([['tagsFilter', ['a']]]) } }", "", UNTAGGED, Stops),
        ("jsonparse", "export default { test: { ...TAGS.test, ...JSON.parse('{\"tagsFilter\":[\"a\"]}') } }", "", UNTAGGED, Stops),
        ("defprop", "const t: any = TAGS.test; Object.defineProperty(t, 'tagsFilter', { value: ['a'], enumerable: true }); export default { test: t }", "", UNTAGGED, Stops),
    ]);
}

#[test]
fn a_generator_does_not_return_its_config() {
    check_configs(&[
        ("gen", "function* g() { return SMOKE.test } export default { test: { ...TAGS.test, ...g() } }", "", TAGGED, Stops),
        ("genexpr", "const g = function* () { return SMOKE.test }; export default { test: { ...TAGS.test, ...g() } }", "", TAGGED, Stops),
    ]);
}

#[test]
fn only_merge_config_takes_a_second_config() {
    check_configs(&[(
        "merge2nd",
        "HELPERS;export default (defineConfig as any)(TAGS, SMOKE)",
        "",
        TAGGED,
        Passes(BOTH),
    )]);
}

/// Whether undefined tags are allowed matters only to a test that has one.
#[test]
fn an_unread_strictness_is_an_error_of_the_tests_with_an_undefined_tag() {
    let ghost = TAGGED.replace("'a'", "'ghost'");
    for (name, config) in [
        ("value", "const S = !!process.env.NOPE\nexport default { test: { tags: [{ name: 'a' }], strictTags: S } }"),
        ("project", "export default { test: { tags: [{ name: 'a' }], projects: [{ test: { name: 'one', include: ['a.test.ts'], strictTags: false } }] } }"),
        ("spread", "const more = [{ test: { name: 'one', include: ['a.test.ts'], strictTags: false } }]\nexport default { test: { tags: [{ name: 'a' }], projects: [...more] } }"),
    ] {
        let p = project(&format!("tags-strictness-{name}"), config, &[("a.test.ts", TAGGED)]);
        assert_eq!(passed(&p, &[]), BOTH, "{name}");
        p.file("a.test.ts", &ghost);
        let error = load_error(&p, &[]);
        assert!(error.starts_with("Cannot read the tag \"ghost\" from the config: "), "{name}: {error}");
        if name != "spread" {
            assert!(error.contains("test.strictTags: vitest.config.ts:"), "{name}: {error}");
            assert_eq!(passed(&p, &["--no-strictTags"]), BOTH, "{name}");
            let error = load_error(&p, &["--strictTags"]);
            assert!(error.starts_with("The tag \"ghost\" is not defined"), "{name}: {error}");
        }
    }
}

/// The definitions are only needed by a test with a tag, wherever the tag was written.
#[test]
fn unread_definitions_are_an_error_of_the_tests_with_a_tag() {
    let config =
        "const T = process.env.T; export default { test: { tags: [{ name: 'a', skip: !T }] } }";
    let imported = "import { it } from 'vitest'\nexport const slow = (n: string, f: any) => it(n, { tags: ['a'] }, f)\n";
    check_configs(&[
        (
            "use-import",
            config,
            imported,
            "import { slow } from './x'\nslow('t', () => {})\n",
            TagFault,
        ),
        (
            "use-spread",
            config,
            imported,
            "import { it } from 'vitest'\nconst o = { tags: ['a'] }\nit('t', { ...o }, () => {})\n",
            TagFault,
        ),
        (
            "use-comment",
            config,
            imported,
            "// @module-tag a\nimport { it } from 'vitest'\nit('t', () => {})\n",
            TagFault,
        ),
        ("use-none", config, imported, UNTAGGED, Passes(&["plain"])),
        (
            "use-none-map",
            "export default { test: { tags: ['a'].map((name) => ({ name })) } }",
            imported,
            UNTAGGED,
            Passes(&["plain"]),
        ),
    ]);
}

#[test]
fn the_command_line_replaces_a_setting_that_cannot_be_read() {
    let config = "export default ({ mode }: any) => { if (mode === 'x') return { test: { tagsFilter: ['smoke'], strictTags: false } }; return {} }";
    let p = project("tags-parsed-flags", config, &[("a.test.ts", UNTAGGED)]);
    let run = turbo_test(&p.dir, &["--reporter", "json"], &[]);
    assert_eq!(run.code, Some(1), "{}", run.all());
    assert!(run.all().contains("cannot read test."), "{}", run.all());
    let run = turbo_test(&p.dir, &["--tagsFilter=!nope*"], &[]);
    assert!(!run.all().contains("cannot read test."), "{}", run.all());
}
