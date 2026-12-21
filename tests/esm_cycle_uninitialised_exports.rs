//! A circular import that reads an export before its `const` / `let` / `class` ran sees
//! `undefined`, as under Vitest's module runner, not the TDZ `ReferenceError` (the cases pass
//! under vitest 5.1.2). A function export is hoisted and a binding read inside its own module
//! keeps the language's TDZ error.
#![cfg(unix)]

mod common;
use common::{json_report, turbo_test, Project};

#[test]
fn cyclic_reads_of_uninitialised_exports_are_undefined() {
    let p = Project::new("esm-cycle-uninitialised-exports");
    p.with_esbuild();
    p.file("package.json", "{\"type\":\"module\"}\n");
    p.file(
        "a.ts",
        "import { early, fnSeen, klassSeen } from './b';\n\
         export const X = { v: 1 };\n\
         export let L = 2;\n\
         export class K {}\n\
         export { X as Z };\n\
         export function hoisted() { return 'h'; }\n\
         export const seen = { early, fnSeen, klassSeen };\n",
    );
    p.file(
        "b.ts",
        "import { X, L, K, Z, hoisted } from './a';\n\
         export const early = [X, L, K, Z];\n\
         export const fnSeen = hoisted();\n\
         export const klassSeen = typeof K;\n",
    );
    p.file(
        "own.ts",
        "export const early = (() => { try { return Late; } catch (e) { return e.name; } })();\n\
         export const Late = 1;\n",
    );
    p.file(
        "cycle.test.ts",
        "import { test, expect } from 'vitest';\n\
         import { seen, X, L, K, Z } from './a';\n\
         import { early, Late } from './own';\n\
         test('uninitialised exports read as undefined in a cycle', () => {\n\
           expect(seen.early).toEqual([undefined, undefined, undefined, undefined]);\n\
           expect(seen.fnSeen).toBe('h');\n\
           expect(seen.klassSeen).toBe('undefined');\n\
           expect([X.v, L, typeof K, Z.v]).toEqual([1, 2, 'function', 1]);\n\
         });\n\
         test('a binding read inside its own module keeps the TDZ error', () => {\n\
           expect([early, Late]).toEqual(['ReferenceError', 1]);\n\
         });\n",
    );
    let r = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
    let j = json_report(&r);
    assert_eq!(
        (j["numPassedTests"].as_u64(), j["numFailedTests"].as_u64()),
        (Some(2), Some(0)),
        "{}",
        r.all()
    );
}
