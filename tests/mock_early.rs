//! Async `vi.mock` factories that touch the file's variables before the file has run, or wait for a
//! child process or a native job. Expected values are Vitest's.
#![cfg(unix)]

mod common;
mod modes;
use common::{json_report, turbo_test, Project};

const MODES: [&str; 3] = ["TURBO_DEFAULT_MODE", "TURBO_VITE_HOST", "NO_ESBUILD"];

fn passes(name: &str, files: &[(&str, &str)]) {
    // (without esbuild the factories run outside the file, where a `let` is never there)
    let modes = if name.contains("let") {
        &MODES[..2]
    } else {
        &MODES[..]
    };
    for &mode in modes {
        let p = match mode {
            "TURBO_VITE_HOST" => modes::project(name, &[]),
            _ => Project::new(name),
        };
        if mode == "TURBO_DEFAULT_MODE" {
            p.with_esbuild();
        }
        p.file("package.json", r#"{"name":"mock-early","type":"module"}"#);
        for (file, contents) in files {
            p.file(file, contents);
        }
        let r = turbo_test(&p.dir, &["--reporter", "json"], &[(mode, "1")]);
        assert_eq!(json_report(&r)["numPassedTests"], 1, "{mode}: {}", r.all());
        assert_eq!(r.code, Some(0), "{mode}: {}", r.all());
    }
}

#[test]
fn a_factory_assigns_a_let() {
    passes(
        "early-letdyn",
        &[
            (
                "app.js",
                r#"import { useX } from './dep.js'; export const go = () => useX();"#,
            ),
            ("dep.js", r#"export const useX = () => 'real';"#),
            (
                "t.test.js",
                r#"import { expect, it, vi } from 'vitest';
let capturedFlag;
vi.mock('./dep.js', async () => { capturedFlag = 'set'; return { useX: () => capturedFlag }; });
it('x', async () => { const { go } = await import('./app.js'); expect(go()).toBe('set'); });"#,
            ),
        ],
    );
}

#[test]
fn a_factory_assigns_a_var() {
    passes(
        "early-varstatic",
        &[
            (
                "app.js",
                r#"import { useX } from './dep.js'; export const go = () => useX();"#,
            ),
            ("dep.js", r#"export const useX = () => 'real';"#),
            (
                "t.test.js",
                r#"import { expect, it, vi } from 'vitest';
import { go } from './app.js';
var capturedFlag;
vi.mock('./dep.js', async () => { capturedFlag = 'set'; return { useX: () => capturedFlag }; });
it('x', () => { expect(go()).toBe('set'); expect(capturedFlag).toBe('set'); });"#,
            ),
        ],
    );
}

#[test]
fn a_var_keeps_the_value_of_the_file() {
    passes(
        "early-varinit",
        &[
            (
                "app.js",
                r#"import { useX } from './dep.js'; export const go = () => useX();"#,
            ),
            ("dep.js", r#"export const useX = () => 'real';"#),
            (
                "t.test.js",
                r#"import { expect, it, vi } from 'vitest';
import { go } from './app.js';
var capturedFlag = 'mine';
vi.mock('./dep.js', async () => { const before = capturedFlag; capturedFlag = 'early'; return { useX: () => [before, capturedFlag] }; });
it('x', () => { expect(go()).toEqual([undefined, 'mine']); });"#,
            ),
        ],
    );
}

#[test]
fn a_factory_assigns_a_let_after_the_original() {
    passes(
        "early-letorig",
        &[
            (
                "app.js",
                r#"import { useX } from './dep.js'; export const go = () => useX();"#,
            ),
            ("dep.js", r#"export const useX = () => 'real';"#),
            (
                "t.test.js",
                r#"import { expect, it, vi } from 'vitest';
let capturedFlag;
vi.mock('./dep.js', async (importOriginal) => { const o = await importOriginal(); capturedFlag = o.useX(); return { useX: () => 'mock ' + capturedFlag }; });
it('x', async () => { const { go } = await import('./app.js'); expect(go()).toBe('mock real'); });"#,
            ),
        ],
    );
}

#[test]
fn a_factory_reads_a_let() {
    passes(
        "early-letread",
        &[
            (
                "app.js",
                r#"import { useX } from './dep.js'; export const go = () => useX();"#,
            ),
            ("dep.js", r#"export const useX = () => 'real';"#),
            (
                "t.test.js",
                r#"import { expect, it, vi } from 'vitest';
let answer = 'one';
vi.mock('./dep.js', async () => { const now = answer; return { useX: () => now + answer }; });
it('x', async () => { const { go } = await import('./app.js'); answer = 'two'; expect(go()).toBe('onetwo'); });"#,
            ),
        ],
    );
}

#[test]
fn a_ring_waits_for_a_child_process() {
    passes(
        "early-child",
        &[
            (
                "a.js",
                r#"const b = await import('./b.js'); export const u = b.v;"#,
            ),
            ("b.js", r#"export const v = 'b';"#),
            ("m.js", r#"export const v = 'm';"#),
            (
                "t.test.js",
                r#"import { expect, it, vi } from 'vitest';
vi.mock('./m.js', async () => { const a = await import('./a.js'); return { v: 'mm' + a.u }; });
vi.mock('./b.js', async () => { const cp = await import('node:child_process'); await new Promise((r) => cp.execFile('sleep', ['0.3'], r)); return { v: 'mb' }; });
it('x', async () => { expect((await import('./m.js')).v).toBe('mmmb'); });"#,
            ),
        ],
    );
}

#[test]
fn a_factory_waits_for_a_native_job() {
    passes(
        "early-childbody",
        &[
            (
                "a.js",
                r#"const b = await import('./b.js'); export const u = b.v;"#,
            ),
            ("b.js", r#"export const v = 'b';"#),
            ("m.js", r#"export const v = 'm';"#),
            (
                "t.test.js",
                r#"import { expect, it, vi } from 'vitest';
vi.mock('./b.js', async () => { const cr = await import('node:crypto'); await new Promise((r) => cr.pbkdf2('a', 'b', 300000, 64, 'sha512', r)); return { v: 'mb' }; });
it('x', async () => { expect((await import('./a.js')).u).toBe('mb'); });"#,
            ),
        ],
    );
}

/// An `import()` of a module that is not loaded yet settles, with no mock in the file.
#[test]
fn an_import_without_mocks_settles() {
    passes(
        "early-import",
        &[
            ("x.js", "export const v = 1;"),
            ("t.test.js", "import { expect, it } from 'vitest';\nit('x', async () => { await null; expect((await import('./x.js')).v).toBe(1); }, 1000);"),
        ],
    );
}
