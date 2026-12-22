// ---- node:readline over a stream ----
// Lines, questions and the async iterator, as Node's Interface without a terminal. No key is
// decoded: with `terminal: true` the input is still read line by line.
const __readlineEnding = /\r?\n|\r(?!\n)|\u2028|\u2029/g;
const __readlineClosed = () => __streamError('ERR_USE_AFTER_CLOSE', 'readline was closed');
function __readlineOptions(input, output, completer, terminal) {
  return input?.input ? input : { input, output, completer, terminal };
}
function __readlineCompleter(completer) {
  if (completer != null && typeof completer !== 'function') throw __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'completer' is invalid. Received ${__util.inspect(completer)}`);
}
// Node waits this long for the \n of a \r\n that arrived in two chunks
function __readlineDelay(value) { return value ? Math.max(100, value) : 100; }
function __readlineListen(rl, target, handlers) {
  const entries = Object.entries(handlers);
  for (const [name, handler] of entries) target.on(name, handler);
  rl.once('close', () => { for (const [name, handler] of entries) target.removeListener(name, handler); });
}
function __readlineFollow(rl, signal) {
  if (!signal) return;
  const stop = __addAbortListener(signal, () => rl.close());
  rl.once('close', () => stop[Symbol.dispose]());
}
class __ReadlineInterface extends __EventEmitter {
  constructor(input, output, completer, terminal) {
    super();
    const options = __readlineOptions(input, output, completer, terminal);
    __readlineCompleter(options.completer);
    this.input = options.input; this.output = options.output; this.completer = options.completer;
    this.terminal = Boolean(options.terminal ?? this.output?.isTTY);
    this.crlfDelay = __readlineDelay(options.crlfDelay);
    this.line = ''; this.cursor = 0; this.history = []; this.historySize = options.historySize ?? 30;
    this._prompt = options.prompt === undefined ? '> ' : String(options.prompt);
    this._decoder = new __StringDecoder('utf8'); this._partial = ''; this._returnAt = 0; this._answer = null;
    __readlineListen(this, this.input, {
      data: (chunk) => this._read(chunk), end: () => this._end(), error: (error) => this.emit('error', error),
    });
    __readlineFollow(this, options.signal);
    this.input.resume();
  }
  _open() { if (this.closed) throw __readlineClosed(); }
  // the \n at the head of a chunk belongs to the \r at the end of the one before
  _halfEnding() { return this._returnAt && Date.now() - this._returnAt <= this.crlfDelay; }
  _read(chunk) {
    let text = typeof chunk === 'string' ? chunk : this._decoder.write(chunk);
    if (!text) return;
    if (text[0] === '\n' && this._halfEnding()) text = text.slice(1);
    this._returnAt = text.endsWith('\r') ? Date.now() : 0;
    // only the new text can hold an ending: a long line in many chunks is searched once
    const lines = text.split(__readlineEnding);
    lines[0] = this._partial + lines[0];
    this._partial = lines.pop();
    for (const line of lines) this._line(line);
  }
  // an answer takes the line of its question; the rest go to the listeners
  _line(line) {
    const answer = this._answer;
    if (!answer) { this.emit('line', line); return; }
    this._answer = null; this.setPrompt(answer.prompt);
    answer.callback(line);
  }
  _end() {
    const rest = this._partial + this._decoder.end();
    this._partial = '';
    if (rest) this._line(rest);
    this.close();
  }
  getPrompt() { return this._prompt; }
  setPrompt(prompt) { this._prompt = String(prompt); }
  prompt() {
    this._open();
    if (this.paused) this.resume();
    this.output?.write(this._prompt);
  }
  question(query, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    this._open();
    if (typeof callback === 'function') this._ask(query, options?.signal, callback);
  }
  _ask(query, signal, callback) {
    if (signal?.aborted) return;
    if (this._answer) { this.prompt(); return; }
    const answer = { prompt: this._prompt, callback };
    if (signal) {
      const stop = __addAbortListener(signal, () => this._forget(answer));
      answer.callback = (line) => { stop[Symbol.dispose](); callback(line); };
    }
    this.setPrompt(query); this._answer = answer;
    this.prompt();
  }
  _forget(answer) { if (this._answer === answer) { this._answer = null; this.setPrompt(answer.prompt); } }
  write(data) {
    this._open();
    if (this.paused) this.resume();
    if (data != null) this._read(data);
  }
  pause() {
    this._open();
    if (this.paused) return this;
    this.input.pause(); this.paused = true;
    this.emit('pause');
    return this;
  }
  resume() {
    this._open();
    if (!this.paused) return this;
    this.input.resume(); this.paused = false;
    this.emit('resume');
    return this;
  }
  close() {
    if (this.closed) return;
    this.pause(); this.closed = true;
    this.emit('close');
  }
  getCursorPos() { return { rows: 0, cols: this._prompt.length + this.cursor }; }
  [Symbol.dispose]() { this.close(); }
  [Symbol.asyncIterator]() { return __readlineIterate(this); }
}
// Node reads the lines through events.on, which ends with the interface. 1024 lines nobody has
// taken pause the input until they are.
class __ReadlineBacklog {
  constructor(rl) {
    this.rl = rl; this.waiting = 0; this.held = false;
    this.add = () => { if (++this.waiting >= 1024) this.hold(); };
    rl.on('line', this.add);
  }
  hold() {
    if (this.held || this.rl.closed) return;
    this.held = true; this.rl.pause();
  }
  take() {
    if (--this.waiting || !this.held) return;
    this.held = false;
    if (!this.rl.closed) this.rl.resume();
  }
}
function __readlineIterate(rl) {
  const lines = __eventsOn(rl, 'line'), backlog = new __ReadlineBacklog(rl);
  const finish = () => lines.return();
  if (rl.closed) finish(); else rl.once('close', finish);
  return __readlineLines(rl, lines, finish, backlog);
}
async function* __readlineLines(rl, lines, finish, backlog) {
  try {
    for await (const [line] of lines) { backlog.take(); yield line; }
  } finally { rl.removeListener('close', finish); rl.removeListener('line', backlog.add); }
}
__ReadlineInterface.prototype.question[Symbol.for('nodejs.util.promisify.custom')] = function (query, options) {
  return __readlineQuestion(this, query, options);
};
function __readlineQuestion(rl, query, options) {
  return new Promise((resolve, reject) => {
    const signal = options?.signal;
    if (signal?.aborted) { reject(__eventsAbortError(signal)); return; }
    rl._open();
    if (!signal) { rl._ask(query, undefined, resolve); return; }
    const stop = __addAbortListener(signal, () => reject(__eventsAbortError(signal)));
    rl._ask(query, signal, (line) => { stop[Symbol.dispose](); resolve(line); });
  });
}
class __ReadlinePromisesInterface extends __ReadlineInterface {
  question(query, options) { return __readlineQuestion(this, query, options); }
}
// Node's Interface is a function: code calls it without `new` too
function __readlineCallable(Class) {
  return new Proxy(Class, { apply: (target, self, args) => new target(...args) });
}
function __readlineEscape(stream, sequence, callback) {
  if (callback !== undefined && typeof callback !== 'function') throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "callback" argument must be of type function. Received ${__bufferReceived(callback)}`);
  if (stream != null && sequence) return stream.write(sequence, callback);
  if (callback) __realJobs.queueMicrotask(() => callback(null));
  return true;
}
function __readlineColumn(name, value) {
  if (Number.isNaN(value)) throw __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument '${name}' is invalid. Received NaN`);
  return value;
}
function __readlineCursorTo(stream, x, y, callback) {
  if (typeof y === 'function') { callback = y; y = undefined; }
  __readlineColumn('x', x); __readlineColumn('y', y);
  if (typeof x !== 'number' && typeof y === 'number') throw __codecError(TypeError, 'ERR_INVALID_CURSOR_POS', 'Cannot set cursor row without setting its column');
  if (typeof x !== 'number') return __readlineEscape(stream, '', callback);
  return __readlineEscape(stream, typeof y === 'number' ? `\x1b[${y + 1};${x + 1}H` : `\x1b[${x + 1}G`, callback);
}
const __readlineStep = (count, back, ahead) => (count ? `\x1b[${Math.abs(count)}${count < 0 ? back : ahead}` : '');
const __readlineClear = (direction) => (direction < 0 ? '\x1b[1K' : direction > 0 ? '\x1b[0K' : '\x1b[2K');
Object.assign(__readline, {
  Interface: __readlineCallable(__ReadlineInterface),
  createInterface: (...args) => new __ReadlineInterface(...args),
  clearLine: (stream, direction, callback) => __readlineEscape(stream, __readlineClear(direction), callback),
  clearScreenDown: (stream, callback) => __readlineEscape(stream, '\x1b[0J', callback),
  cursorTo: __readlineCursorTo,
  moveCursor: (stream, x, y, callback) => __readlineEscape(stream, __readlineStep(x, 'D', 'C') + __readlineStep(y, 'A', 'B'), callback),
});
const __readlinePromises = {
  Interface: __ReadlinePromisesInterface,
  createInterface: (...args) => new __ReadlinePromisesInterface(...args),
};
__readline.promises = __readlinePromises;
