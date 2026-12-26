//! Unit tests for `module_tags.rs`.

use super::*;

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
