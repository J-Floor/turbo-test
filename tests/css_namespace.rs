//! The global `CSS` namespace in the DOM environments (turbo-test#508), shaped as each library
//! shows it under Vitest 5.1.2: turbo-dom's is Chrome's; jsdom 31.3's has `escape`, `supports`
//! and `registerProperty` behind an accessor with a setter; happy-dom 21's is a fresh object
//! per read of a getter-only global, its `supports` always true and its unit factories own
//! members. The values below were observed by running the same fixtures under Vitest. The node
//! environment has none. Every file installs its own, so one that replaced `CSS` leaves nothing
//! to the next, on a fresh isolate or a reused one.
#![cfg(unix)]

mod common;
use common::{json_report, turbo_test, Project};

/// `escape` over the CSSOM serialize-an-identifier vectors (all three libraries agree).
const ESCAPE: &str = r#"
test('CSS.escape serializes identifiers', () => {
  const inputs = ['a b', '', '\0', '0a', '-0a', '-', '--', '-a', '\x01\x7f', 'a\u0080b', 'é', 'a.b#c', '_x', '9', '-9', '\x1f', '\uFFFF', 'a\0b', '--0', '-_', '😀0'];
  expect(inputs.map((text) => CSS.escape(text))).toEqual([
    'a\\ b', '', '\uFFFD', '\\30 a', '-\\30 a', '\\-', '--', '-a', '\\1 \\7f ', 'a\u0080b', 'é', 'a\\.b\\#c', '_x', '\\39 ', '-\\39 ', '\\1f ', '\uFFFF', 'a\uFFFDb', '--0', '-_', '😀0',
  ]);
  expect(CSS.escape('\ud800') === '\ud800' && CSS.escape('a\udc00') === 'a\udc00').toBe(true);
  expect([CSS.escape(undefined), CSS.escape(null), CSS.escape(12), CSS.escape({ toString() { return '1x'; } })]).toEqual(['undefined', 'null', '\\31 2', '\\31 x']);
});
"#;

/// `supports` of Chrome and jsdom: both call forms, `selector()`, the declaration grammar.
const SUPPORTS: &str = r#"
test('CSS.supports answers both call forms', () => {
  const call = (...args) => { try { return CSS.supports(...args); } catch (e) { return e.name; } };
  expect([
    call('display', 'grid'), call('display', 'nope'), call('nope', 'x'),
    call('display: grid'), call('(display: grid)'), call('(display: grid) and (nope: x)'),
    call('(display: grid) or (nope: x)'), call('not (display: nope)'),
    call('selector(a > b)'), call('selector(:bogus)'), call('selector(:has(a))'),
    call('display', 'grid !important'), call(' color', 'red'), call('COLOR', 'RED'),
    call('display', 'grid', 'ignored'), call(undefined), call(),
    call(Symbol()), call('display', Symbol()),
  ]).toEqual([
    true, false, false, true, true, false, true, true, true, false, true, false, false,
    true, true, false, 'TypeError', 'TypeError', 'TypeError',
  ]);
  expect(() => CSS.escape()).toThrow(TypeError);
  expect(() => CSS.escape(Symbol())).toThrow(TypeError);
});
"#;

const CHROME: &str = r#"
test('Chrome: a plain, non-constructible namespace', () => {
  const own = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
  const tag = Object.getOwnPropertyDescriptor(CSS, Symbol.toStringTag);
  expect(typeof CSS).toBe('object');
  expect(Object.prototype.toString.call(CSS)).toBe('[object CSS]');
  expect(Object.getPrototypeOf(CSS)).toBe(Object.prototype);
  expect([own.writable, own.enumerable, own.configurable]).toEqual([true, false, true]);
  expect([tag.value, tag.writable, tag.enumerable, tag.configurable]).toEqual(['CSS', false, false, true]);
  expect(window.CSS).toBe(CSS);
  expect(() => new CSS()).toThrow(TypeError);
  expect(() => CSS()).toThrow(TypeError);
  expect(() => new CSS.supports('display')).toThrow(TypeError);
  expect(String(CSS.escape)).toBe('function escape() { [native code] }');
  expect([CSS.escape.length, CSS.supports.length, CSS.px.length]).toEqual([1, 1, 1]);
  expect(typeof CSS.registerProperty).toBe('undefined');
  expect(Object.getOwnPropertyNames(CSS)).toEqual([
    'Hz', 'Q', 'cap', 'ch', 'cm', 'cqb', 'cqh', 'cqi', 'cqmax', 'cqmin', 'cqw', 'deg', 'dpcm', 'dpi',
    'dppx', 'dvb', 'dvh', 'dvi', 'dvmax', 'dvmin', 'dvw', 'em', 'escape', 'ex', 'fr', 'grad', 'ic', 'in',
    'kHz', 'lh', 'lvb', 'lvh', 'lvi', 'lvmax', 'lvmin', 'lvw', 'mm', 'ms', 'number', 'pc', 'percent',
    'pt', 'px', 'rad', 'rcap', 'rch', 'rem', 'rex', 'ric', 'rlh', 's', 'supports', 'svb', 'svh', 'svi',
    'svmax', 'svmin', 'svw', 'turn', 'vb', 'vh', 'vi', 'vmax', 'vmin', 'vw', 'x',
  ]);
  expect([String(CSS.px(5)), String(CSS.percent(50)), CSS.number(2).value]).toEqual(['5px', '50%', 2]);
});
test('Chrome: a replaced CSS is a plain assignment', () => {
  const original = CSS;
  globalThis.CSS = { mine: 1 };
  expect([CSS.mine, window.CSS.mine, typeof CSS.supports]).toEqual([1, 1, 'undefined']);
  globalThis.CSS = original;
});
"#;

const JSDOM: &str = r#"
test('jsdom: escape, supports and registerProperty behind an accessor', () => {
  const own = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
  const call = (f) => { try { return f(); } catch (e) { return e.name; } };
  expect(typeof CSS).toBe('object');
  expect(Object.prototype.toString.call(CSS)).toBe('[object CSS]');
  expect([typeof own.get, typeof own.set, own.enumerable, own.configurable]).toEqual(['function', 'function', false, true]);
  expect([CSS === CSS, window.CSS === CSS]).toEqual([true, true]);
  expect(Object.getOwnPropertyNames(CSS)).toEqual(['escape', 'registerProperty', 'supports']);
  expect(Object.getOwnPropertySymbols(CSS).map(String)).toEqual(['Symbol(Symbol.toStringTag)']);
  const member = Object.getOwnPropertyDescriptor(CSS, 'supports');
  expect([member.writable, member.enumerable, member.configurable, CSS.escape.length, CSS.supports.length, CSS.registerProperty.length]).toEqual([true, true, true, 1, 1, 1]);
  expect([typeof CSS.px, typeof CSS.highlights, typeof CSS.paintWorklet]).toEqual(['undefined', 'undefined', 'undefined']);
  expect([call(() => new CSS()), call(() => CSS())]).toEqual(['TypeError', 'TypeError']);
});
test('jsdom: registerProperty checks the name and refuses a repeat', () => {
  const call = (d) => { try { return CSS.registerProperty(d); } catch (e) { return e.name; } };
  expect([
    call({ name: '--x', syntax: '*', inherits: false }), call({ name: '--x', syntax: '*', inherits: false }),
    call({ name: 'bad', syntax: '*', inherits: false }), call({ name: '--', inherits: false }),
    call({ name: '--y', inherits: true }), call(), call(null), call('text'), call({ inherits: true }),
  ]).toEqual([undefined, 'InvalidModificationError', 'SyntaxError', 'SyntaxError', undefined, 'TypeError', 'TypeError', 'TypeError', 'TypeError']);
});
test('jsdom: assigning CSS keeps the accessor and replaces the value', () => {
  const original = CSS;
  globalThis.CSS = { mine: 1 };
  const own = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
  expect([CSS.mine, window.CSS.mine, typeof CSS.supports, typeof own.get]).toEqual([1, 1, 'undefined', 'function']);
  globalThis.CSS = original;
});
"#;

const HAPPY: &str = r#"
test('happy-dom: a fresh object per read of a getter-only global', () => {
  const own = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
  expect([typeof own.get, own.set, own.enumerable, own.configurable]).toEqual(['function', undefined, false, true]);
  expect(Object.prototype.toString.call(CSS)).toBe('[object Object]');
  expect([CSS === CSS, window.CSS === window.CSS, CSS.constructor.name]).toEqual([false, false, 'CSS']);
  expect(Object.getOwnPropertyNames(Object.getPrototypeOf(CSS))).toEqual(['constructor', 'supports', 'escape']);
  expect(Object.getOwnPropertyNames(CSS)).toEqual([
    'Hz', 'Q', 'ch', 'cm', 'deg', 'dpcm', 'dpi', 'dppx', 'em', 'ex', 'fr', 'grad', 'in', 'kHz', 'mm',
    'ms', 'number', 'pc', 'percent', 'pt', 'px', 'rad', 'rem', 's', 'turn', 'vh', 'vmax', 'vmin', 'vw',
  ]);
  const supports = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(CSS), 'supports');
  const px = Object.getOwnPropertyDescriptor(CSS, 'px');
  expect([supports.enumerable, supports.value.length, px.enumerable, px.value.length]).toEqual([false, 2, true, 1]);
  expect(typeof CSS.registerProperty).toBe('undefined');
  expect(() => new CSS()).toThrow(TypeError);
  expect(() => CSS()).toThrow(TypeError);
});
test('happy-dom: supports answers true to anything, escape reads String()', () => {
  expect([CSS.supports('display', 'nope'), CSS.supports('nope: x'), CSS.supports(), CSS.supports(Symbol())]).toEqual([true, true, true, true]);
  expect([CSS.escape(), CSS.escape(Symbol()), CSS.escape(undefined), CSS.escape(12)]).toEqual(['undefined', 'Symbol\\(\\)', 'undefined', '\\31 2']);
});
test('happy-dom: the unit factories build unit values', () => {
  const value = CSS.px(5);
  expect([value.unit, value.value, Object.keys(value), value.constructor.name]).toEqual(['px', 5, ['unit', 'value'], 'CSSUnitValue']);
  expect(() => CSS.px('5')).toThrow(TypeError);
});
test('happy-dom: assigning CSS throws in strict code', () => {
  expect(() => { 'use strict'; globalThis.CSS = { mine: 1 }; }).toThrow(TypeError);
});
"#;

fn suite(environment: &str) -> String {
    let body = match environment {
        "turbo-dom" => format!("{CHROME}{ESCAPE}{SUPPORTS}"),
        "happy-dom" => format!("{HAPPY}{ESCAPE}"),
        _ => format!("{JSDOM}{ESCAPE}{SUPPORTS}"),
    };
    format!("// @vitest-environment {environment}\n{body}")
}

const NODE: &str = r#"// @vitest-environment node
test('the node environment has no CSS', () => {
  expect(typeof CSS).toBe('undefined');
});
"#;

const AUTO: &str = "document.body;\n";

fn run(p: &Project, reuse: bool) -> serde_json::Value {
    let env: &[(&str, &str)] = if reuse {
        &[("TURBO_REUSE_ISOLATE", "1")]
    } else {
        &[]
    };
    let r = turbo_test(&p.dir, &["--reporter", "json", "--jobs", "1"], env);
    let j = json_report(&r);
    assert_eq!(
        j["numFailedTests"].as_u64(),
        Some(0),
        "reuse={reuse}:\n{}",
        r.all()
    );
    j
}

/// Each environment shows its library's `CSS`; the node environment shows none (a reused
/// isolate keeps the DOM across files, as with `document`, so node joins the fresh run only).
#[test]
fn css_namespace_follows_each_dom_environment() {
    for reuse in [false, true] {
        let p = Project::new(&format!("css-namespace-{reuse}"));
        p.file("package.json", r#"{ "name": "css-namespace" }"#);
        p.file("vitest.config.js", "export default { test: {} };\n");
        p.file("a_jsdom.test.js", &suite("jsdom"));
        p.file("b_turbo.test.js", &suite("turbo-dom"));
        p.file("c_happy.test.js", &suite("happy-dom"));
        p.file("d_auto.test.js", &format!("{AUTO}{}", suite("jsdom")));
        if !reuse {
            p.file("e_node.test.js", NODE);
        }
        // jsdom 5 + 2 tests, turbo-dom 4, happy-dom 5, auto 5 + node 1
        let j = run(&p, reuse);
        let expected = if reuse { 19 } else { 20 };
        assert_eq!(
            j["numPassedTests"].as_u64(),
            Some(expected),
            "reuse={reuse}"
        );
    }
}

const REPLACE: &str =
    "globalThis.CSS = { mine: 1 };\ntest('replaced', () => expect(CSS.mine).toBe(1));\n";
const FRESH: &str = r#"
test('a file that replaced CSS leaves nothing', () => {
  expect(CSS.mine).toBeUndefined();
  expect(typeof CSS.supports).toBe('function');
  expect(CSS.registerProperty === undefined || CSS.registerProperty({ name: '--x', syntax: '*', inherits: false }) === undefined).toBe(true);
});
"#;

/// DOM -> DOM and DOM -> node -> DOM sequences: a file that replaced `CSS` (or registered a
/// property) does not leak into the next one, whichever isolate mode runs them.
#[test]
fn css_namespace_is_installed_again_for_every_file() {
    for reuse in [false, true] {
        let p = Project::new(&format!("css-namespace-seq-{reuse}"));
        p.file("package.json", r#"{ "name": "css-namespace-seq" }"#);
        p.file("vitest.config.js", "export default { test: {} };\n");
        p.file(
            "a_replace.test.js",
            &format!("// @vitest-environment jsdom\n{REPLACE}"),
        );
        p.file(
            "b_fresh.test.js",
            &format!("// @vitest-environment jsdom\n{FRESH}"),
        );
        if !reuse {
            p.file("c_node.test.js", NODE);
        }
        p.file(
            "d_replace.test.js",
            &format!("// @vitest-environment turbo-dom\n{REPLACE}"),
        );
        p.file(
            "e_fresh.test.js",
            &format!("// @vitest-environment happy-dom\n{FRESH}"),
        );
        p.file(
            "f_fresh.test.js",
            &format!("// @vitest-environment jsdom\n{FRESH}"),
        );
        let j = run(&p, reuse);
        let expected = if reuse { 5 } else { 6 };
        assert_eq!(
            j["numPassedTests"].as_u64(),
            Some(expected),
            "reuse={reuse}"
        );
    }
}
