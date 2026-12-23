import * as os from 'node:os';
import path from 'node:path';
import { hostname } from 'os';
import { expect, test, vi } from 'vitest';
import Kind, { address, calls, holder, later, list, one } from './things.ts';

vi.mock('node:os', { spy: true });
vi.mock('node:path', { spy: true });
vi.mock('./things.ts', { spy: true });

test('a builtin works and is spied on', () => {
  expect(vi.isMockFunction(os.hostname)).toBe(true);
  expect(hostname().length).toBeGreaterThan(0);
  expect(os.hostname).toHaveBeenCalledTimes(1);
  expect(os.default.hostname).toBe(os.hostname);
  expect(os.EOL).toBe('\n');
  expect(path.join('a', 'b')).toBe('a/b');
  expect(path.join).toHaveBeenCalledWith('a', 'b');
});
test('a spied builtin can be given a result', () => {
  vi.mocked(os.hostname).mockReturnValue('made-up');
  expect(hostname()).toBe('made-up');
});
test('import() of a builtin', async () => {
  expect((await import('node:os')).hostname).toBe(hostname);
  vi.doMock('node:url', { spy: true });
  const { fileURLToPath } = await import('node:url');
  expect(fileURLToPath('file:///a')).toBe('/a');
  expect(fileURLToPath).toHaveBeenCalledWith('file:///a');
  const real = await vi.importActual<typeof import('node:url')>('node:url');
  expect(vi.isMockFunction(real.fileURLToPath)).toBe(false);
});
test('a module of the project works and is spied on', async () => {
  expect([one(), new Kind().two(), holder.value(), list[0](), await later()]).toEqual([1, 2, 7, 'listed', 5]);
  for (const spied of [one, Kind, new Kind().two, holder.value, list[0], later]) expect(vi.isMockFunction(spied)).toBe(true);
  expect(one).toHaveBeenCalledTimes(1);
  expect(new Kind()).toBeInstanceOf(Kind);
  expect(address.href).toBe('http://example.com/');
});
test('its own calls through an object reach the spies', () => {
  expect(calls.outer()).toBe('inner');
  expect(calls.inner).toHaveBeenCalledTimes(1);
  vi.mocked(calls.inner).mockReturnValue('changed');
  expect(calls.outer()).toBe('changed');
});
test('options without spy make an automock', async () => {
  vi.doMock('./things.ts', {});
  const automocked = await import('./things.ts');
  expect([vi.isMockFunction(automocked.one), automocked.one()]).toEqual([true, undefined]);
  vi.doMock('node:querystring', { spy: false });
  expect((await import('node:querystring')).parse('a=1')).toBe(undefined);
});
