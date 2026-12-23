//! What `vi.resetModules()` leaves of a mock. Expected values are Vitest's.
#![cfg(unix)]
mod common;
mod modes;

const TEST: &str = "import { expect, it, vi } from 'vitest';
it('a factory runs once', async () => {
  let calls = 0;
  vi.doMock('./dep.js', () => ({ value: ++calls }));
  const first = await import('./dep.js');
  vi.resetModules();
  expect(await import('./dep.js')).toBe(first);
  expect((await import('./uses.js')).value).toBe(1);
  vi.doMock('./dep.js', () => ({ value: ++calls }));
  vi.resetModules();
  expect((await import('./uses.js')).value).toBe(2);
});
it('a mock made from the module', async () => {
  vi.doMock('./dep.js', { spy: true });
  vi.resetModules();
  const first = await import('./dep.js');
  vi.resetModules();
  expect(await import('./dep.js')).toBe(first);
});
";
// (the other modes keep the failure, and the module of a file in __mocks__)
const VITE_MODE: &str = "import { expect, it, vi } from 'vitest';
it('a factory that failed runs again', async () => {
  let calls = 0;
  vi.doMock('./dep.js', () => { if (++calls < 2) throw new Error('not yet'); return { value: 'late' }; });
  await expect(import('./dep.js')).rejects.toThrow();
  vi.resetModules();
  expect((await import('./dep.js')).value).toBe('late');
});
it('a file in __mocks__ runs again', async () => {
  vi.doMock('./filed.js');
  const first = await import('./filed.js');
  expect(await import('./filed.js')).toBe(first);
  vi.resetModules();
  const second = await import('./filed.js');
  expect([first.value, second.value, second === first]).toEqual(['mock', 'mock', false]);
  let calls = 0;
  vi.doMock('./filed.js', () => ({ value: ++calls }));
  await import('./filed.js');
  vi.resetModules();
  expect((await import('./filed.js')).value).toBe(1);
});
";

#[test]
fn a_mock_after_a_reset() {
    let mut files = [
        ("a.test.js", TEST),
        ("dep.js", "export const value = 'real';"),
        ("uses.js", "export { value } from './dep.js';"),
        ("filed.js", "export const value = 'real';"),
        ("__mocks__/filed.js", "export const value = 'mock';"),
    ];
    for mode in modes::MODES {
        modes::passes_in(&modes::project("mock-reset", &files), mode, 2);
    }
    files[0].1 = VITE_MODE;
    modes::passes_in(&modes::project("mock-reset", &files), modes::MODES[2], 2);
}
