//! `?raw` imports of any file, with esbuild and without it: the text of the file, which is not run.
mod common;
use common::{json_report, repo_root, turbo_test, Project};

const TEST: &str = r#"import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import lines from './lines.jsonl?raw';
import page from './page.md?raw';
import code from './code.ts?raw';
import common from './common.cjs?raw';
import data from './data.json?raw';
import odd from './file.odd?raw';
const files = { 'lines.jsonl': lines, 'page.md': page, 'code.ts': code, 'common.cjs': common, 'data.json': data, 'file.odd': odd };
it('is the text, and nothing has run', async () => {
  for (const [file, text] of Object.entries(files)) expect(text, file).toBe(readFileSync(file, 'utf8'));
  expect((await import('./page.md?raw')).default).toBe(page);
  expect(globalThis.ran).toBeUndefined();
});
it('is another module than the file', async () => {
  expect((await import('./code.ts')).one).toBe(1);
  expect(globalThis.ran).toEqual(['code']);
});
"#;

#[test]
fn raw_imports_are_text_of_any_file() {
    let p = Project::new("raw-imports");
    p.file("package.json", r#"{"type":"module"}"#);
    p.file("raw.test.js", TEST);
    p.file("lines.jsonl", "{\"a\":1}\n{\"a\":2}\n");
    p.file("page.md", "# A page\n\nof text.\n");
    p.file(
        "code.ts",
        "(globalThis as any).ran = ['code'];\nexport const one: number = 1;\n",
    );
    p.file(
        "common.cjs",
        "globalThis.ran = ['common'];\nmodule.exports = 1;\n",
    );
    p.file("data.json", "{ \"b\": 2 }\n");
    p.file("file.odd", "a b c\n");
    // the Vite host loads vitest from the project
    #[cfg(unix)]
    std::os::unix::fs::symlink(repo_root().join("node_modules"), p.path("node_modules")).unwrap();
    for with_esbuild in [false, true] {
        if with_esbuild {
            p.with_esbuild();
        }
        for mode in ["TURBO_DEFAULT_MODE", "TURBO_VITE_HOST"] {
            let run = turbo_test(&p.dir, &["--reporter", "json"], &[(mode, "1")]);
            let report = json_report(&run);
            assert_eq!(
                report["numPassedTests"],
                2,
                "{mode} {with_esbuild}\n{}",
                run.all()
            );
        }
    }
}
