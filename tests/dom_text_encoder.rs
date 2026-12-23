//! A DOM environment keeps Node's TextEncoder and TextDecoder, as Vitest's jsdom environment does.
mod common;
use common::{json_report, turbo_test, Project};

#[test]
fn a_dom_environment_keeps_the_text_encoder_of_node() {
    let p = Project::new("dom-text-encoder");
    p.file("package.json", r#"{"type":"module"}"#);
    for environment in ["jsdom", "happy-dom"] {
        p.file(
            &format!("{environment}.test.js"),
            &format!(
                r#"// @vitest-environment {environment}
import {{ expect, it }} from 'vitest';
import util from 'node:util';
it('is one class', () => {{
  expect(TextEncoder).toBe(util.TextEncoder);
  expect(TextDecoder).toBe(util.TextDecoder);
  const bytes = new TextEncoder().encode('é\ud800');
  expect(bytes).toBeInstanceOf(Uint8Array);
  expect([...bytes]).toEqual([0xc3, 0xa9, 0xef, 0xbf, 0xbd]);
}});
"#
            ),
        );
    }
    let run = turbo_test(&p.dir, &["--reporter", "json"], &[]);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], 2, "{}", run.all());
}
