import { it, expect } from 'vitest';
import assert, { CallTracker } from 'node:assert';
import crypto, { argon2Sync } from 'node:crypto';
import { fork } from 'node:cluster';
import { createTracing } from 'node:trace_events';
import { startCpuProfile } from 'node:v8';
import { WASI } from 'node:wasi';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

it('says which name is not supported when it is used', () => {
  expect(() => argon2Sync()).toThrow('turbo-test: crypto.argon2Sync is not available (turbo-test does not support it)');
  expect(() => new CallTracker()).toThrow('assert.CallTracker is not available');
  expect(() => fork()).toThrow('cluster.fork is not available');
  expect(() => createTracing({ categories: [] })).toThrow('trace_events.createTracing is not available');
  expect(() => startCpuProfile()).toThrow('v8.startCpuProfile is not available');
  expect(() => new (class extends WASI {})()).toThrow('wasi.WASI is not available');
});

it('keeps such a name off the objects that code checks', () => {
  expect([assert.CallTracker, crypto.argon2Sync, require('assert').CallTracker, require('crypto').argon2Sync]).toEqual([undefined, undefined, undefined, undefined]);
  expect(['argon2Sync' in crypto, require('v8').startCpuProfile, require('cluster').fork, require('wasi').WASI]).toEqual([false, undefined, undefined, undefined]);
});
