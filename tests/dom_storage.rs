//! `localStorage` and `sessionStorage` as objects: the items are properties too. Expected values
//! are Vitest's with jsdom.
#![cfg(unix)]

mod common;
mod modes;

const SOURCE: &str = r##"import { beforeEach, expect, it, vi } from 'vitest';
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
it('items are properties', () => {
  for (const s of [localStorage, sessionStorage]) {
    s.setItem('a:b', 1); s.viaProperty = 'p'; s.setItem('0', 'n');
    expect(Object.keys(s)).toEqual(['a:b', 'viaProperty', '0']);
    expect({ ...s }).toEqual({ 'a:b': '1', viaProperty: 'p', 0: 'n' });
    expect(JSON.stringify(s)).toBe('{"a:b":"1","viaProperty":"p","0":"n"}');
    expect([s['a:b'], s.getItem('viaProperty'), s.nope, s.getItem('nope'), s.length, s.key(0), s.key(9)]).toEqual(['1', 'p', undefined, null, 3, 'a:b', null]);
    expect(['a:b' in s, 'nope' in s, 'getItem' in s, Object.hasOwn(s, 'a:b')]).toEqual([true, false, true, true]);
    delete s['a:b'];
    expect([s.getItem('a:b'), s.length]).toEqual([null, 2]);
  }
});
it('a member keeps its place', () => {
  localStorage.getItem = 'x'; localStorage.length = 9;
  expect([typeof localStorage.getItem, localStorage.getItem('getItem'), localStorage.length, Object.keys(localStorage)]).toEqual(['function', 'x', 2, []]);
});
it('the object', () => {
  expect([String(localStorage), localStorage instanceof Storage]).toEqual(['[object Storage]', true]);
  expect(() => new Storage()).toThrow('Illegal constructor');
  expect(() => localStorage.setItem('a')).toThrow("2 arguments required, but only 1 present");
  expect(() => Storage.prototype.getItem.call({}, 'a')).toThrow('valid instance of Storage');
});
it('it holds five million characters', () => {
  localStorage.setItem('a', 'x'.repeat(4_999_999));
  expect(() => localStorage.setItem('b', '1')).toThrow(expect.objectContaining({ name: 'QuotaExceededError' }));
  expect(Object.keys(localStorage)).toEqual(['a']);
});
it('a spy on the prototype', () => {
  const spy = vi.spyOn(Storage.prototype, 'getItem').mockReturnValue('spied');
  expect([localStorage.getItem('q'), sessionStorage.getItem('q')]).toEqual(['spied', 'spied']);
  spy.mockRestore();
  expect(localStorage.getItem('q')).toBeNull();
});
"##;

#[test]
fn a_storage_is_the_object_jsdom_has() {
    let config = "export default { test: { environment: 'jsdom' } };\n";
    for mode in modes::MODES {
        let p = modes::project(
            "dom-storage",
            &[("a.test.mjs", SOURCE), ("vitest.config.mjs", config)],
        );
        modes::passes_in(&p, mode, 5);
    }
}
