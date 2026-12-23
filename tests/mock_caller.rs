//! The paths of vi.importActual, importMock, doMock and doUnmock belong to the module that calls
//! them. Expected values are Vitest's.
#![cfg(unix)]
mod common;
mod modes;

const HELPER: &str = r#"import { vi } from 'vitest';
export const actual = async (name) => { await null; return vi.importActual(`./${name}.js`); };
export const text = (name) => vi.importActual(`./${name}.txt?raw`);
export const mocked = () => vi.importMock('./value.js');
export const replace = () => vi.doMock('./value.js', () => ({ v: () => 'mock' }));
export const restore = () => vi.doUnmock('./value.js');
export const load = () => import('./value.js');
"#;
const SOURCE: &str = r#"import { expect, it, vi } from 'vitest';
import * as help from './lib/help.js';
it('importActual', async () => { expect((await help.actual('value')).v()).toBe('real'); expect((await vi.importActual('./value.js')).v()).toBe('wrong'); });
it('a query', async () => { expect((await help.text('t')).default).toBe('a\nb\n'); });
it('doMock and doUnmock', async () => { help.replace(); vi.resetModules(); expect((await help.load()).v()).toBe('mock'); expect((await import('./value.js')).v()).toBe('wrong'); help.restore(); vi.resetModules(); expect((await help.load()).v()).toBe('real'); });
it('the end of a mock', async () => { const mock = help.replace(); vi.resetModules(); expect((await help.load()).v()).toBe('mock'); mock[Symbol.dispose](); vi.resetModules(); expect((await help.load()).v()).toBe('real'); });
it('the stack settings stay', () => { const own = () => 'own'; Error.prepareStackTrace = own; try { vi.doUnmock('./x.js'); expect(Error.prepareStackTrace).toBe(own); } finally { delete Error.prepareStackTrace; } });
"#;

const AUTOMOCK: &str = r#"import { expect, it } from 'vitest'; import * as help from './lib/help.js';
it('importMock', async () => { expect((await help.mocked()).v()).toBe(undefined); });
"#;

#[test]
fn a_helper_names_modules_from_its_own_folder() {
    for mode in modes::MODES {
        // Vite's module runner has no automocks
        let modules = mode.contains(&("TURBO_VITE_MODULES", "1"));
        let automock = if modules { "none.js" } else { "b.test.js" };
        let files = [
            ("a.test.js", SOURCE),
            (automock, AUTOMOCK),
            ("package.json", r#"{"name":"mock-caller","type":"module"}"#),
            ("value.js", "export const v = () => 'wrong';\n"),
            ("lib/help.js", HELPER),
            ("lib/value.js", "export const v = () => 'real';\n"),
            ("lib/t.txt", "a\nb\n"),
        ];
        modes::passes_in(
            &modes::project("mock-caller", &files),
            mode,
            if modules { 5 } else { 6 },
        );
    }
}
