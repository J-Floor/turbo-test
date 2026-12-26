//! Unit tests for `tags_config.rs`: the config forms of vitest's `tags`, `tagsFilter` and
//! `strictTags`.

use super::*;

fn config(source: &str) -> Result<TagsConfig, String> {
    read(source, Path::new("vitest.config.ts"))
}

/// The `test.tags` definitions of `export default { test: { <body> } }`.
fn defs(body: &str) -> serde_json::Value {
    let source = format!("export default {{ test: {{ {body} }} }}");
    let json = config(&source).unwrap().definitions.expect("a tags list");
    serde_json::from_str(&json).unwrap()
}

fn rejected(body: &str) -> String {
    config(&format!("export default {{ test: {{ {body} }} }}")).expect_err("wrong in Vitest too")
}

fn known(source: &str) -> TagsConfig {
    config(source).unwrap_or_else(|error| panic!("{source}: {error}"))
}

#[test]
fn definitions_read_name_description_and_options() {
    let defs = defs(
        "tags: [
        { name: 'fast' },
        { name: \"slow\", description: 'takes long', timeout: 30000, priority: 2 },
        { 'name': `flaky`, retry: 2, repeats: 3, meta: { owner: 'qa' } },
    ]",
    );
    assert_eq!(defs.as_array().unwrap().len(), 3);
    assert_eq!(defs[0], serde_json::json!({ "name": "fast" }));
    assert_eq!(
        defs[1],
        serde_json::json!({ "name": "slow", "description": "takes long", "timeout": 30000.0, "priority": 2.0 })
    );
    assert_eq!(
        defs[2],
        serde_json::json!({ "name": "flaky", "retry": 2.0, "repeats": 3.0, "meta": { "owner": "qa" } })
    );
}

#[test]
fn definitions_keep_infinity_for_the_runtime() {
    assert_eq!(
        defs("tags: [{ name: 'free', timeout: Infinity }]")[0]["timeout"],
        "Infinity"
    );
}

#[test]
fn definitions_read_only_their_own_top_level_keys() {
    let defs = defs("tags: [{ name: 'a', description: 'timeout: 5, retry: 9', meta: { timeout: 1, retry: 2 } }]");
    assert_eq!(
        defs[0],
        serde_json::json!({ "name": "a", "description": "timeout: 5, retry: 9", "meta": { "timeout": 1.0, "retry": 2.0 } })
    );
}

#[test]
fn definitions_take_every_test_option_of_vitest() {
    let defs = defs(
        "tags: [{ name: 'live', description: 'd', priority: 1, timeout: 600_000, retry: 2, repeats: 3,
            concurrent: true, skip: true, only: false, todo: false, fails: true,
            meta: { owner: 'qa', list: [1, 'x', null, -2], nested: { ok: true } } }]",
    );
    assert_eq!(
        defs[0],
        serde_json::json!({ "name": "live", "description": "d", "priority": 1.0, "timeout": 600000.0,
            "retry": 2.0, "repeats": 3.0, "concurrent": true, "skip": true, "only": false,
            "todo": false, "fails": true,
            "meta": { "owner": "qa", "list": [1.0, "x", null, -2.0], "nested": { "ok": true } } })
    );
}

#[test]
fn definitions_decode_every_kind_of_escape() {
    let defs =
        defs(r#"tags: [{ name: 'it\'s,"ok"', description: "a\r\n\t\0\x41\u0042\u{43}\\" }]"#);
    assert_eq!(defs[0]["name"], "it's,\"ok\"");
    assert_eq!(defs[0]["description"], "a\r\n\t\0ABC\\");
}

#[test]
fn non_ascii_config_text_is_read() {
    let source = "const café = 'é'\n// naïve — ünïcode\nexport default { test: { tags: [{ name: 'données', description: '日本語' }], tagsFilter: ['données'] } }";
    let tags = config(source).unwrap();
    assert!(tags.definitions.unwrap().contains("données"));
    assert_eq!(tags.filter, ["données"]);
}

#[test]
fn comments_may_sit_anywhere() {
    let source = "export default { test: { /* a */ tags /* b */ : /* c */ [ // d\n\
        { name: 'a', // note\n timeout: 5 /* e */ }, // f\n\
        /* g */ { name: 'b' } // h\n ], tagsFilter: [ // i\n 'a' // j\n ] } }";
    let tags = config(source).unwrap();
    let defs: serde_json::Value = serde_json::from_str(&tags.definitions.unwrap()).unwrap();
    assert_eq!(defs[0], serde_json::json!({ "name": "a", "timeout": 5.0 }));
    assert_eq!(defs[1], serde_json::json!({ "name": "b" }));
    assert_eq!(tags.filter, ["a"]);
}

#[test]
fn regex_literals_and_templates_do_not_hide_the_tags() {
    let source = "const a = /^@\\//, b = /\\/*/, c = /['\"]/, d = `x${`y${1}`}z`, e = \"/*\"\n\
        export default { test: { include: [/['\"`]/.source], tags: [{ name: 'a' }], \
        tagsFilter: ['a'], strictTags: false } }";
    let tags = config(source).unwrap();
    assert_eq!(tags.definitions.as_deref(), Some(r#"[{"name":"a"}]"#));
    assert_eq!(tags.filter, ["a"]);
    assert!(tags.strict_off);
}

#[test]
fn quoted_keys_are_found() {
    let source = "export default { 'test': { \"tags\": [{ 'name': 'a' }], 'tagsFilter': ['a'], \"strictTags\": false } }";
    let tags = config(source).unwrap();
    assert_eq!(tags.definitions.as_deref(), Some(r#"[{"name":"a"}]"#));
    assert_eq!(tags.filter, ["a"]);
    assert!(tags.strict_off);
}

#[test]
fn only_a_literal_false_turns_strict_tags_off() {
    for (body, off) in [
        ("strictTags: false", true),
        ("strictTags: (false)", true),
        ("strictTags: true", false),
        ("", false),
    ] {
        let source = format!("export default {{ test: {{ {body} }} }}");
        assert_eq!(config(&source).unwrap().strict_off, off, "{body}");
    }
    assert!(
        !config("// strictTags: false\nexport default {}")
            .unwrap()
            .strict_off
    );
}

#[test]
fn nothing_is_found_where_there_are_no_tag_keys() {
    assert_eq!(
        config("export default { test: {} }"),
        Ok(TagsConfig::default())
    );
    let source =
        "const tags = []\n// tags: [{ name: 'old' }]\n/* tags: oops */\nconst s = 'tags: nope'\n\
        export default { test: { tags: [{ name: 'real' }] } }";
    assert_eq!(
        config(source).unwrap().definitions.as_deref(),
        Some(r#"[{"name":"real"}]"#)
    );
    let empty = "export default { test: { fileTags: [], tags: [] } }";
    assert_eq!(config(empty), Ok(TagsConfig::default()));
}

#[test]
fn a_config_that_does_not_parse_is_an_error_only_when_it_mentions_tags() {
    assert_eq!(config("export default {"), Ok(TagsConfig::default()));
    let error = config("export default { test: { tags: [ } }").unwrap_err();
    assert!(
        error.starts_with("could not parse the config to read its tags"),
        "{error}"
    );
}

#[test]
fn definitions_that_are_not_literal_are_a_fault() {
    let unfollowed =
        "is code that this runner does not follow (it parses the config and does not run it)";
    for (body, message) in [
        ("tags: someTags", unfollowed),
        ("tags", unfollowed),
        ("tags: names.map((name) => ({ name }))", "(not an array literal)"),
        ("tags: [...base]", "(a tag definition must be an object literal)"),
        ("tags: [shared]", "(a tag definition must be an object literal)"),
        ("tags: [tag('b')]", "(a tag definition must be an object literal)"),
        ("tags: [{ name }]", "(a tag definition property must be `key: value`)"),
        ("tags: [{ ...x }]", "(a tag definition property must be `key: value`)"),
        ("tags: [{ name() {} }]", "(a tag definition property must be `key: value`)"),
        ("tags: [{ [dynamic]: 1, name: 'b' }]", "(a tag definition property must be `key: value`)"),
        ("tags: [{ name: PREFIX + 'b' }]", "tag `#1` option `name` is `PREFIX + 'b'`, which this runner cannot evaluate"),
        ("tags: [{ name: `a${b}` }]", "tag `#1` option `name` is ``a${b}``"),
        ("tags: [{ name: 'b', timeout: 5 * 1000 }]", "tag `b` option `timeout` is `5 * 1000`"),
        ("tags: [{ name: 'live', skip: !LIVE }]", "tag `live` option `skip` is `!LIVE`, which this runner cannot evaluate (it parses the config and does not run it); write a literal value"),
        ("tags: [{ name: 'b', meta: { k: process.env.K } }]", "tag `b` option `meta` is `{ k: process.env.K }`"),
        ("tags: [{ name: 'b', meta: { ...k } }]", "tag `b` option `meta` is `{ ...k }`"),
        ("tags: [{ name: 'b', meta: { k } }]", "tag `b` option `meta` is `{ k }`"),
        ("tags: [{ name: 'b', skip: 1 }]", "tag `b` option `skip` must be true or false, not 1.0"),
        ("tags: [{ name: 'b', timeout: '5' }]", "tag `b` option `timeout` must be a number, not \"5\""),
        ("tags: [{ name: 'b', retry: { count: 2 } }]", "tag `b` option `retry` must be a number"),
        ("tags: [{ name: 'b', retry: Infinity }]", "tag `b` option `retry` must be a number"),
        ("tags: [{ name: 'b', shuffle: true }]", "tag `b` option `shuffle` is not an option this runner applies"),
        ("tags: [{ name: 'b', tags: ['c'] }]", "tag `b` option `tags` is not an option"),
        ("tags: [{ timeout: 5 }]", "tag #1 needs a `name`"),
    ] {
        let source = format!("export default {{ test: {{\n{body} }} }}");
        let read = known(&source);
        let fault = read.fault.expect(body);
        assert!(fault.starts_with("vitest.config.ts:2:"), "{body}: {fault}");
        assert!(fault.contains(message), "{body}: {fault}");
        assert_eq!(read.definitions, None, "{body}");
        // the others are still known
        let more = source.replace("tags: [", "tags: [{ name: 'a' }, ");
        if more != source {
            assert_eq!(known(&more).definitions.as_deref(), Some(r#"[{"name":"a"}]"#), "{body}");
        }
    }
}

#[test]
fn a_function_config_returning_the_object_is_read() {
    let source = "const LIVE = 1\nexport default defineConfig(() => ({ test: { tags: [{ name: 'host', timeout: 600_000 }] } }))";
    assert_eq!(
        config(source).unwrap().definitions.as_deref(),
        Some(r#"[{"name":"host","timeout":600000.0}]"#)
    );
}

#[test]
fn tags_filter_must_be_an_array_of_literals() {
    for body in [
        "tagsFilter: someVariable",
        "tagsFilter",
        "tagsFilter: [expr]",
        "tagsFilter: [`a${b}`]",
        "tagsFilter: process.env.TAGS?.split(',')",
    ] {
        let read = known(&format!("export default {{ test: {{ {body} }} }}"));
        let fault = read.filter_fault.expect(body);
        assert!(
            fault.starts_with("vitest.config.ts:1:26 ")
                || fault.starts_with("vitest.config.ts:1:38 "),
            "{body}: {fault}"
        );
    }
    for body in ["tagsFilter: 'db && !slow'", "tagsFilter: 'a'"] {
        assert_eq!(rejected(body), FILTER_NOT_ARRAY);
    }
    let source = "export default { test: { tagsFilter: [\"a || b\", 'c, d', `e`] } }";
    assert_eq!(known(source).filter, ["a || b", "c, d", "e"]);
}

#[test]
fn strict_tags_that_are_not_a_literal_are_a_fault() {
    for body in ["strictTags: falsey", "strictTags: !true", "strictTags"] {
        let read = known(&format!("export default {{ test: {{ {body} }} }}"));
        assert!(read.strict_fault.is_some() && !read.strict_off, "{body}");
    }
}

#[test]
fn the_exported_config_is_found_in_every_form() {
    let test = "test: { tags: [{ name: 'a' }], tagsFilter: ['a'], strictTags: false }";
    for source in [
        format!("export default defineConfig({{ {test} }})"),
        format!("export default defineConfig(async () => ({{ {test} }}))"),
        format!("import v from 'vite'\nexport default v.defineConfig(({{ mode }}) => {{ const y = 1; return {{ {test} }} }})"),
        format!("export default function () {{ const {test_name}; return {{ test }} }}", test_name = test.replacen("test:", "test =", 1)),
        format!("const config = {{ {test} }} satisfies UserConfig\nexport default config"),
        format!("let config = {{ {test} }}\nexport default (config as any)"),
        format!("const config = {{ {test} }}\nexport {{ other, config as default }}"),
        format!("const make = function () {{ return {{ {test} }} }}\nexport default make()"),
        format!("function make() {{ return {{ {test} }} }}\nexport default {{ ...make(), plugins: [] }}"),
        format!("export default (() => {{ const y = 1; return {{ {test} }} }})()"),
        format!("module.exports = {{ {test} }}"),
        format!("const {{ defineConfig }} = require('vitest/config')\nmodule.exports = defineConfig({{ {test} }})"),
        format!("const base = {{ {test} }}\nexport default {{ ...base, plugins: [] }}"),
        format!("const base = {{ {test} }}\nexport default {{ test: {{ ...base.test }} }}"),
        format!("import {{ mergeConfig as m }} from 'vitest/config'\nexport default m({{ define: {{}} }}, {{ {test} }}, false)"),
        format!("const f = () => {{ if (x) return 1; return 2 }}\nexport default {{ {test} }}"),
        format!("export default () => {{ const f = () => {{ return 1 }}; return {{ {test} }} }}"),
        format!("process.env.TZ = 'UTC'\nexport default {{ {test} }}"),
        "const own = { tagsFilter: ['a'], strictTags: false, tags: [{ name: 'b' }] }\nexport default { test: { ...own, tags: [{ name: 'a' }] } }".to_string(),
        "const tags = [{ name: 'a' }], f = ['a'], s = false\nexport default { test: { tags, tagsFilter: f, strictTags: s } }".to_string(),
        "const a = { name: 'a' }\nexport default { test: { tags: [a], tagsFilter: ['a'], strictTags: false } }".to_string(),
        // names that are only read, however far that goes
        format!("const c = {{ {test} }}, more = {{ x: [c] }}\nexport const other = () => more\nexport default {{ ...c }}"),
        format!("const c = {{ {test} }}, copy = {{ ...c }}\nmodule.exports = copy"),
        format!("function make() {{ return c }}\nconst c = {{ {test} }}\nexport default make()"),
        format!("var c = {{ {test} }}\nexport default defineConfig(() => ({{ ...c }}))"),
        format!("export default () => {{ var c = {{ {test} }}; return c }}"),
    ] {
        let expected = TagsConfig {
            definitions: Some(r#"[{"name":"a"}]"#.to_string()),
            filter: vec!["a".to_string()],
            strict_off: true,
            ..TagsConfig::default()
        };
        assert_eq!(config(&source), Ok(expected), "{source}");
    }
}

/// Every other form: nothing is taken from it, and each setting the file names is a fault.
#[test]
fn a_part_that_is_not_followed_leaves_its_settings_unknown() {
    let test = "test: { tags: [{ name: 'a' }], tagsFilter: ['a'], strictTags: false }";
    let own = test.trim_start_matches("test: ");
    for source in [
        format!("import {{ 'defineConfig' as d }} from 'vitest/config'\nexport default d({{ {test} }})"),
        format!("import * as v from 'vitest/config'\nexport default v.a.defineConfig({{ {test} }})"),
        format!("import {{ loadEnv }} from 'vite'\nexport default loadEnv({{ {test} }})"),
        format!("const [defineConfig] = require('vitest/config')\nmodule.exports = defineConfig({{ {test} }})"),
        format!("const {{ 'defineConfig': d }} = require('vitest/config')\nmodule.exports = d({{ {test} }})"),
        "export default { test: { [`tags${x}`]: [], [`tagsFilter${x}`]: ['a'], [`strictTags${x}`]: false } }".to_string(),
        format!("export default (e) => {{ if (e) return {{ {test} }}; return {{}} }}"),
        format!("export default (e) => {{ if (e) return {{}}; return {{ {test} }} }}"),
        format!("export default (e) => {{ if (e) {{ return {{ {test} }} }} }}"),
        format!("export default (e) => {{ if (e) return {{}}; else return {{ {test} }} }}"),
        format!("export default () => {{ try {{ return {{ {test} }} }} catch {{}} }}"),
        format!("export default (e) => {{ switch (e) {{ case 1: return {{ {test} }} }} }}"),
        format!("export default (e) => {{ for (const x of e) {{ if (x) return {{ {test} }} }} return {{}} }}"),
        format!("export default (e) => {{ function f() {{ return {{ {test} }} }}; if (e) return f(); return {{}} }}"),
        format!("const pick = (e, o) => {{ if (e) return o; return {{}} }}\nexport default pick(1, {{ {test} }})"),
        format!("const pick = (o) => o\nexport default pick({{ {test} }})"),
        format!("import x from './x'\nexport default x({{ {test} }})"),
        format!("import {{ defineConfig }} from './x'\nexport default defineConfig({{ {test} }})"),
        format!("export default Object.assign({{}}, {{ {test} }})"),
        format!("export default CI ? {{ {test} }} : {{}}"),
        format!("export default CI && {{ {test} }}"),
        format!("export default await Promise.resolve({{ {test} }})"),
        format!("export default {{ test: {{ ...(CI && {own}) }} }}"),
        format!("export default {{ test: {{ ...(CI ? {own} : {{}}) }} }}"),
        format!("export default {{ get test() {{ return {own} }} }}"),
        format!("export default {{ test() {{ return {own} }} }}"),
        format!("export default {{ __proto__: {{ {test} }} }}"),
        format!("export default {{ {test}, [key]: 1 }}"),
        format!("export default {{ {test}, ...more }}"),
        format!("import x from './x'\nexport default {{ {test}, ...x }}"),
        format!("import x from './x'\nexport default {{ test: {{ ...{own}, ...x }} }}"),
        format!("class C {{ test = {own} }}\nexport default new C()"),
        format!("exports.default = {{ {test} }}"),
        format!("module.exports = {{}}\nmodule.exports = {{ {test} }}\nchange(module)"),
        format!("module.exports = {{ {test} }}\nmodule.exports.test.tags = []"),
        format!("const c = {{ {test} }}\nmodule.exports = c\nmodule.exports.other = c.test\nmodule.exports.other.tagsFilter = []"),
        format!("if (CI) module.exports = {{ {test} }}"),
        format!("let c = {{}}\nc = {{ {test} }}\nexport default c"),
        format!("var c = {{ {test} }}\nvar c = {{}}\nexport default c"),
        format!("const c = {{}}\nc.test = {own}\nexport default c"),
        format!("const c = {{ {test} }}\ndelete c.test\nexport default c"),
        format!("const c = {{ {test} }}\nc['test'].tags.push({{}})\nexport default c"),
        format!("const c = {{ {test} }}\n;(c as any).test!.tagsFilter = []\nexport default c"),
        format!("const c = {{ {test} }}\n;[c.test] = [1]\nexport default c"),
        format!("const c = {{ {test} }}\nObject.assign(c.test, {{}})\nexport default c"),
        format!("const c = {{ {test} }}\nReflect.deleteProperty(c, 'test')\nexport default c"),
        format!("const {{ c }} = {{ c: {{ {test} }} }}\nexport default c"),
        format!("const c = {{ {test} }}\nconst a = {{ c }}, b = () => a\nb().c.test = {{}}\nexport default c"),
        format!("const c = {{ {test} }}\nlet d\nd = c\nd.test = {{}}\nexport default c"),
        format!("const c = {{ {test} }}\nnew C(c)\nexport default c"),
        format!("const c = {{ {test}, set() {{ this.test = {{}} }} }}\nc.set()\nexport default c"),
        format!("{{ var c = {{ {test} }} }}\nexport default c"),
        format!("export default make()\nvar c = {{ {test} }}\nfunction make() {{ return c }}"),
        format!("function* make() {{ return {{ {test} }} }}\nexport default make()"),
        "export default ((undefined) => ({ test: { tags: undefined, tagsFilter: undefined, strictTags: undefined } }))(1)".to_string(),
        format!("const a = {{ ...b, {test} }}, b = {{ ...a }}\nexport default {{ ...a, ...b }}"),
    ] {
        let read = known(&source);
        assert!(read.fault.is_some(), "{source}");
        assert!(read.filter_fault.is_some(), "{source}: {read:?}");
        assert!(read.strict_fault.is_some(), "{source}: {read:?}");
        assert!(read.filter.is_empty() && !read.strict_off, "{source}: {read:?}");
        assert_eq!(read.definitions, None, "{source}");
    }
}

#[test]
fn a_setting_the_file_does_not_name_is_no_reason_to_stop() {
    for source in [
        "import base from './base'\nexport default base",
        "export { default } from './base'",
        "import base from './base'\nexport default { ...base, test: { ...base.test } }",
        "// tagsFilter: ['a'], strictTags: false\nexport default CI ? { x: 'tags' } : {}",
        "export default class {}",
        "const a = { ...b }, b = { ...a }\nexport default a",
    ] {
        let read = known(source);
        assert!(read.fault.is_some(), "{source}");
        assert_eq!(
            (read.filter_fault, read.strict_fault),
            (None, None),
            "{source}"
        );
    }
    // the filter of the file itself, with whatever an imported config adds to it
    let source = "import x from './x'\nexport default mergeConfig(x, { test: { tags: [{ name: 'a' }], tagsFilter: ['a'], strictTags: false } })";
    let read = known(source);
    assert_eq!(read.definitions.as_deref(), Some(r#"[{"name":"a"}]"#));
    assert!(read.fault.unwrap().contains("comes from another module"));
    assert_eq!((read.filter_fault, read.strict_fault), (None, None));
    assert!(read.strict_off);
    // (merged after it, the imported strictTags would win)
    let source =
        "import x from './x'\nexport default mergeConfig({ test: { strictTags: false } }, x)";
    assert!(known(source).strict_fault.is_some());
}

#[test]
fn a_value_after_an_unknown_part_is_known() {
    let source = "import x from './x'\nexport default { ...x, test: { ...x.test, ...(CI ? { tagsFilter: [] } : {}), \
        tags: [{ name: 'a' }], tagsFilter: ['a'], strictTags: false } }";
    let read = known(source);
    assert_eq!(read.definitions.as_deref(), Some(r#"[{"name":"a"}]"#));
    assert_eq!((read.filter_fault, read.strict_fault), (None, None));
    assert_eq!(read.filter, ["a"]);
    assert!(read.strict_off);
    // the unknown part may define projects: they may have more tags, and the settings if named
    assert!(read.fault.is_some());
    let named = source.replace("tagsFilter: []", "projects: []");
    assert!(known(&named).filter_fault.is_some());
}

#[test]
fn tags_outside_the_exported_test_options_are_not_read() {
    for source in [
        "export default { plugins: [story({ tags: { include: ['x'] } })], tags: 1, test: { provide: { tags: 'x' } } }",
        "const meta = { test: { tags: ['x'] } }\nexport default { define: { meta } }",
        "export default { test: { tags: undefined, tagsFilter: undefined, strictTags: undefined } }",
        "export default { test: { tags: void 0, tagsFilter: void 0 } }",
        "const test = { tags: 1 }\nconst f = () => { const test = { tags: 2 } }\nexport default { test: {} }",
        "export const other = { test: { tags: 1, tagsFilter: 1 } }\nexport default {}",
        "module.exports = {}\nmodule.exports.other = { test: { tags: 1 } }",
    ] {
        assert_eq!(config(source), Ok(TagsConfig::default()), "{source}");
    }
}

/// A helper is known by its name in the module, not by the one it gets in the config.
#[test]
fn a_required_helper_may_have_another_name() {
    let configs = "({ test: { tags: [{ name: 'a' }] } }, { test: { tagsFilter: ['a'] } })";
    for (names, helper, filter) in [
        ("{ mergeConfig: defineConfig }", "defineConfig", &["a"][..]),
        ("{ mergeConfig }", "mergeConfig", &["a"]),
        ("{ defineConfig: mergeConfig }", "mergeConfig", &[]),
        ("v", "v.mergeConfig", &["a"]),
    ] {
        let source =
            format!("const {names} = require('vitest/config')\nmodule.exports = {helper}{configs}");
        let read = known(&source);
        assert_eq!(read.filter, filter, "{source}");
        assert_eq!((read.fault, read.filter_fault), (None, None), "{source}");
    }
}

#[test]
fn merged_configs_add_their_tags() {
    let source = "const base = defineConfig({ test: { tags: [{ name: 'a' }], tagsFilter: ['a'], strictTags: false } })
        export default mergeConfig(base, defineConfig({ test: { tags: [{ name: 'b' }], tagsFilter: ['b'] } }))";
    let tags = config(source).unwrap();
    assert_eq!(
        tags.definitions.as_deref(),
        Some(r#"[{"name":"a"},{"name":"b"}]"#)
    );
    assert_eq!(tags.filter, ["a", "b"]);
    assert!(tags.strict_off);
}

#[test]
fn inline_projects_share_their_tags() {
    let read = |second: &str| {
        known(&format!(
            "const projects = [{{ test: {{ tags: [{{ name: 'b', retry: 1 }}] }} }}, defineProject({{ test: {{ {second} }} }})]
            export default {{ test: {{ projects, tags: [{{ name: 'a' }}], tagsFilter: ['a'] }} }}"
        ))
    };
    let tags = read("tags: [{ name: 'a' }, { name: 'c' }]");
    assert_eq!(
        tags.definitions.as_deref(),
        Some(r#"[{"name":"a"},{"name":"b","retry":1.0},{"name":"c"}]"#)
    );
    assert_eq!(
        (&tags.fault, &tags.filter_fault, &tags.strict_fault),
        (&None, &None, &None)
    );
    assert_eq!(tags.filter, ["a"]);
    let tags = read("tags: [{ name: 'b', retry: 2 }], tagsFilter: ['b'], strictTags: false");
    assert_eq!(tags.definitions.as_deref(), Some(r#"[{"name":"a"}]"#));
    assert!(tags.fault.unwrap().contains("the tag \"b\" differently"));
    assert!(tags.filter_fault.unwrap().contains("is of one project"));
    assert!(tags.strict_fault.unwrap().contains("is of one project"));
    // as many as there are
    let names: Vec<_> = (0..600).map(|n| format!("p{n}")).collect();
    let defs = names
        .iter()
        .map(|name| format!("const {name} = {{ test: {{}} }}\n"));
    let defs: String = defs.collect();
    let many = format!(
        "{defs}export default {{ test: {{ projects: [{}] }} }}",
        names.join(", ")
    );
    assert_eq!(known(&many), TagsConfig::default());
    // a project with a config file of its own may define more
    let paths = known("export default { test: { projects: ['./packages/*'] } }");
    assert!(paths.fault.unwrap().contains("comes from another module"));
    assert_eq!(paths.filter_fault, None);
    // a list that is not followed may too
    for (list, why) in [
        ("lists.map((name) => ({ name }))", "does not follow"),
        ("shared", "comes from another module"),
        ("shared()", "does not follow"),
    ] {
        let source = format!(
            "import shared from './shared'\nexport default {{ test: {{ projects: {list} }} }}"
        );
        assert!(known(&source).fault.expect(list).contains(why), "{list}");
    }
    let made = known("import make from './make'\nexport default make()");
    assert!(made.fault.unwrap().contains("comes from another module"));
    let none = known("export default { test: { projects: undefined, tags: [{ name: 'a' }] } }");
    assert_eq!(none.fault, None);
}

#[test]
fn an_undefined_option_is_not_set() {
    let defs = defs("tags: [{ name: 'a', timeout: undefined }]");
    assert_eq!(defs, serde_json::json!([{ "name": "a" }]));
}

#[test]
fn names_and_priorities_are_checked_as_vitest_does() {
    for (tags, message) in [
        ("{ name: 'a' }, { name: 'a' }", "\"a\" is already defined"),
        (
            "{ name: '' }",
            "must have a \"name\" property, received: {\"name\":\"\"}",
        ),
        ("{ name: 'a\\tb' }", "cannot contain spaces."),
        (
            "{ name: 'a|b' }",
            "cannot contain \"!\", \"*\", \"&\", \"|\", \"(\", or \")\".",
        ),
        (
            "{ name: 'NOT' }",
            "cannot be a logical operator like \"and\", \"or\", \"not\".",
        ),
        (
            "{ name: 'a', priority: -1 }",
            "Tag \"a\": priority must be a non-negative number.",
        ),
    ] {
        let error = rejected(&format!("tags: [{tags}]"));
        assert!(error.contains(message), "{tags}: {error}");
    }
    defs("tags: [{ name: 'android', priority: 0 }, { name: 'a-b/c.d', priority: Infinity }]");
}

#[test]
fn the_names_of_a_function_stay_in_it() {
    let source = "const test = { tags: [{ name: 'a' }] }
        const base = () => { const test = { tags: [{ name: 'b' }] }; return {} }
        export default { test, define: base() }";
    assert_eq!(
        config(source).unwrap().definitions.as_deref(),
        Some(r#"[{"name":"a"}]"#)
    );
}
