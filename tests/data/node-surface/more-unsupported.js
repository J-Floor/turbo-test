import { it, expect } from 'vitest';
import { binding } from 'node:process';
import { createHash, argon2Sync } from 'node:crypto';
import http, { WebSocket } from 'node:http';
import { enroll } from 'node:timers';

it('throws when a name without an implementation is used', () => {
  expect(() => binding()).toThrow('process.binding is not available');
  expect([process.moduleLoadList, process.binding]).toEqual([undefined, undefined]);
  expect(() => argon2Sync('argon2id', {})).toThrow('crypto.argon2Sync is not available');
  expect(typeof createHash).toBe('function');
  expect(() => enroll({}, 1)).toThrow('timers.enroll is not available');
  expect(typeof WebSocket).toBe('function');
  expect(http.WebSocket).toBe(globalThis.WebSocket);
});
