//! The build of a package that a `require()` and an `import` get in Vite mode: Vite resolves the
//! import of a test file, Node the rest. Expected values are Vitest's.
#![cfg(unix)]
mod common;
mod modes;

const TEST: &str = "import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { kind } from 'cond';
import { inner } from 'user';
const require = createRequire(import.meta.url);
it('gives Node its module-sync build', () => {
  expect([kind, require('cond').kind, inner]).toEqual(['import', 'sync', 'sync']);
  expect(import.meta.resolve('cond')).toMatch(/sync\\.mjs$/);
});
";

#[test]
fn node_takes_the_module_sync_build() {
    let project = modes::project(
        "package-conditions",
        &[
            ("a.test.js", TEST),
            (
                "node_modules/cond/package.json",
                r#"{"name":"cond","exports":{"module-sync":"./sync.mjs","import":"./import.mjs","require":"./require.cjs"}}"#,
            ),
            ("node_modules/cond/sync.mjs", "export const kind = 'sync';"),
            (
                "node_modules/cond/import.mjs",
                "export const kind = 'import';",
            ),
            ("node_modules/cond/require.cjs", "exports.kind = 'require';"),
            (
                "node_modules/user/package.json",
                r#"{"name":"user","type":"module","exports":"./index.js"}"#,
            ),
            (
                "node_modules/user/index.js",
                "export { kind as inner } from 'cond';",
            ),
        ],
    );
    modes::passes_in(&project, modes::MODES[2], 1);
}
