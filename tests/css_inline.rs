//! `import css from './a.css?inline'` gives a string, which is empty as long as `test.css` does not
//! ask for stylesheets to be processed. Expected values are Vitest's.
#![cfg(unix)]

mod common;
mod modes;
use common::{json_report, turbo_test, Project};

#[test]
fn an_inline_stylesheet_is_a_string() {
    for mode in ["TURBO_DEFAULT_MODE", "TURBO_VITE_HOST", "NO_ESBUILD"] {
        let p = match mode {
            "TURBO_VITE_HOST" => modes::project("css-inline", &[]),
            _ => Project::new("css-inline"),
        };
        if mode == "TURBO_DEFAULT_MODE" {
            p.with_esbuild();
        }
        p.file("package.json", r#"{"name":"css-inline","type":"module"}"#);
        p.file("a.css", ".a { color: red }\n");
        p.file("b.module.css", ".b { color: red }\n");
        p.file("only.module.css", ".b { color: red }\n");
        p.file("plain.css", ".c { color: red }\n");
        p.file(
            "app.js",
            "import css from './a.css?inline';\nexport const text = css;\n",
        );
        p.file(
            "t.test.js",
            r#"import { expect, it } from 'vitest';
import css from './a.css?inline';
import moduleCss from './b.module.css?inline';
import styles from './b.module.css';
import { text } from './app.js';
it('x', async () => {
  expect([css, moduleCss, text]).toEqual(['', '', '']);
  expect((await import('./a.css?inline')).default).toBe('');
  expect(typeof (await import('./only.module.css')).default.b).toBe('string');
  await import('./a.css');
  await import('./plain.css');
  expect(typeof styles.b).toBe('string');
});"#,
        );
        let r = turbo_test(&p.dir, &["--reporter", "json"], &[(mode, "1")]);
        assert_eq!(json_report(&r)["numPassedTests"], 1, "{mode}: {}", r.all());
    }
}
