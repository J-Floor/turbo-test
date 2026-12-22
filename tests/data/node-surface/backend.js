import { it, expect } from 'vitest';
import { validateHeaderName, validateHeaderValue, maxHeaderSize } from 'node:http';
import http from 'node:http';
import { SocketAddress, Stream, Socket } from 'node:net';
import { ChildProcess, spawn } from 'node:child_process';
import { createScript } from 'node:vm';
import { clearScreenDown } from 'node:readline';
import { createInterface } from 'node:readline/promises';
import cluster, { isPrimary, isWorker } from 'node:cluster';
import { getEnabledCategories } from 'node:trace_events';
import * as wasi from 'node:wasi';
import * as inspector from 'node:inspector/promises';

it('validates header names and values as Node', () => {
  validateHeaderName('x-a');
  validateHeaderValue('x', 'a\tb é');
  expect(() => validateHeaderName('a b')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_HTTP_TOKEN', message: 'Header name must be a valid HTTP token ["a b"]' }));
  expect(() => validateHeaderName('', 'Trailer name')).toThrow('Trailer name must be a valid HTTP token [""]');
  expect(() => validateHeaderValue('x', 'a\nb')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_CHAR', message: 'Invalid character in header content ["x"]' }));
  expect(() => validateHeaderValue('x', undefined)).toThrow(expect.objectContaining({ code: 'ERR_HTTP_INVALID_HEADER_VALUE', message: 'Invalid value "undefined" for header "x"' }));
  expect([maxHeaderSize, typeof http.validateHeaderValue]).toEqual([16384, 'function']);
});

it('has the small net, child_process, vm and readline names', async () => {
  expect(new SocketAddress()).toMatchObject({ address: '127.0.0.1', port: 0, family: 'ipv4', flowlabel: 0 });
  expect(new SocketAddress({ family: 'IPv6' }).address).toBe('::');
  expect(Stream).toBe(Socket);
  const child = spawn('true');
  expect(child).toBeInstanceOf(ChildProcess);
  await new Promise((resolve) => child.on('close', resolve));
  expect(createScript('1 + 1').runInThisContext()).toBe(2);
  let written = '';
  clearScreenDown({ write: (data) => { written = data; return true; } });
  expect(written).toBe('\x1b[0J');
  expect(typeof createInterface({ input: process.stdin, output: process.stdout }).question).toBe('function');
});

it('loads the modules that were missing', () => {
  expect([isPrimary, isWorker, cluster.isMaster, getEnabledCategories(), typeof wasi.WASI, typeof inspector.Session]).toEqual([true, false, true, undefined, 'function', 'function']);
});
