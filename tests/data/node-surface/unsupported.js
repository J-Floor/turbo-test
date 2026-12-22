import { it, expect } from 'vitest';
import util, { MIMEType } from 'node:util';
import stream, { compose } from 'node:stream';
import { fork } from 'node:cluster';
import { createTracing } from 'node:trace_events';
import { Serializer } from 'node:v8';
import { WASI } from 'node:wasi';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

it('says which name is not supported when it is used', () => {
  expect(() => compose()).toThrow('turbo-test: stream.compose is not available (turbo-test does not support it)');
  expect(() => new MIMEType('a/b')).toThrow('util.MIMEType is not available');
  expect(() => fork()).toThrow('cluster.fork is not available');
  expect(() => createTracing({ categories: [] })).toThrow('trace_events.createTracing is not available');
  expect(() => new Serializer()).toThrow('v8.Serializer is not available');
  expect(() => new (class extends WASI {})()).toThrow('wasi.WASI is not available');
});

it('keeps such a name off the objects that code checks', () => {
  expect([util.MIMEType, stream.compose, require('util').MIMEType, require('stream').compose]).toEqual([undefined, undefined, undefined, undefined]);
  expect(['compose' in stream, require('v8').Serializer, require('cluster').fork, require('dns').lookupService, require('tls').getCiphers]).toEqual([false, undefined, undefined, undefined, undefined]);
});
