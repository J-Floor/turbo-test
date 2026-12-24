// readline.emitKeypressEvents and readline.promises.Readline, after lib/internal/readline/utils.js,
// emitKeypressEvents.js and promises.js: a part (see runtime_parts.rs).
(() => {
  const ESCAPE = '\x1b';
  // the names of the sequences after ESC; after `!` and `^` the ones that mean Shift or Ctrl too
  const listed = (text) => Object.fromEntries(text.split(' ').flatMap((entry) => {
    const [name, codes] = entry.split('=');
    return codes.split(',').map((code) => [code, name]);
  }));
  const NAMES = listed('f1=[P,OP,[11~,[[A f2=[Q,OQ,[12~,[[B f3=[R,OR,[13~,[[C f4=[S,OS,[14~,[[D f5=[[E,[15~ f6=[17~ f7=[18~ f8=[19~ f9=[20~ f10=[21~ f11=[23~ f12=[24~ '
    + 'paste-start=[200~ paste-end=[201~ up=[A,OA down=[B,OB right=[C,OC left=[D,OD clear=[E,OE end=[F,OF,[4~,[8~ home=[H,OH,[1~,[7~ insert=[2~ delete=[3~ '
    + 'pageup=[5~,[[5~ pagedown=[6~,[[6~');
  const SHIFTED = listed('up=[a down=[b right=[c left=[d clear=[e insert=[2$ delete=[3$ pageup=[5$ pagedown=[6$ home=[7$ end=[8$ tab=[Z');
  const CONTROLLED = listed('up=Oa down=Ob right=Oc left=Od clear=Oe insert=[2^ delete=[3^ pageup=[5^ pagedown=[6^ home=[7^ end=[8^');
  const PLAIN = { '\r': 'return', '\n': 'enter', '\t': 'tab', '\b': 'backspace', '\x7f': 'backspace', [ESCAPE]: 'escape', ' ': 'space' };
  const isDigit = (character) => character >= '0' && character <= '9';

  // Both take the characters of a sequence as they come, and give what was read with its code and
  // its modifier. ESC O letter, or ESC O modifier letter:
  function* readLetter() {
    let read = yield, modifier = 0;
    if (isDigit(read)) {
      modifier = Number(read) - 1;
      const letter = yield;
      return [read + letter, 'O' + letter, modifier];
    }
    return [read, 'O' + read, modifier];
  }
  // up to three digits, and `;` with a digit, before the character that ends the command
  function* readCommand(character) {
    let command = character;
    for (let digits = 0; digits < 3 && isDigit(character); digits++) command += (character = yield);
    if (character !== ';') return command;
    command += (character = yield);
    return isDigit(character) ? command + (yield) : command;
  }
  function* readBracket() {
    let character = yield, head = '';
    if (character === '[') { head = '['; character = yield; }
    const command = yield* readCommand(character);
    const [code, modifier] = decodeCommand(command);
    return [head + command, '[' + head + code, modifier];
  }
  function decodeCommand(command) {
    if (/^\d{3}~$/.test(command)) return [command, 0];
    const number = /^(\d\d?)(?:;(\d))?([~^$])$/.exec(command);
    if (number) return [number[1] + number[3], (number[2] || 1) - 1];
    const letter = /^(?:(?:\d;)?(\d))?([A-Za-z])$/.exec(command);
    return letter ? [letter[2], (letter[1] || 1) - 1] : [command, 0];
  }
  function sequenceKey(code, modifier) {
    const name = NAMES[code] ?? SHIFTED[code] ?? CONTROLLED[code] ?? 'undefined';
    return { name, ctrl: code in CONTROLLED || Boolean(modifier & 4), meta: Boolean(modifier & 10), shift: code in SHIFTED || Boolean(modifier & 1), code };
  }
  function characterKey(character, escaped) {
    const key = { name: undefined, ctrl: false, meta: escaped, shift: false };
    if (Object.hasOwn(PLAIN, character)) key.name = PLAIN[character];
    else if (!escaped && character <= '\x1a') Object.assign(key, { name: String.fromCharCode(character.charCodeAt() + 96), ctrl: true });
    else if (/^[0-9A-Za-z]$/.test(character)) Object.assign(key, { name: character.toLowerCase(), shift: /[A-Z]/.test(character) });
    else if (escaped && character === '') key.name = 'escape'; // no more came in time
    return key;
  }
  function* readKey() {
    let character = yield, sequence = character;
    const escaped = character === ESCAPE;
    if (escaped) sequence += (character = yield);
    if (escaped && character === ESCAPE) sequence += (character = yield);
    const reader = escaped ? { O: readLetter, '[': readBracket }[character] : undefined;
    if (reader === undefined) return { sequence, escaped, key: characterKey(character, escaped) };
    const [rest, code, modifier] = yield* reader();
    return { sequence: sequence + rest, escaped, key: sequenceKey(code, modifier) };
  }
  // a sequence without a name is told only when it is one character
  const isTold = (sequence, escaped, name) => (sequence !== '' && (name !== undefined || escaped)) || [...sequence].length === 1;
  function* emitKeys(stream) {
    for (;;) {
      const { sequence, escaped, key } = yield* readKey();
      if (isTold(sequence, escaped, key.name)) stream.emit('keypress', escaped ? undefined : sequence, { sequence, ...key });
    }
  }

  const kKeys = Symbol('keypress');
  class Keys {
    decoder = new __StringDecoder('utf8');
    timer = undefined;
    constructor(stream, wait) { this.stream = stream; this.wait = wait; this.begin(); }
    begin() { this.reader = emitKeys(this.stream); this.reader.next(); }
    take(character) {
      // a listener that throws has ended the reader
      try { this.reader.next(character); } catch (error) { this.begin(); throw error; }
    }
    read(input) {
      const text = this.decoder.write(input);
      if (!text) return;
      __globalTimers.clearTimeout(this.timer);
      for (const character of text) this.take(character);
      if (text.endsWith(ESCAPE)) this.timer = __globalTimers.setTimeout(() => this.take(''), this.wait);
    }
  }
  // It reads while someone listens for keys.
  function emitKeypressEvents(stream, { escapeCodeTimeout = 500 } = {}) {
    if (stream[kKeys]) return;
    const keys = new Keys(stream, escapeCodeTimeout);
    Object.defineProperty(stream, kKeys, { value: keys });
    const onData = (input) => {
      if (stream.listenerCount('keypress') > 0) { keys.read(input); return; }
      stream.removeListener('data', onData);
      stream.on('newListener', onNewListener);
    };
    const onNewListener = (event) => {
      if (event !== 'keypress') return;
      stream.on('data', onData);
      stream.removeListener('newListener', onNewListener);
    };
    if (stream.listenerCount('keypress') > 0) stream.on('data', onData);
    else stream.on('newListener', onNewListener);
  }

  const whole = (name, value, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER) => __integerWithin(name, value, min, max);
  class Readline {
    #stream;
    #autoCommit = false;
    #todo = [];
    constructor(stream, options = undefined) {
      if (!__isStreamWritable(stream)) throw __argTypeError('stream', 'an instance of Writable', stream);
      this.#stream = stream;
      const commit = options?.autoCommit ?? false;
      if (typeof commit !== 'boolean') throw __usageTypeError('options.autoCommit', 'property', 'boolean', commit);
      this.#autoCommit = commit;
    }
    #add(data) {
      if (this.#autoCommit) __realJobs.nextTick(() => this.#stream.write(data));
      else this.#todo.push(data);
      return this;
    }
    cursorTo(x, y = undefined) {
      whole('x', x);
      if (y == null) return this.#add(`\x1b[${x + 1}G`);
      return this.#add(`\x1b[${whole('y', y) + 1};${x + 1}H`);
    }
    moveCursor(dx, dy) {
      if (!dx && !dy) return this;
      whole('dx', dx);
      whole('dy', dy);
      return this.#add(__readlineStep(dx, 'D', 'C') + __readlineStep(dy, 'A', 'B'));
    }
    clearLine(dir) { return this.#add(__readlineClear(whole('dir', dir, -1, 1))); }
    clearScreenDown() { return this.#add('\x1b[0J'); }
    commit() {
      return new Promise((resolve) => {
        this.#stream.write(this.#todo.join(''), resolve);
        this.#todo = [];
      });
    }
    rollback() { this.#todo = []; return this; }
  }
  return { emitKeypressEvents, Readline };
})()
