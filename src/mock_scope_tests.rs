use super::*;

#[test]
fn bindings_are_the_top_level_names_the_factories_mention() {
    let src = "import { vi } from 'vitest'\n\
               import type { T } from './t'\n\
               import { U, type V, w } from './u'\n\
               import d, * as ns from './d'\n\
               let a = 1, { b, c: [e] } = o\n\
               var f\n\
               const g = 2\n\
               declare const h: number\n\
               function fn() {}\n\
               class K {}\n\
               enum E { X }\n\
               export const x = 1\n\
               export function xf() {}\n\
               export default function df() {}\n\
               export { a as aa }\n\
               interface I {}\n\
               const unused = 3\n\
               if (a) {}\n\
               const u: U = w\n\
               vi.mock('./m', () => ({ m: () => d + ns.y }))\n";
    let factories = "vi T U V w d ns a b e f g h fn K E x xf df I u";
    assert_eq!(
        bindings(Path::new("a.ts"), src, factories),
        [
            // `U` is only a type (no value reference); `vi` comes from the test API; `d` / `ns`
            // are read by the factory
            ("w".to_string(), false),
            ("d".to_string(), false),
            ("ns".to_string(), false),
            ("a".to_string(), true),
            ("b".to_string(), true),
            ("e".to_string(), true),
            ("f".to_string(), true),
            ("g".to_string(), false),
            ("fn".to_string(), true),
            ("K".to_string(), false),
            ("E".to_string(), false),
            ("x".to_string(), false),
            ("xf".to_string(), true),
            ("df".to_string(), true),
            ("u".to_string(), false),
        ]
    );
    // a default-exported class; anonymous defaults and expressions bind nothing
    let src = "export default class DK {}\n";
    assert_eq!(
        bindings(Path::new("a.js"), src, "DK"),
        [("DK".to_string(), false)]
    );
    for src in [
        "export default function () {}",
        "export default class {}",
        "export default 1",
    ] {
        assert!(bindings(Path::new("a.js"), src, "x").is_empty(), "{src}");
    }
}

#[test]
fn mentions_whole_identifiers_only() {
    assert!(mentions("() => a + b", "a") && mentions("x$y", "x$y"));
    assert!(!mentions("ab $a a_ a1", "a"));
    assert!(mentions("ab a", "a"));
}

#[test]
fn binder_and_scope_text() {
    let b = [("a".to_string(), true), ("K".to_string(), false)];
    assert_eq!(
        binder(&b, std::path::Path::new("/p/a.ts")),
        "globalThis.__ttScopeBind(\"/p/a.ts\", { a: () => a, K: () => K }, { a: (v) => { a = v; } });"
    );
    assert_eq!(
        with_scope("f()", &b, &["a".to_string(), "other".to_string()], std::path::Path::new("/p/a.ts")),
        "globalThis.__ttScopeNames(\"/p/a.ts\", [\"a\", \"K\"], [\"a\"]);\nwith (globalThis.__ttScopeOf(\"/p/a.ts\")) {\nf()\n}"
    );
}

#[test]
fn the_binder_goes_after_the_first_line_ending_statement() {
    let ts = std::path::Path::new("/p/a.test.ts");
    let at = |src: &str| place_binder(ts, src, "B();");
    // after the first declaration, ahead of the require / import (#401); the directive prologue
    // stays first
    assert_eq!(
        at("'use strict'\nconst m = 1;\nrequire('./x');\n"),
        "'use strict'\nconst m = 1;;B();\nrequire('./x');\n"
    );
    assert_eq!(
        at("#!/usr/bin/env node\nconst m: Array<{\n  k: string;\n}> = [];\njest.mock('./x', () => ({ m }));\nimport { y } from './y';\n"),
        "#!/usr/bin/env node\nconst m: Array<{\n  k: string;\n}> = [];;B();\njest.mock('./x', () => ({ m }));\nimport { y } from './y';\n"
    );
    // a statement sharing its line with the next is passed over (no column moves), a trailing
    // comment is not a statement
    assert_eq!(
        at("const a = 1; const b = 2 // c\nf();\n"),
        "const a = 1; const b = 2;B(); // c\nf();\n"
    );
    // the last statement, ending the file's last line
    assert_eq!(at("const a = 1\n"), "const a = 1;B();\n");
}

#[test]
fn the_transformed_code_gets_its_binder_ahead_of_the_requires() {
    let bind = "globalThis.__ttScopeBind(\"/p/a.test.ts\", { m: () => m }, {});";
    // the #429 shape: the hoisted setup first, the requires after, the binder at the end; it
    // moves to the end of the first line-ending statement, its old place is
    // blanked, so every line and column stays where it was
    let code = format!("const m = new Set();\njest.mock(\"./d\", () => ({{ d: () => m }}));\nvar import_s = require(\"./s\");\ntest(\"t\", () => {{}});\n{bind}");
    let moved = relocate_binder(&code).unwrap();
    assert_eq!(
        moved,
        format!(
            "const m = new Set();;{bind}\njest.mock(\"./d\", () => ({{ d: () => m }}));\nvar import_s = require(\"./s\");\ntest(\"t\", () => {{}});\n{}",
            " ".repeat(bind.len())
        )
    );
    assert_eq!(moved.lines().count(), code.lines().count());
    // a transform prints a setter over several lines: it moves up as one, and the lines below stay
    let code = "var a = require(\"./a\");\nlet m = 1;\nglobalThis.__ttScopeBind(\"/p\", {}, { m: (v) => {\n\tm = v;\n} });";
    assert_eq!(
        relocate_binder(code).unwrap().lines().collect::<Vec<_>>()[..2],
        [
            "var a = require(\"./a\");;globalThis.__ttScopeBind(\"/p\", {}, { m: (v) => { \tm = v; } });",
            "let m = 1;"
        ]
    );
    // a directive prologue stays first; an earlier binder (#401's, `;` in front) moves up too
    let code = format!(
        "'use strict';\nvar __x = 1;\nvar import_s = require(\"./s\");\nconst m = 1;;{bind}\n"
    );
    assert_eq!(
        relocate_binder(&code).unwrap(),
        format!(
            "'use strict';\nvar __x = 1;;{bind}\nvar import_s = require(\"./s\");\nconst m = 1;;{}\n",
            " ".repeat(bind.len())
        )
    );
}

#[test]
fn a_binder_with_nowhere_earlier_to_go_stays() {
    let bind = "globalThis.__ttScopeBind(\"/p/a.test.ts\", { m: () => m }, {});";
    for code in [
        // already right after the first line-ending statement
        format!("const m = 1;\n{bind}\nvar import_s = require(\"./s\");\n"),
        // no binder
        "const m = 1;\nvar import_s = require(\"./s\");\n".to_string(),
    ] {
        assert_eq!(relocate_binder(&code), None, "{code}");
    }
}

#[test]
fn the_binder_goes_after_the_first_import() {
    let ts = std::path::Path::new("/p/a.test.ts");
    let at = |src: &str| place_binder(ts, src, "B();");
    for (first, rest) in [
        ("import { y } from './y';", "\nconst m = 1;\n"),
        ("export * from './y';", "\nconst m = 1;\n"),
        ("const { y } = require('./y');", "\nconst m = 1;\n"),
        ("const m = 1;", "\nexport { m };\n"),
        ("export { m };", "\nconst m = 1;\n"),
    ] {
        assert_eq!(at(&format!("{first}{rest}")), format!("{first};B();{rest}"));
    }
    // the end, when no statement ends its line
    for src in ["const m = 1; f();", ""] {
        assert_eq!(at(src), format!("{src}\nB();"), "{src:?}");
    }
}

#[test]
fn a_mock_of_an_import_names_its_module() {
    let plain = |src: &str| plain_mock_paths(std::path::Path::new("/p/a.test.ts"), src);
    assert_eq!(
        plain("vi.mock(import('./m'), f);\nvi.doUnmock(import(\n'./n' ));\n").unwrap(),
        "vi.mock(       './m' , f);\nvi.doUnmock(       \n'./n'  );\n"
    );
    for src in [
        "vi.mock('./m', () => import('./n'));",
        "other.mock(import('./m'));",
        "vi.mock(import(name));",
        "// vi.mock(import('./m'))",
    ] {
        assert_eq!(plain(src), None, "{src}");
    }
}

#[test]
fn a_use_at_once_is_in_the_factorys_own_body() {
    let names = ["x".to_string()];
    assert!(uses("() => ({ v: () => x })", &names, false));
    assert!(!uses(
        "() => { const x = 1; return () => x; }",
        &names,
        false
    ));
    for (factory, expected) in [
        ("() => ({ v: x })", true),
        (
            "async (o) => { const a = await o(); return { ...a, v: x() }; }",
            true,
        ),
        ("() => { x = 1; return {}; }", true),
        ("function () { return { v: x as string }; }", true),
        ("() => ({ v: () => x })", false),
        ("() => { const x = 1; return { x }; }", false),
        ("(x) => ({ v: x })", false),
        ("() => ({ x: 1, y: o.x })", false),
        ("x", false),
        ("", false),
    ] {
        assert_eq!(uses(factory, &names, true), expected, "{factory}");
    }
}

#[test]
fn mock_calls_are_read_from_the_ast() {
    let calls = |src: &str| mock_calls(src, &["vi.mock", "jest.mock"]);
    let pairs = |v: &[(&str, &str)]| {
        Some(
            v.iter()
                .map(|(a, b)| (a.to_string(), b.to_string()))
                .collect::<Vec<_>>(),
        )
    };
    // a ')' inside a string or template belongs to the factory (the text scan cut it there)
    assert_eq!(
        calls("vi.mock('./a', () => ({ s: 'a)', t: `:)` }));"),
        pairs(&[("./a", "() => ({ s: 'a)', t: `:)` })")])
    );
    // calls in comments and strings are not calls; a template specifier without substitutions
    // counts, a computed one and a non-literal do not; a third argument is not the factory
    assert_eq!(
        calls(
            "// vi.mock('./c', () => 1)\nconst s = \"vi.mock('./s', f)\";\n\
             vi.mock(`./t`, () => 2, { spy: true });\nvi.mock(`./${x}`, () => 3);\nvi.mock(name, () => 4);\n\
             jest.mock('./j');"
        ),
        pairs(&[("./t", "() => 2"), ("./j", "")])
    );
    // TypeScript and JSX factories; a call inside a matched factory is part of it, not another
    assert_eq!(
        calls("vi.mock('./d', () => ({ g: (n: string) => <i>{n}</i>, h: vi.mock('./inner') }));"),
        pairs(&[(
            "./d",
            "() => ({ g: (n: string) => <i>{n}</i>, h: vi.mock('./inner') })"
        )])
    );
    // only the named callees, only as `object.property` of an identifier
    assert_eq!(
        calls("a.vi.mock('./x', f); vi['mock']('./y', f); mock('./z', f); vi.doMock('./w', f);"),
        pairs(&[])
    );
    assert_eq!(
        mock_calls("vi.doMock('./w', f);", &["vi.doMock"]),
        pairs(&[("./w", "f")])
    );
    // a `<T>x` cast is not TSX: the TypeScript parse reads it
    assert_eq!(
        calls("const n = <number>1;\nvi.mock('./n', () => ({ n }));"),
        pairs(&[("./n", "() => ({ n })")])
    );
    // source that parses as neither: None (the caller scans the text)
    assert_eq!(calls("vi.mock('./u', () => (1"), None);
}

#[test]
fn vars_are_the_top_level_ones() {
    let src =
        "var a = 1, { b, c: [d] } = x; let e; export var f; const g = 1; function h() { var i; }";
    assert_eq!(
        vars(std::path::Path::new("/p/a.ts"), src),
        ["a", "b", "d", "f"]
    );
}
