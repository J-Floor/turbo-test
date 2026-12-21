//! Unit tests for `tags_config.rs`: the config forms of vitest's `tags`, `tagsFilter` and
//! `strictTags`, and the `@module-tag` docblock tags.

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
    config(&format!("export default {{ test: {{ {body} }} }}")).expect_err("an unsupported form")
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
        serde_json::json!({ "name": "flaky", "retry": 2.0, "repeats": 3.0 })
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
    let defs = defs("tags: [{ name: 'a', [dynamic]: 1, description: 'timeout: 5, retry: 9', meta: { timeout: 1, retry: 2 } }]");
    assert_eq!(
        defs[0],
        serde_json::json!({ "name": "a", "description": "timeout: 5, retry: 9" })
    );
}

#[test]
fn definitions_decode_every_kind_of_escape() {
    let defs =
        defs(r#"tags: [{ name: 'it\'s, "ok"', description: "a\r\n\t\0\x41\u0042\u{43}\\" }]"#);
    assert_eq!(defs[0]["name"], "it's, \"ok\"");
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
        ("strictTags: falsey", false),
        ("strictTags: !true", false),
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
    assert_eq!(defs("fileTags: [], tags: []"), serde_json::json!([]));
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
fn definitions_that_are_not_literal_are_an_error() {
    for (body, why) in [
        ("tags: someTags", "not an array literal"),
        (
            "tags: [...base, { name: 'a' }]",
            "must be an object literal",
        ),
        ("tags: [shared]", "must be an object literal"),
        ("tags", "a shorthand property"),
        ("tags: [{ name }]", "must be `key: value`"),
        ("tags: [{ ...x }]", "must be `key: value`"),
        ("tags: [{ name() {} }]", "must be `key: value`"),
        ("tags: [{ name: PREFIX + 'a' }]", "`name` must be a literal"),
        ("tags: [{ name: `a${b}` }]", "`name` must be a literal"),
        (
            "tags: [{ name: 'a', timeout: 5 * 1000 }]",
            "`timeout` must be a literal",
        ),
        ("tags: [{ timeout: 5 }]", "needs a `name`"),
    ] {
        let error = rejected(body);
        assert!(error.contains(why), "{body}: {error}");
        assert!(
            error.starts_with("test.tags must be an array of object literals"),
            "{error}"
        );
    }
}

#[test]
fn tags_filter_must_be_an_array_of_literals() {
    for body in [
        "tagsFilter: 'db && !slow'",
        "tagsFilter: someVariable",
        "tagsFilter",
        "tagsFilter: [expr]",
        "tagsFilter: [`a${b}`]",
    ] {
        let error = rejected(body);
        assert!(error.starts_with("test.tagsFilter must"), "{body}: {error}");
    }
    assert!(rejected("tagsFilter: 'a'").contains("plain string"));
    let source = "export default { test: { tagsFilter: [\"a || b\", 'c, d', `e`] } }";
    assert_eq!(config(source).unwrap().filter, ["a || b", "c, d", "e"]);
}

#[test]
fn module_tags_come_from_comment_leads() {
    let src = "/**\n * @module-tag db\n * @module-tag slow/disk\n */\n// @module-tag unit-fast\nimport x from 'x'\n";
    assert_eq!(module_tags(src), ["db", "slow/disk", "unit-fast"]);
}

#[test]
fn module_tags_ignore_text_that_is_not_a_tag_comment() {
    assert!(module_tags("const s = '@module-tag db'\n").is_empty());
    assert!(module_tags("// @module-tagdb\n").is_empty());
    assert!(module_tags("// @module-tag\n").is_empty());
    assert!(module_tags("// @module-tag   \n").is_empty());
    assert!(module_tags("it('x', () => {})\n").is_empty());
}

#[test]
fn module_tags_match_the_regex_vitest_uses() {
    // `(\/\/|\*)\s*@module-tag\s+([\w\-/]+)\b`, a match searching on after the previous one
    for (src, tags) in [
        ("// @module-tag db-\n", &["db"][..]),
        ("// @module-tag a/b/\n", &["a/b"]),
        ("// @module-tag -x\n", &["-x"]),
        ("// @module-tag -\n", &[]),
        ("// @module-tag //\n", &[]),
        ("/** @module-tag a */", &["a"]),
        ("//@module-tag   é\n", &[]),
        ("// @module-tag a // @module-tag b\n", &["a", "b"]),
        ("// @module-tag a @module-tag b\n", &["a"]),
        ("/* x @module-tag a */\n// @module-tag b\n", &["b"]),
        ("// @module-tag a.b\n", &["a"]),
        ("// @module-tag café\n", &["caf"]),
    ] {
        assert_eq!(module_tags(src), tags, "{src:?}");
    }
}

fn resolved(projects: &[serde_json::Value]) -> Result<TagsConfig, String> {
    read_resolved(projects.iter())
}

#[test]
fn resolved_config_reads_tags_filter_and_strictness() {
    let config = resolved(&[serde_json::json!({
        "tags": [{ "name": "fast" }, { "name": "slow", "timeout": 30000, "retry": "Infinity", "meta": {} }],
        "tagsFilter": ["fast", "!slow"],
        "strictTags": false,
    })])
    .unwrap();
    let defs: serde_json::Value = serde_json::from_str(&config.definitions.unwrap()).unwrap();
    assert_eq!(
        defs,
        serde_json::json!([{ "name": "fast" }, { "name": "slow", "timeout": 30000, "retry": "Infinity" }])
    );
    assert_eq!(config.filter, ["fast", "!slow"]);
    assert!(config.strict_off);
}

#[test]
fn resolved_config_without_tags_is_empty() {
    let config = resolved(&[serde_json::json!({ "tags": [], "strictTags": true })]).unwrap();
    assert_eq!(config, TagsConfig::default());
}

#[test]
fn resolved_config_errors_match_the_config_file_errors() {
    let message = |project: serde_json::Value| resolved(&[project]).expect_err("rejected");
    assert!(message(serde_json::json!({ "tags": "fast" })).contains("not an array literal"));
    assert!(message(serde_json::json!({ "tags": ["fast"] })).contains("must be an object literal"));
    assert!(message(serde_json::json!({ "tags": [{ "timeout": 1 }] }))
        .contains("needs a `name` string literal"));
    assert!(
        message(serde_json::json!({ "tags": [{ "name": "a", "retry": "x" }] }))
            .contains("option `retry` must be a literal")
    );
    assert_eq!(
        message(serde_json::json!({ "tagsFilter": "fast" })),
        FILTER_NOT_ARRAY
    );
    assert_eq!(
        message(serde_json::json!({ "tagsFilter": [1] })),
        "test.tagsFilter must hold string literals"
    );
}

#[test]
fn resolved_projects_must_agree() {
    let error = resolved(&[
        serde_json::json!({ "tagsFilter": ["a"] }),
        serde_json::json!({ "tagsFilter": ["b"] }),
    ])
    .expect_err("projects differ");
    assert!(error.contains("differ in tagsFilter"), "{error}");
    let same = serde_json::json!({ "tagsFilter": ["a"] });
    assert_eq!(resolved(&[same.clone(), same]).unwrap().filter, ["a"]);
}
