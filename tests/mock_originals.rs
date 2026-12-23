//! `importOriginal()` and `vi.importActual()` in a mock's factory: the original imports the other
//! mocks of the file, not their originals. Expected values are Vitest's.
#![cfg(unix)]

mod common;
mod modes;
use common::{json_report, turbo_test, Project};

const CHAIN: &[(&str, &str)] = &[
    ("bindings.js", r#"export const follow = () => 'real';"#),
    (
        "compose.js",
        r#"import { server } from './server.js'; import { grants } from './grants.js'; import { follow } from './bindings.js'; import { rec } from './record.js'; export const compose = () => [server(), grants(), follow(), rec()];"#,
    ),
    (
        "grants.js",
        r#"import { follow } from './bindings.js'; export const grants = () => follow();"#,
    ),
    (
        "record.js",
        r#"import { grants } from './grants.js'; export const rec = () => grants();"#,
    ),
    (
        "server.js",
        r#"import { grants } from './grants.js'; export const server = () => grants();"#,
    ),
];
const PAIR: &[(&str, &str)] = &[
    (
        "left.js",
        r#"import { right } from './right.js'; export const left = () => 'left'; export const viaRight = () => right();"#,
    ),
    (
        "right.js",
        r#"import { left } from './left.js'; export const right = () => 'right'; export const viaLeft = () => left();"#,
    ),
];

fn passes(name: &str, modules: &[(&str, &str)], source: &str) {
    for mode in ["NO_ESBUILD", "TURBO_DEFAULT_MODE", "TURBO_VITE_HOST"] {
        let p = match mode {
            "TURBO_VITE_HOST" => modes::project(name, &[]),
            _ => Project::new(name),
        };
        if mode == "TURBO_DEFAULT_MODE" {
            p.with_esbuild();
        }
        p.file(
            "package.json",
            r#"{"name":"mock-originals","type":"module"}"#,
        );
        for (file, contents) in modules {
            p.file(file, contents);
        }
        p.file("a.test.js", source);
        let r = turbo_test(&p.dir, &["--reporter", "json"], &[(mode, "1")]);
        assert_eq!(json_report(&r)["numPassedTests"], 1, "{mode}: {}", r.all());
        assert_eq!(r.code, Some(0), "{mode}: {}", r.all());
    }
}

#[test]
fn an_original_imports_a_mock_declared_before_it() {
    passes(
        "an-original-imports-a-mock-declared-befo",
        CHAIN,
        r#"import { expect, test, vi } from 'vitest';
import { compose } from './compose.js';
vi.mock('./bindings.js', async (o) => { const a = await o(); return { ...a, follow: () => 'mock ' + a.follow() }; });
vi.mock('./server.js', async (o) => { const a = await o(); return { ...a }; });
test('x', () => { expect(compose()).toEqual(['mock real', 'mock real', 'mock real', 'mock real']); });
"#,
    );
}

#[test]
fn an_original_imports_a_mock_declared_after_it() {
    passes(
        "an-original-imports-a-mock-declared-afte",
        CHAIN,
        r#"import { expect, test, vi } from 'vitest';
import { compose } from './compose.js';

vi.mock('./server.js', async (o) => { const a = await o(); return { ...a }; });
test('x', () => { expect(compose()).toEqual(['mock real', 'mock real', 'mock real', 'mock real']); });
vi.mock('./bindings.js', async (o) => { const a = await o(); return { ...a, follow: () => 'mock ' + a.follow() }; });
"#,
    );
}

#[test]
fn three_originals_that_import_each_other() {
    passes(
        "three-originals-that-import-each-other",
        CHAIN,
        r#"import { expect, test, vi } from 'vitest';
import { compose } from './compose.js';
vi.mock('./record.js', async (o) => ({ ...(await o()) }));
vi.mock('./bindings.js', async (o) => { const a = await o(); return { ...a, follow: () => 'mock ' + a.follow() }; });
vi.mock('./server.js', async (o) => { const a = await o(); return { ...a }; });
test('x', () => { expect(compose()).toEqual(['mock real', 'mock real', 'mock real', 'mock real']); });
"#,
    );
}

#[test]
fn an_original_imports_a_mock_made_at_once() {
    passes(
        "an-original-imports-a-mock-made-at-once",
        CHAIN,
        r#"import { expect, test, vi } from 'vitest';
import { compose } from './compose.js';
vi.mock('./server.js', async (o) => ({ ...(await o()) }));
vi.mock('./bindings.js', () => ({ follow: () => 'sync mock' }));
test('x', () => { expect(compose()).toEqual(['sync mock', 'sync mock', 'sync mock', 'sync mock']); });
"#,
    );
}

#[test]
fn import_actual_waits_as_import_original_does() {
    passes(
        "import-actual-waits-as-import-original-d",
        CHAIN,
        r#"import { expect, test, vi } from 'vitest';
import { compose } from './compose.js';
vi.mock('./server.js', async () => ({ ...(await vi.importActual('./server.js')) }));
vi.mock('./bindings.js', async () => { const a = await vi.importActual('./bindings.js'); return { ...a, follow: () => 'mock ' + a.follow() }; });
test('x', () => { expect(compose()).toEqual(['mock real', 'mock real', 'mock real', 'mock real']); });
"#,
    );
}

#[test]
fn a_slow_mock_deep_below_an_original() {
    passes(
        "a-slow-mock-deep-below-an-original",
        CHAIN,
        r#"import { expect, test, vi } from 'vitest';
import { compose } from './compose.js';
vi.mock('./server.js', async (o) => ({ ...(await o()) }));
vi.mock('./grants.js', async (o) => { const a = await o(); return { ...a, grants: () => 'g ' + a.grants() }; });
vi.mock('./bindings.js', async (o) => { await new Promise((r) => setTimeout(r, 20)); const a = await o(); return { ...a, follow: () => 'mock ' + a.follow() }; });
test('x', () => { expect(compose()).toEqual(['g mock real', 'g mock real', 'mock real', 'g mock real']); });
"#,
    );
}

#[test]
fn originals_that_import_each_others_mocks_end() {
    passes(
        "originals-that-import-each-others-mocks-",
        PAIR,
        r#"import { expect, test, vi } from 'vitest';
import { left, viaRight } from './left.js'; import { right, viaLeft } from './right.js';
vi.mock('./left.js', async (o) => { const a = await o(); return { ...a, left: () => 'mock ' + a.left() }; });
vi.mock('./right.js', async (o) => { const a = await o(); return { ...a, right: () => 'mock ' + a.right() }; });
test('x', () => { expect([left(), right()]).toEqual(['mock left', 'mock right']); });
"#,
    );
}

#[test]
fn an_original_that_reaches_its_own_mock_does_not_wait() {
    passes(
        "an-original-that-reaches-its-own-mock-do",
        PAIR,
        r#"import { expect, test, vi } from 'vitest';
import { left } from './left.js';
vi.mock('./left.js', async (o) => { const a = await o(); return { ...a, left: () => 'mock ' + a.left() }; });
test('x', () => { expect(left()).toEqual('mock left'); });
"#,
    );
}
