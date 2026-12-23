//! vi.mock of a Node builtin reaches every import of it: static or `import()`, by either spelling,
//! in the test file and in the modules it loads, also in a project that has no esbuild. And
//! `{ spy: true }`, for a builtin and for the project's own modules.
#![cfg(unix)]
mod common;
mod modes;
use common::{json_report, turbo_test, Project};

const FILES: [(&str, &str); 3] = [
    ("package.json", r#"{"name":"mock-builtin","type":"module"}"#),
    (
        "reader.ts",
        "import { existsSync } from 'node:fs';\n\
         export const there = (path: string) => existsSync(path);\n\
         export const later = async (path: string) => (await import('fs')).existsSync(path);\n",
    ),
    (
        "mock.test.ts",
        "import * as fs from 'node:fs';\n\
         import { existsSync } from 'fs';\n\
         import { expect, test, vi } from 'vitest';\n\
         import { later, there } from './reader.ts';\n\
         vi.mock('node:fs', async (original) => {\n\
           const real = await original<typeof import('node:fs')>();\n\
           const existsSync = vi.fn((path: string) => path === 'made-up' || real.existsSync(path));\n\
           return { ...real, existsSync, default: { ...real, existsSync } };\n\
         });\n\
         vi.mock('os', () => ({ hostname: () => 'made-up' }));\n\
         test('static imports', () => {\n\
           expect([existsSync('made-up'), fs.existsSync('made-up'), there('made-up'), there('other')]).toEqual([true, true, true, false]);\n\
           expect(vi.isMockFunction(fs.existsSync)).toBe(true);\n\
         });\n\
         test('a spy on the mocked namespace', () => {\n\
           const spy = vi.spyOn(fs, 'existsSync').mockReturnValue(false);\n\
           expect(there('made-up')).toBe(false);\n\
           spy.mockRestore();\n\
         });\n\
         test('import()', async () => {\n\
           expect(await later('made-up')).toBe(true);\n\
           expect((await import('node:os')).hostname()).toBe('made-up');\n\
           expect((await vi.importActual<typeof import('node:fs')>('node:fs')).existsSync('made-up')).toBe(false);\n\
         });\n\
         test('vi.doMock and vi.doUnmock', async () => {\n\
           vi.doMock('node:path', () => ({ sep: 'made-up' }));\n\
           expect((await import('node:path')).sep).toBe('made-up');\n\
           vi.doUnmock('node:path');\n\
           expect((await import('node:path')).sep).toBe('/');\n\
         });\n",
    ),
];

#[test]
fn a_mocked_builtin_is_mocked_everywhere() {
    for env in modes::MODES {
        modes::passes_in(&modes::project("mock-builtin", &FILES), env, 4);
    }
}

/// (There a spy cannot replace a member of the mock's namespace.)
#[test]
fn also_without_esbuild() {
    let p = Project::new("mock-builtin-bare");
    for (path, source) in FILES {
        p.file(path, source);
    }
    let run = turbo_test(
        &p.dir,
        &[
            "--jobs",
            "1",
            "--reporter",
            "json",
            "-t",
            "import|vi.doMock",
        ],
        &[],
    );
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], 3, "{}", run.all());
}

const SPIES: [(&str, &str); 3] = [
    ("package.json", r#"{"name":"mock-spy","type":"module"}"#),
    ("things.ts", include_str!("data/mock-spy/things.ts")),
    ("spy.test.ts", include_str!("data/mock-spy/spy.test.ts")),
];

/// `{ spy: true }` in the place of a factory: the module works, and its functions are spies.
#[test]
fn a_module_can_be_spied_whole() {
    for env in modes::MODES {
        modes::passes_in(&modes::project("mock-spy", &SPIES), env, 6);
    }
}
