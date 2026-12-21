const failure = (f) => { try { f(); } catch (e) { return [e.name, e.code, e.message]; } return 'no error'; };
test('swap16 swap32 and swap64 reverse every group in place and return the buffer', () => {
 const b = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
 expect(b.swap16()).toBe(b);
 expect(Array.from(b)).toEqual([2, 1, 4, 3, 6, 5, 8, 7]);
 expect(b.swap32()).toBe(b);
 expect(Array.from(b)).toEqual([3, 4, 1, 2, 7, 8, 5, 6]);
 expect(b.swap64()).toBe(b);
 expect(Array.from(b)).toEqual([6, 5, 8, 7, 2, 1, 4, 3]);
 expect(Buffer.alloc(0).swap64().length).toBe(0);
});
test('the swaps cover long buffers and views onto a larger one', () => {
 const long = Buffer.from(Array.from({ length: 300 }, (_, i) => i % 256));
 const expected = Array.from(long);
 for (let i = 0; i < 300; i += 4) expected.splice(i, 4, ...expected.slice(i, i + 4).reverse());
 expect(Array.from(long.swap32())).toEqual(expected);
 const parent = Buffer.from([9, 1, 2, 3, 4, 9]);
 parent.subarray(1, 5).swap16();
 expect(Array.from(parent)).toEqual([9, 2, 1, 4, 3, 9]);
});
test('a length that is not a whole number of groups is a RangeError', () => {
 expect(failure(() => Buffer.alloc(3).swap16())).toEqual(['RangeError', 'ERR_INVALID_BUFFER_SIZE', 'Buffer size must be a multiple of 16-bits']);
 expect(failure(() => Buffer.alloc(6).swap32())).toEqual(['RangeError', 'ERR_INVALID_BUFFER_SIZE', 'Buffer size must be a multiple of 32-bits']);
 expect(failure(() => Buffer.alloc(12).swap64())).toEqual(['RangeError', 'ERR_INVALID_BUFFER_SIZE', 'Buffer size must be a multiple of 64-bits']);
 expect([Buffer.prototype.swap16.name, Buffer.prototype.swap32.name, Buffer.prototype.swap64.name]).toEqual(['swap16', 'swap32', 'swap64']);
});
