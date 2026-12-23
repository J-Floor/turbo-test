//! A hoisted `vi.mock` factory runs, as in Vitest, for the first import that wants its module: until
//! then nothing waits for it, and an import never gets the original in its place. Expected values
//! are Vitest's.
#![cfg(unix)]
mod common;
mod modes;
use common::{json_report, turbo_test, Project};

const APP: (&str, &str) = ("app.js", "export { v } from './m.js';\n");
const M: (&str, &str) = ("m.js", "export const v = 'm';\n");
const HEAD: &str = "import { beforeAll, expect, test, vi } from 'vitest';\n\
    const gate = vi.hoisted(() => { const g = { runs: 0 }; g.passed = new Promise((r) => { g.open = r; }); return g; });\n\
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));\n";

fn project(name: &str, test: &str, more: &[(&str, &str)]) -> Project {
    let test = format!("{HEAD}{test}\n");
    let mut files = vec![
        ("package.json", r#"{"name":"on-demand","type":"module"}"#),
        APP,
        M,
        ("t.test.js", test.as_str()),
    ];
    files.extend(more);
    modes::project(name, &files)
}

fn passes(name: &str, test: &str, more: &[(&str, &str)]) {
    for env in modes::MODES {
        modes::passes_in(&project(name, test, more), env, 1);
    }
}

#[test]
fn a_factory_nothing_imports_does_not_hold_the_file() {
    passes(
        "demand-interval",
        "vi.mock('./m.js', async () => { setInterval(() => {}, 5); await new Promise(() => {}); return { v: 'mock' }; });\n\
         test('t', () => {});",
        &[],
    );
    passes(
        "demand-server",
        "vi.mock('./m.js', async () => {\n\
           const server = (await import('node:net')).createServer();\n\
           await new Promise((r) => server.listen(0, '127.0.0.1', r));\n\
           await new Promise(() => {});\n\
         });\n\
         test('t', () => {});",
        &[],
    );
}

#[test]
fn a_test_lets_the_factory_go_on_that_its_import_waits_for() {
    let gated = "vi.mock('./m.js', async () => { gate.runs++; await gate.passed; return { v: 'mock' }; });\n";
    for (name, body) in [
        (
            "demand-gate",
            "vi.hoisted(() => { setInterval(() => {}, 5); });\n\
             test('t', async () => { const app = import('./app.js'); gate.open(); expect((await app).v).toBe('mock'); });",
        ),
        (
            "demand-hook",
            "beforeAll(async () => { setTimeout(gate.open, 30); expect((await import('./app.js')).v).toBe('mock'); });\n\
             test('t', async () => { expect((await import('./m.js')).v).toBe('mock'); });",
        ),
        (
            "demand-before",
            "beforeAll(() => { gate.open(); });\n\
             test('t', async () => { expect((await import('./app.js')).v).toBe('mock'); });",
        ),
        (
            "demand-fake",
            "test('t', async () => {\n\
               vi.useFakeTimers();\n\
               const app = import('./app.js');\n\
               await vi.advanceTimersByTimeAsync(60000);\n\
               gate.open();\n\
               expect((await app).v).toBe('mock');\n\
               vi.useRealTimers();\n\
             });",
        ),
        (
            "demand-reset",
            "test('t', async () => {\n\
               const first = import('./app.js');\n\
               await sleep(0);\n\
               vi.resetModules();\n\
               const second = import('./app.js');\n\
               await sleep(0);\n\
               gate.open();\n\
               expect([(await first).v, (await second).v, (await import('./m.js')).v]).toEqual(['mock', 'mock', 'mock']);\n\
             });",
        ),
    ] {
        passes(name, &format!("{gated}{body}"), &[]);
    }
}

#[test]
fn an_import_before_the_files_own_mock_call_gets_the_mock() {
    for (name, factory) in [
        ("demand-sync", "() => ({ v: 'mock ' + x })"),
        ("demand-async", "async () => ({ v: 'mock ' + x })"),
        (
            "demand-later",
            "async () => { await null; const read = () => x; return { v: 'mock ' + read() }; }",
        ),
    ] {
        let test = format!(
            "const x = 'x';\n\
             const {{ v }} = await import('./app.js');\n\
             vi.mock('./m.js', {factory});\n\
             test('t', () => {{ expect(v).toBe('mock x'); }});"
        );
        passes(name, &test, &[]);
    }
}

#[test]
fn an_original_waits_for_a_mock_that_reads_a_variable() {
    passes(
        "demand-below",
        "let x = 'x';\n\
         vi.mock('./low.js', async () => { const y = x; return { v: 'mock ' + y }; });\n\
         vi.mock('./m.js', async (original) => ({ ...(await original()), seen: globalThis.seen }));\n\
         test('t', async () => { expect((await import('./m.js')).seen).toBe('mock x'); });",
        &[
            ("m.js", "import './mid.js';\nexport const v = 'm';\n"),
            ("mid.js", "import { v } from './low.js';\nglobalThis.seen = v;\n"),
            ("low.js", "export const v = 'low';\n"),
        ],
    );
}

/// The import comes before the variable the factory reads: Vitest cannot make the mock, and neither
/// the original nor a late mock takes its place.
#[test]
fn a_factory_that_cannot_run_yet_fails_the_file() {
    for (name, test) in [
        (
            "demand-await",
            "const { v } = await import('./app.js');\nlet x = 'x';\n\
             vi.mock('./m.js', async () => { const y = x; return { v: 'mock ' + y }; });\n\
             test('t', () => {});",
        ),
        (
            "demand-await-sync",
            "const { v } = await import('./app.js');\nlet x = 'x';\n\
             vi.mock('./m.js', () => ({ v: 'mock ' + x }));\n\
             test('t', () => {});",
        ),
    ] {
        for env in modes::MODES {
            let run = turbo_test(
                &project(name, test, &[]).dir,
                &["--reporter", "json", "--node-features", "24"],
                env,
            );
            assert_ne!(run.code, Some(0), "{env:?} {}", run.all());
            let report = json_report(&run);
            assert_eq!(report["numPassedTests"], 0, "{env:?} {}", run.all());
            let why = "Cannot access 'x' before initialization";
            assert!(run.all().contains(why), "{env:?} {}", run.all());
        }
    }
}

#[test]
fn a_factory_runs_once() {
    passes(
        "demand-once",
        "let x = 'x';\n\
         vi.mock('./m.js', async (original) => { gate.runs++; const { v } = await original(); return { v: 'mock ' + x + v }; });\n\
         test('t', async () => {\n\
           expect((await import('./app.js')).v).toBe('mock xm');\n\
           expect((await import('./m.js')).v).toBe('mock xm');\n\
           expect(gate.runs).toBe(1);\n\
         });",
        &[],
    );
    passes(
        "demand-once-own",
        "vi.mock('./m.js', async () => { gate.runs++; read(); let z = 1; function read() { return z; } return {}; });\n\
         test('t', async () => {\n\
           await expect(import('./app.js')).rejects.toThrow();\n\
           expect(gate.runs).toBe(1);\n\
         });",
        &[],
    );
}

#[test]
fn an_import_does_not_wait_for_what_a_loaded_module_imports() {
    passes(
        "demand-loaded",
        "test('t', async () => {\n\
           expect((await import('./app.js')).v).toBe('m');\n\
           vi.doMock('./m.js', async () => { await gate.passed; return { v: 'mock' }; });\n\
           const over = import('./over.js');\n\
           expect((await Promise.race([over, sleep(500)]))?.v).toBe('m');\n\
         });",
        &[("over.js", "export { v } from './app.js';\n")],
    );
}

#[test]
fn an_original_that_fails_rejects() {
    passes(
        "demand-actual",
        "test('t', async () => {\n\
           await expect(vi.importActual('./bad.js')).rejects.toThrow('bad');\n\
           await expect(vi.importActual('./none.js')).rejects.toThrow('./none.js');\n\
         });",
        &[("bad.js", "throw new Error('bad');\nexport const v = 1;\n")],
    );
}

/// The config is read by the Vite host.
fn passes_with_config(name: &str, config: &str, files: &[(&str, &str)], tests: u64) {
    passes_in_modes(&modes::MODES[1..], name, config, files, tests);
}

type Mode = &'static [(&'static str, &'static str)];
fn passes_in_modes(modes: &[Mode], name: &str, config: &str, files: &[(&str, &str)], tests: u64) {
    let config = format!("export default {{ test: {{ {config} }} }};\n");
    let mut all = vec![
        ("package.json", r#"{"name":"on-demand","type":"module"}"#),
        ("vitest.config.mjs", config.as_str()),
        APP,
        M,
    ];
    all.extend(files);
    for env in modes {
        modes::passes_in(&modes::project(name, &all), env, tests);
    }
}

#[test]
fn a_mock_made_of_its_original_is_applied_in_a_kept_isolate() {
    let mock = "import { expect, test, vi } from 'vitest';\nimport { v } from './app.js';\n\
        vi.mock('./m.js', async (original) => ({ ...(await original()), v: 'mock' }));\n\
        test('t', async () => {\n\
          expect([v, (await vi.importActual('./m.js')).v]).toEqual(['mock', 'm']);\n\
        });\n";
    let spy = "import { expect, test, vi } from 'vitest';\nimport { f } from './f.js';\n\
        vi.mock('./f.js', { spy: true });\n\
        test('t', () => { expect([f(), vi.isMockFunction(f)]).toEqual(['f', true]); });\n";
    let auto = "import { expect, test, vi } from 'vitest';\nimport { f } from './g.js';\n\
        vi.mock('./g.js');\n\
        test('t', () => { expect(f()).toBe(undefined); });\n";
    passes_with_config(
        "demand-kept",
        "isolate: false, fileParallelism: false",
        &[
            ("f.js", "export const f = () => 'f';\n"),
            ("g.js", "export const f = () => 'f';\n"),
            ("a.test.js", mock),
            ("b.test.js", spy),
            ("c.test.js", auto),
        ],
        3,
    );
}

#[test]
fn an_unmock_comes_before_the_imports() {
    passes_with_config(
        "demand-unmock",
        "setupFiles: ['./setup.js']",
        &[
            (
                "setup.js",
                "import { vi } from 'vitest';\nvi.mock('./m.js', async () => ({ v: 'setup' }));\n",
            ),
            (
                "a.test.js",
                "import { expect, test, vi } from 'vitest';\nimport { v } from './app.js';\n\
                 vi.unmock('./m.js');\ntest('t', () => { expect(v).toBe('m'); });\n",
            ),
            (
                "b.test.js",
                "import { expect, test } from 'vitest';\nimport { v } from './app.js';\n\
                 test('t', () => { expect(v).toBe('setup'); });\n",
            ),
        ],
        2,
    );
}

#[test]
fn a_setup_files_late_mock_is_there_in_every_file_of_a_kept_isolate() {
    let dynamic = "import { expect, test } from 'vitest';\n\
        test('t', async () => {\n\
          expect((await import('./app.js')).v).toBe('setup');\n\
          expect((await import('./m.js')).v).toBe('setup');\n\
        });\n";
    let fixed = "import { expect, test } from 'vitest';\nimport { v } from './app.js';\n\
        test('t', async () => { expect([v, (await import('./m.js')).v]).toEqual(['setup', 'setup']); });\n";
    for (name, mock) in [
        (
            "demand-setup-timer",
            "async () => { await new Promise((r) => setTimeout(r, 20)); return { v: 'setup' }; }",
        ),
        (
            "demand-setup-reads",
            "async () => { const y = x; return { v: y }; }",
        ),
        ("demand-setup-sync", "() => ({ v: x })"),
    ] {
        let setup = format!(
            "import {{ vi }} from 'vitest';\nconst x = 'setup';\nvi.mock('./m.js', {mock});\n"
        );
        passes_with_config(
            name,
            "isolate: false, fileParallelism: false, setupFiles: ['./setup.js']",
            &[
                ("setup.js", setup.as_str()),
                ("a.test.js", dynamic),
                ("b.test.js", dynamic),
                ("c.test.js", fixed),
            ],
            3,
        );
    }
}

#[test]
fn a_factory_reads_what_the_file_has_set() {
    for (name, declared, factory) in [
        ("demand-var", "var x = 'x';", "async () => { const y = x; return { v: y }; }"),
        ("demand-var-sync", "var x = 'x';", "() => ({ v: x })"),
        ("demand-callback", "const x = 'x';", "() => { gate.runs++; return { v: [1].map(() => x).join() }; }"),
        ("demand-caught", "const x = 'x';", "() => { const read = () => { try { return x; } catch { return 'early'; } }; return { v: read() }; }"),
        ("demand-name", "const g2 = vi.hoisted(() => ({ x: 1 }));\nconst x = 'x';", "async () => { gate.runs++; return { v: x }; }"),
    ] {
        let test = format!(
            "{declared}\nvi.mock('./m.js', {factory});\n\
             test('t', async () => {{\n\
               expect((await import('./app.js')).v).toBe('x');\n\
               expect(gate.runs).toBeLessThan(2);\n\
             }});"
        );
        passes(name, &test, &[]);
    }
}

#[test]
fn a_module_to_mock_can_be_given_as_an_import() {
    passes(
        "demand-form",
        "const x = 'x';\n\
         vi.mock(import('./m.js'), async (original) => ({ ...(await original()), v: x }));\n\
         vi.mock(import('./f.js'), { spy: true });\n\
         test('t', async () => {\n\
           expect((await import('./app.js')).v).toBe('x');\n\
           expect(vi.isMockFunction((await import('./f.js')).f)).toBe(true);\n\
           vi.doMock(import('./later.js'), () => ({ v: 'done' }));\n\
           expect((await import('./later.js')).v).toBe('done');\n\
           vi.doUnmock(import('./later.js'));\n\
           expect((await import('./later.js')).v).toBe('later');\n\
         });",
        &[
            ("f.js", "export const f = () => 'f';\n"),
            ("later.js", "export const v = 'later';\n"),
        ],
    );
    passes(
        "demand-form-static",
        "import { v } from './app.js';\n\
         vi.mock(import('./m.js'), () => ({ v: 'mock' }));\n\
         test('t', () => { expect(v).toBe('mock'); });",
        &[],
    );
}

#[test]
fn a_slow_factory_has_the_time_of_the_test() {
    passes(
        "demand-slow",
        "vi.mock('./m.js', async () => { const b = await import('./b.js'); return { v: 'm' + b.v }; });\n\
         vi.mock('./low.js', async () => { await sleep2(2700); return { v: 'low' }; });\n\
         const sleep2 = vi.hoisted(() => (ms) => new Promise((r) => setTimeout(r, ms)));\n\
         test('t', async () => { expect((await import('./m.js')).v).toBe('mlow'); }, 3000);",
        &[
            ("b.js", "export { v } from './low.js';\n"),
            ("low.js", "export const v = 'real';\n"),
        ],
    );
}

/// The factory that asks for the original starts before the file runs, the one it waits for cannot.
#[test]
fn a_waiting_factory_does_not_start_one_that_reads_a_variable_too_early() {
    for (name, ask) in [
        (
            "demand-chain-original",
            "async (original) => ({ v: 'm' + (await original()).low })",
        ),
        (
            "demand-chain-import",
            "async () => ({ v: 'm' + (await import('./mid.js')).low })",
        ),
    ] {
        let test = format!(
            "const x = 'x';\nvi.mock('./m.js', {ask});\n\
             vi.mock('./low.js', async () => {{ await new Promise((r) => setTimeout(r, 5, x)); return {{ low: x }}; }});\n\
             test('t', async () => {{ expect((await import('./m.js')).v).toBe('mx'); }});"
        );
        passes(
            name,
            &test,
            &[
                ("m.js", "export { low } from './mid.js';\n"),
                ("mid.js", "export { low } from './low.js';\n"),
                ("low.js", "export const low = 'low';\n"),
            ],
        );
    }
}

/// Vitest keeps a module as the first file of a kept isolate loaded it, so the file with the mock may
/// see either. Vite's module runner keeps it even when that file is the one with the mock, as Vitest.
#[test]
fn a_files_mock_does_not_stay_in_a_module_that_the_next_file_uses() {
    let late =
        "import { vi } from 'vitest';\nconst x = 'setup';\nvi.mock('./m.js', () => ({ v: x }));\n";
    for (name, setup, value) in [
        ("demand-next-plain", "export {};\n", "m"),
        ("demand-next-setup", late, "setup"),
    ] {
        let without = format!(
            "import {{ expect, test }} from 'vitest';\nimport {{ v }} from './app.js';\n\
             test('t', () => {{ expect(v).toBe('{value}'); }});\n"
        );
        let with = format!(
            "import {{ expect, test, vi }} from 'vitest';\nimport {{ v }} from './app.js';\n\
             vi.mock('./m.js', () => ({{ v: 'file' }}));\n\
             test('t', () => {{ expect(['{value}', 'file']).toContain(v); }});\n"
        );
        passes_in_modes(
            &modes::MODES[1..2],
            name,
            "isolate: false, fileParallelism: false, setupFiles: ['./setup.js']",
            &[
                ("setup.js", setup),
                ("a.test.js", &without),
                ("b.test.js", &with),
                ("c.test.js", &without),
                ("d.test.js", &with),
                ("e.test.js", &without),
            ],
            5,
        );
    }
}
