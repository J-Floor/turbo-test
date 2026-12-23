//! With `isolate: false` a module mocked in one file is itself again in the next, and what a setup
//! file has mocked stays so, as in Vitest.
#![cfg(unix)]
mod common;
mod modes;

const MOCKS: &str = "import { expect, test, vi } from 'vitest';\n\
    import * as dep from './dep.js';\n\
    import url from 'node:url';\n\
    import { v } from './shared.js';\n\
    vi.mock('./dep.js', () => ({ v: 'mocked' }));\n\
    vi.mock('node:url', () => ({ default: { made: 'up' } }));\n\
    test('mocks', async () => {\n\
    \u{20} vi.doMock('./later.js', () => ({ v: 'mocked' }));\n\
    \u{20} expect([dep.v, url.made, v, (await import('./later.js')).v]).toEqual(['mocked', 'up', 'from setup', 'mocked']);\n\
    \u{20} vi.doMock('./shared.js', () => ({ v: 'over the setup file' }));\n\
    \u{20} expect((await import('./shared.js')).v).toBe('over the setup file');\n\
    });\n";
const READS: &str = "import { expect, test } from 'vitest';\n\
    import * as dep from './dep.js';\n\
    import url from 'node:url';\n\
    import { v } from './shared.js';\n\
    test('reads', async () => {\n\
    \u{20} expect([dep.v, typeof url.fileURLToPath, v, (await import('./later.js')).v]).toEqual(['real', 'function', 'from setup', 'real']);\n\
    });\n";

#[test]
fn the_mocks_of_a_file_end_with_it() {
    let real = "export const v = 'real';\n";
    let files = [
        ("package.json", r#"{"name":"kept-mocks","type":"module"}"#),
        (
            "vitest.config.mjs",
            "export default { test: { isolate: false, setupFiles: ['./setup.js'] } };\n",
        ),
        (
            "setup.js",
            "import { vi } from 'vitest';\nvi.mock('./shared.js', () => ({ v: 'from setup' }));\n",
        ),
        ("dep.js", real),
        ("later.js", real),
        ("shared.js", real),
        ("a.test.js", MOCKS),
        ("b.test.js", READS),
        ("c.test.js", READS),
        ("d.test.js", MOCKS),
        ("e.test.js", READS),
    ];
    // the config is read by the Vite host
    for env in &modes::MODES[1..] {
        modes::passes_in(&modes::project("kept-mocks", &files), env, 5);
    }
}
