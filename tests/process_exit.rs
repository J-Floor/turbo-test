//! `process.exit` in a test: an error, as in Vitest, and not a test that passes.
#![cfg(unix)]
mod common;
mod modes;

use common::{json_report, turbo_test};

const EXITS: &str = r#"import { expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
it('fails', () => { process.exit(3); });
it('is an error that can be caught', () => {
  const file = fileURLToPath(import.meta.url);
  expect(() => process.exit(3)).toThrow(`process.exit unexpectedly called with "3" (test file: ${file})`);
  expect(() => process.exit()).toThrow('process.exit unexpectedly called with "0"');
});
"#;
const LATER: &str = r#"import { it } from 'vitest';
it('passes', async () => {
  setTimeout(() => process.exit(0), 1);
  await new Promise((resolve) => setTimeout(resolve, 30));
});
"#;

#[test]
fn a_test_that_ends_its_process_has_failed() {
    for mode in modes::MODES {
        let p = modes::project("process-exit", &[("exits.test.mjs", EXITS)]);
        let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], mode);
        let report = json_report(&run);
        assert_eq!(report["numPassedTests"], 1, "{mode:?} {}", run.all());
        assert_eq!(report["numFailedTests"], 1, "{mode:?} {}", run.all());
        assert_eq!(run.code, Some(1), "{mode:?} {}", run.all());
    }
}

/// The run fails for an error that no test caught.
#[test]
fn a_timer_that_ends_the_process_fails_the_run() {
    for mode in modes::MODES {
        let p = modes::project("process-exit-later", &[("later.test.mjs", LATER)]);
        let run = turbo_test(&p.dir, &["--jobs", "1"], mode);
        assert_eq!(run.code, Some(1), "{mode:?} {}", run.all());
        assert!(run.all().contains("process.exit unexpectedly called"));
    }
}
