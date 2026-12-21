const { markAsUncloneable, markAsUntransferable, isMarkedAsUntransferable, MessageChannel } = require('node:worker_threads');
const thrown = (f) => { try { f(); } catch (e) { return [e.name, e.message]; } return 'no error'; };
const CLONE = ['DataCloneError', 'Cannot clone object of unsupported type.'];
test('a marked object cannot be cloned, alone or inside another value', () => {
 const marked = { a: 1 };
 expect(markAsUncloneable(marked)).toBe(undefined);
 for (const value of [marked, { inner: marked }, [marked], new Map([['k', marked]])]) {
  expect(thrown(() => structuredClone(value))).toEqual(CLONE);
 }
});
test('objects that were not marked still clone, before and after a mark exists', () => {
 const plain = { a: [1, 2, { b: 3 }], m: new Map([[1, { c: 4 }]]) };
 markAsUncloneable({});
 expect(structuredClone(plain)).toEqual(plain);
 expect(structuredClone(plain)).not.toBe(plain);
});
test('postMessage throws for a marked object and delivers a plain one', async () => {
 const { port1, port2 } = new MessageChannel();
 const marked = { a: 1 };
 markAsUncloneable(marked);
 expect(thrown(() => port1.postMessage(marked))).toEqual(CLONE);
 const received = new Promise((resolve) => { port2.onmessage = (event) => resolve(event.data); });
 port1.postMessage({ ok: true });
 expect(await received).toEqual({ ok: true });
 port1.close();
 port2.close();
});
test('markAsUncloneable ignores primitives and leaves isMarkedAsUntransferable alone', () => {
 for (const value of [1, 'x', null, undefined, true]) expect(markAsUncloneable(value)).toBe(undefined);
 const buffer = new ArrayBuffer(8);
 markAsUncloneable(buffer);
 expect(isMarkedAsUntransferable(buffer)).toBe(false);
 markAsUntransferable(buffer);
 expect(isMarkedAsUntransferable(buffer)).toBe(true);
});
test('after a mark exists, a MessagePort still transfers and clones are unchanged', async () => {
 markAsUncloneable({});
 const { port1, port2 } = new MessageChannel();
 const inner = new MessageChannel();
 const received = new Promise((resolve) => { port2.onmessage = (event) => resolve(event.ports.length); });
 port1.postMessage({ hello: 1 }, [inner.port1]);
 expect(await received).toBe(1);
 const buffer = new ArrayBuffer(4);
 expect(structuredClone(buffer, { transfer: [buffer] }).byteLength).toBe(4);
 expect(buffer.byteLength).toBe(0);
 inner.port2.close();
 port1.close();
 port2.close();
});
