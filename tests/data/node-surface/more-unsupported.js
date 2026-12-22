import { it, expect } from 'vitest';
import { initgroups, binding } from 'node:process';
import { createHash, Hash } from 'node:crypto';
import http, { WebSocket } from 'node:http';
import { enroll } from 'node:timers';

it('throws when a name without an implementation is used', () => {
  expect(() => initgroups()).toThrow('process.initgroups is not available');
  expect(() => binding()).toThrow('process.binding is not available');
  expect([process.initgroups, process.binding]).toEqual([undefined, undefined]);
  expect(() => new Hash('sha1')).toThrow('crypto.Hash is not available');
  expect(typeof createHash).toBe('function');
  expect(() => enroll({}, 1)).toThrow('timers.enroll is not available');
  expect(typeof WebSocket).toBe('function');
  expect(http.WebSocket).toBe(globalThis.WebSocket);
});
