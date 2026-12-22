import { expect, it, vi } from 'vitest';
import { execve, stdin } from 'node:process';
import { Performance, timerify } from 'node:perf_hooks';
import { watchFile } from 'node:fs';
import punycode, { toASCII } from 'punycode';

it('refuses what would replace or end the test run', () => {
  expect(() => execve('/bin/true', ['true'])).toThrow("turbo-test: process.execve('/bin/true') would end the test run itself");
  expect(() => process.abort()).toThrow(expect.objectContaining({ code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' }));
});

it('lets a test replace them', () => {
  const spy = vi.spyOn(process, 'execve').mockImplementation(() => {});
  process.execve('/bin/true', ['true']);
  expect(spy).toHaveBeenCalledWith('/bin/true', ['true']);
  spy.mockRestore();
  const written = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  process.stdout.write('hidden');
  expect(written).toHaveBeenCalledWith('hidden');
  written.mockRestore();
  vi.spyOn(process, 'stdin', 'get').mockReturnValue('typed');
  expect(process.stdin).toBe('typed');
  vi.restoreAllMocks();
  expect(process.stdin).toBe(stdin);
});

it('has the names as imports', () => {
  expect([typeof watchFile, typeof timerify, Performance]).toEqual(['function', 'function', globalThis.Performance]);
  expect([toASCII, punycode.toASCII('\u00fc.example')]).toEqual([punycode.toASCII, 'xn--tda.example']);
});
