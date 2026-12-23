//! An `import()` that fails and that nobody handles fails the run, as in Vitest.
#![cfg(unix)]
mod common;
mod modes;

use common::turbo_test;

const LOST: &str = "import { it } from 'vitest';
it('passes', async () => {
  import('./throws.js');
  await new Promise((resolve) => setTimeout(resolve, 30));
});
";
const SETTLED: &str = "import { it, vi } from 'vitest';
it('passes', async () => {
  import('./throws-late.js');
  await vi.dynamicImportSettled();
});
";
const HANDLED: &str = "import { expect, it, vi } from 'vitest';
it('at once', async () => { await expect(import('./throws.js')).rejects.toThrow('from the module'); });
it('waits for what is still loading', async () => {
  let loaded;
  import('./slow.js').then((module) => { loaded = module.slow; });
  await vi.dynamicImportSettled();
  expect(loaded).toBe('slow');
});
";

fn runs(test: &str, code: i32, text: &str) {
    for mode in modes::MODES {
        let files = [
            ("a.test.mjs", test),
            ("throws.js", "throw new Error('from the module');"),
            (
                "throws-late.js",
                "await new Promise((done) => setTimeout(done, 20)); throw new Error('from the module');",
            ),
            (
                "slow.js",
                "export const slow = await new Promise((done) => setTimeout(done, 20, 'slow'));",
            ),
        ];
        let p = modes::project("import-unhandled", &files);
        let run = turbo_test(&p.dir, &["--jobs", "1"], mode);
        assert_eq!(run.code, Some(code), "{mode:?} {}", run.all());
        assert!(run.all().contains(text), "{mode:?} {}", run.all());
    }
}

#[test]
fn a_lost_import_fails_the_run() {
    runs(LOST, 1, "from the module");
    runs(SETTLED, 1, "from the module");
}

#[test]
fn a_handled_import_does_not() {
    runs(HANDLED, 0, "2 passed");
}
