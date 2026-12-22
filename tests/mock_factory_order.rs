//! A hoisted factory reads the imports above the mocked module's import, as under vitest, both
//! on the bundled prepass (esbuild in the project) and on the plain module graph.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

const API: &str = "import { vi, it, expect } from 'vitest';\n";

/// Each case: the file, its imports above the test API's, and the rest of it.
const CASES: [(&str, &str, &str); 5] = [
    (
        "above.test.js",
        "import { a } from './a.js'; import { b } from './b.js';\n",
        "vi.mock('./b.js', () => ({ b: a + '!' }));\nit('t', () => expect(b).toBe('A!'));\n",
    ),
    (
        "original.test.js",
        "import { a } from './a.js'; import { e, f } from './e.js';\n",
        "vi.mock('./e.js', async (original) => ({ ...(await original()), e: a }));\nit('t', () => expect([e, f]).toEqual(['A', 'F']));\n",
    ),
    (
        "default.test.js",
        "import * as space from './a.js'; import dflt from './d.js'; import { b } from './b.js';\n",
        "vi.mock('./b.js', () => ({ b: space.a + dflt }));\nit('t', () => expect(b).toBe('AD'));\n",
    ),
    (
        "indirect.test.js",
        "import { b } from './b.js'; import { c } from './c.js';\n",
        "vi.mock('./a.js', () => ({ a: b }));\nit('t', () => expect(c()).toBe('B'));\n",
    ),
    (
        "lazy.test.js",
        "import { state } from './s.js'; import { b } from './b.js';\n",
        "vi.mock('./b.js', () => ({ b: () => state }));\nit('t', () => { state.n = 7; expect(b()).toBe(state); });\n",
    ),
];

fn project(name: &str) -> Project {
    let p = Project::new(name);
    p.file("package.json", r#"{"type":"module"}"#);
    p.file("a.js", "export const a = 'A';\n");
    p.file("b.js", "export const b = 'B';\n");
    p.file(
        "c.js",
        "import { a } from './a.js'; export const c = () => a;\n",
    );
    p.file("d.js", "export default 'D';\n");
    p.file("e.js", "export const e = 'E'; export const f = 'F';\n");
    p.file("s.js", "export const state = { n: 0 };\n");
    p
}

fn all_pass(p: &Project) {
    for (name, imports, rest) in CASES {
        p.file(name, &format!("{imports}{API}{rest}"));
    }
    let run = turbo_test(&p.dir, &["--reporter", "json"], &[]);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], 5, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
}

#[test]
fn factories_read_the_imports_above_them_on_the_module_graph() {
    all_pass(&project("mock-order-graph"));
}

#[test]
fn factories_read_the_imports_above_them_with_esbuild() {
    let p = project("mock-order-esbuild");
    p.with_esbuild();
    all_pass(&p);
}

/// vitest has not reached an import below the mocked module's when the factory runs.
#[test]
fn an_import_below_the_mocked_one_is_not_ready() {
    let p = project("mock-order-below");
    let imports = "import { b } from './b.js'; import { a } from './a.js';\n";
    let rest = "vi.mock('./b.js', () => ({ b: a }));\nit('t', () => expect(b).toBe('A'));\n";
    p.file("below.test.js", &format!("{imports}{API}{rest}"));
    let output = turbo_test(&p.dir, &[], &[]).all();
    assert!(
        output.contains("make sure there are no top level variables"),
        "{output}"
    );
    assert!(
        output.contains("Cannot access 'a' before initialization"),
        "{output}"
    );
}
