//! `vi.mock` factories that import each other, with Vite's module runner (`TURBO_VITE_MODULES=1`).
//! Expected values are Vitest's.
#![cfg(unix)]

mod common;
use common::{json_report, turbo_test, Project};

fn passes(name: &str, files: &[(&str, &str)]) {
    let p = Project::new(name);
    // the module runner needs the project's Vite
    let installed = common::repo_root().join("node_modules");
    std::os::unix::fs::symlink(installed, p.path("node_modules")).unwrap();
    p.file("package.json", r#"{"name":"mock-rings","type":"module"}"#);
    for (file, contents) in files {
        p.file(file, contents);
    }
    let r = turbo_test(
        &p.dir,
        &["--reporter", "json"],
        &[("TURBO_VITE_MODULES", "1")],
    );
    assert_eq!(json_report(&r)["numPassedTests"], 1, "{}", r.all());
    assert_eq!(r.code, Some(0), "{}", r.all());
}

#[test]
fn two_factories_that_import_each_other() {
    passes(
        "vite-ring2",
        &[
            ("m0.ts", r#"export const v = 'o0';"#),
            ("m1.ts", r#"export const v = 'o1';"#),
            (
                "t.test.ts",
                r#"import { it, expect, vi } from 'vitest';
vi.mock('./m0', async (io) => { const o = await io<any>(); const n: any = await import('./m1'); return { v: 'm0(' + o.v + ',' + n.v + ')' }; });
vi.mock('./m1', async (io) => { const o = await io<any>(); const n: any = await import('./m0'); return { v: 'm1(' + o.v + ',' + n.v + ')' }; });
it('ring', async () => { const all = [];
all.push(((await import('./m0')) as any).v);
all.push(((await import('./m1')) as any).v);
expect(all.join(' ')).toBe('m0(o0,m1(o1,o0)) m1(o1,o0)'); });"#,
            ),
        ],
    );
}

#[test]
fn three_factories_in_a_ring() {
    passes(
        "vite-ring3",
        &[
            ("m0.ts", r#"export const v = 'o0';"#),
            ("m1.ts", r#"export const v = 'o1';"#),
            ("m2.ts", r#"export const v = 'o2';"#),
            (
                "t.test.ts",
                r#"import { it, expect, vi } from 'vitest';
vi.mock('./m0', async (io) => { const o = await io<any>(); const n: any = await import('./m1'); return { v: 'm0(' + o.v + ',' + n.v + ')' }; });
vi.mock('./m1', async (io) => { const o = await io<any>(); const n: any = await import('./m2'); return { v: 'm1(' + o.v + ',' + n.v + ')' }; });
vi.mock('./m2', async (io) => { const o = await io<any>(); const n: any = await import('./m0'); return { v: 'm2(' + o.v + ',' + n.v + ')' }; });
it('ring', async () => { const all = [];
all.push(((await import('./m0')) as any).v);
all.push(((await import('./m1')) as any).v);
all.push(((await import('./m2')) as any).v);
expect(all.join(' ')).toBe('m0(o0,m1(o1,m2(o2,o0))) m1(o1,m2(o2,o0)) m2(o2,o0)'); });"#,
            ),
        ],
    );
}

#[test]
fn a_ring_through_modules_that_await_at_the_top() {
    passes(
        "vite-tla",
        &[
            ("b.ts", r#"export const v = 'b';"#),
            ("c.ts", r#"export const v = 'c';"#),
            (
                "useb.ts",
                r#"const b: any = await import('./b'); export const u = 'b:' + b.v;"#,
            ),
            (
                "usec.ts",
                r#"const c: any = await import('./c'); export const u = 'c:' + c.v;"#,
            ),
            (
                "t.test.ts",
                r#"import { it, expect, vi } from 'vitest';
vi.mock('./b', async () => { const m = await import('./usec'); return { v: 'mb(' + m.u + ')' }; });
vi.mock('./c', async () => { const m = await import('./useb'); return { v: 'mc(' + m.u + ')' }; });
it('tla', async () => { const b: any = await import('./b'); const c: any = await import('./c'); expect(b.v + ' ' + c.v).toBe('mb(c:mc(b:b)) mc(b:b)'); });"#,
            ),
        ],
    );
}
