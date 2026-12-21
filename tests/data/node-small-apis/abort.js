const events = require('node:events');
const { addAbortListener } = events;
const failure = (f) => { try { f(); } catch (e) { return [e.name, e.code, e.message]; } return 'no error'; };
test('addAbortListener runs the listener once on abort and returns a Disposable', () => {
 const ac = new AbortController();
 const seen = [];
 const disposable = addAbortListener(ac.signal, (event) => seen.push(event.type));
 expect(typeof disposable[Symbol.dispose]).toBe('function');
 expect(addAbortListener.name).toBe('addAbortListener');
 ac.abort();
 ac.abort();
 expect(seen).toEqual(['abort']);
});
test('disposing the listener removes it', () => {
 const ac = new AbortController();
 let calls = 0;
 const disposable = addAbortListener(ac.signal, () => { calls++; });
 disposable[Symbol.dispose]();
 ac.abort();
 expect(calls).toBe(0);
});
test('an aborted signal runs the listener in a microtask, not at once', async () => {
 const ac = new AbortController();
 ac.abort();
 let ran = 0;
 const disposable = addAbortListener(ac.signal, () => { ran++; });
 expect(ran).toBe(0);
 await null;
 await null;
 expect(ran).toBe(1);
 disposable[Symbol.dispose]();
});
test('addAbortListener rejects what is not a signal or a function', () => {
 const ac = new AbortController();
 expect(failure(() => addAbortListener(undefined, () => {}))).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "signal" argument must be an instance of AbortSignal. Received undefined']);
 expect(failure(() => addAbortListener({}, () => {}))).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "signal" argument must be an instance of AbortSignal. Received an instance of Object']);
 expect(failure(() => addAbortListener(ac.signal, 1))).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "listener" argument must be of type function. Received type number (1)']);
});
test('AbortSignal.any follows the first source to abort, with its reason', () => {
 const a = new AbortController();
 const b = new AbortController();
 const any = AbortSignal.any([a.signal, b.signal]);
 expect(any.aborted).toBe(false);
 const reason = new Error('first');
 b.abort(reason);
 expect(any.aborted).toBe(true);
 expect(any.reason).toBe(reason);
 a.abort('late');
 expect(any.reason).toBe(reason);
 expect(AbortSignal.any.name).toBe('any');
});
test('AbortSignal.any of an aborted signal is aborted at once; of none it never is', () => {
 const done = new AbortController();
 done.abort('done');
 const pending = new AbortController();
 const any = AbortSignal.any([pending.signal, done.signal]);
 expect([any.aborted, any.reason]).toEqual([true, 'done']);
 expect(AbortSignal.any([]).aborted).toBe(false);
 expect(AbortSignal.any(new Set([pending.signal])).aborted).toBe(false);
});
test('AbortSignal.any tells its listeners when the result aborts', () => {
 const a = new AbortController();
 const any = AbortSignal.any([a.signal]);
 const seen = [];
 any.addEventListener('abort', () => seen.push('abort'));
 a.abort();
 expect(seen).toEqual(['abort']);
});
test('AbortSignal.any rejects a bad argument', () => {
 expect(failure(() => AbortSignal.any(1))[1]).toBe('ERR_INVALID_ARG_TYPE');
 expect(failure(() => AbortSignal.any([1]))).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "signals[0]" argument must be an instance of AbortSignal. Received type number (1)']);
 expect(failure(() => AbortSignal.any([null]))[2]).toBe('The "signals[0]" argument must be an instance of AbortSignal. Received null');
});
