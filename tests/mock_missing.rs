//! A mock of a module that is not there: a package that is not installed, or no such file. Expected
//! values are Vitest's.
#![cfg(unix)]
mod common;
mod modes;

use common::{json_report, turbo_test, Project};

const DO_MOCK: &str = r#"import { expect, it, vi } from 'vitest';
const got = async (path) => { vi.resetModules(); return (await import(path)).got; };
const missing = { code: 'ERR_MODULE_NOT_FOUND', message: expect.stringContaining('Cannot find package') };
it('a package that is not installed', async () => {
  await expect(got('./uses.js')).rejects.toMatchObject(missing);
  vi.doMock('gone', () => ({ app: 'mocked' }));
  expect(await got('./uses.js')).toBe('mocked');
  expect((await import('gone')).app).toBe('mocked');
  expect((await (await import('./lazy.js')).load()).app).toBe('mocked');
  await expect(got('./other.js')).rejects.toThrow('other');
  vi.doMock('gone', async () => ({ app: 'async' }));
  expect(await got('./uses.js')).toBe('async');
});
it('the original is not there', async () => {
  await expect(vi.importActual('gone')).rejects.toMatchObject(missing);
  vi.doMock('gone', async (original) => ({ ...(await original()) }));
  await expect(got('./uses.js')).rejects.toMatchObject({ cause: missing });
  for (const options of [undefined, { spy: true }]) {
    vi.doMock('gone', options);
    await expect(got('./uses.js')).rejects.toMatchObject(missing);
  }
});
it('a name is a module of its own', async () => {
  vi.doUnmock('gone');
  vi.doMock('gone/sub', () => ({ a: 'sub' }));
  vi.doMock('@gone/scoped', () => ({ b: 'scoped' }));
  expect(await got('./subs.js')).toEqual(['sub', 'scoped']);
  await expect(got('./uses.js')).rejects.toMatchObject(missing);
  vi.doUnmock('gone/sub');
  await expect(got('./subs.js')).rejects.toMatchObject(missing);
});
it('a file that is not there', async () => {
  const error = { code: 'ERR_MODULE_NOT_FOUND', message: expect.stringContaining('./missing.js') };
  vi.doMock('./missing.js', () => ({ r: 'file' }));
  expect(await got('./file.js')).toBe('file');
  await expect(vi.importActual('./missing.js')).rejects.toMatchObject(error);
  vi.doUnmock('./missing.js');
  await expect(got('./file.js')).rejects.toThrow('./missing.js');
});
it('a package has no mocks', async () => {
  vi.doMock('gone', () => ({ app: 'mocked' }));
  await expect(import('installed')).rejects.toMatchObject({ code: 'ERR_MODULE_NOT_FOUND' });
  vi.resetModules();
});
"#;
const HOISTED: &str = "import { expect, it, vi } from 'vitest';
import { app } from 'gone';
import { got } from './uses.js';
import { got as subs } from './subs.js';
import { got as file } from './file.js';
import { b as broken } from './broken.js';
const values = vi.hoisted(() => ({ app: 'hoisted' }));
vi.mock('gone', () => ({ app: values.app }));
vi.mock('gone/sub', async () => ({ a: await 'async' }));
vi.mock('@gone/scoped', () => ({ b: 'late' }));
vi.mock('./missing.js', () => ({ r: 'file' }));
vi.mock('./broken.js', () => ({ b: 'whole' }));
it('a file that does not parse', () => { expect(broken).toBe('whole'); });
it('vi.mock', () => { expect([app, got, subs, file]).toEqual(['hoisted', 'hoisted', ['async', 'late'], 'file']); });
";
const NEXT: &str = "import { expect, it } from 'vitest';
it('a mock ends with its file', async () => { await expect(import('gone')).rejects.toThrow('gone'); });
";
const FILES: [(&str, &str); 13] = [
    ("broken.js", "export const b = ;"),
    ("a.test.js", DO_MOCK),
    ("b.test.js", HOISTED),
    ("c.test.js", NEXT),
    ("package.json", r#"{"name":"mock-missing","type":"module"}"#),
    ("uses.js", "import { app } from 'gone'; export const got = app;"),
    (
        "other.js",
        "import { other } from 'gone'; export const got = other;",
    ),
    (
        "subs.js",
        "import { a } from 'gone/sub'; import { b } from '@gone/scoped'; export const got = [a, b];",
    ),
    (
        "file.js",
        "import { r } from './missing.js'; export const got = r;",
    ),
    ("lazy.js", "export const load = () => import('gone');"),
    (
        "node_modules/installed/package.json",
        r#"{"name":"installed","type":"module"}"#,
    ),
    (
        "node_modules/installed/index.js",
        "import { app } from 'gone'; export { app };",
    ),
    (
        "vitest.config.mjs",
        "export default { test: { maxWorkers: 1, isolate: false } };",
    ),
];

#[test]
fn a_mock_stands_for_a_module_that_is_not_there() {
    for mode in modes::MODES {
        modes::passes_in(&modes::project("mock-missing", &FILES), mode, 8);
    }
}

#[test]
fn without_a_transformer() {
    let p = Project::new("mock-missing-plain");
    // (a kept isolate has a fault of its own here: a second vi.doMock of any module has no effect)
    for (path, text) in FILES
        .iter()
        .filter(|(path, _)| *path != "vitest.config.mjs")
    {
        p.file(path, text);
    }
    let args = ["--jobs", "1", "--reporter", "json"];
    let run = turbo_test(&p.dir, &args, &[]);
    assert_eq!(json_report(&run)["numPassedTests"], 8, "{}", run.all());
    assert_eq!(run.code, Some(0), "{}", run.all());
}
