// util.MIMEType and util.MIMEParams, after lib/internal/mime.js: a part (see runtime_parts.rs).
(() => {
  const NO_TOKEN = /[^!#$%&'*+\-.^_`|~A-Za-z0-9]/;
  const NO_QUOTED = /[^\t\u0020-~\u0080-\u00FF]/;
  const SPACE = '[\\r\\n\\t ]';
  const trimStart = (text) => text.replace(new RegExp(`^${SPACE}+`), '');
  const trimEnd = (text) => text.replace(new RegExp(`${SPACE}+$`), '');
  // ASCII only: toLowerCase would turn the Kelvin sign into a k
  const lower = (text) => text.replace(/[A-Z]+/g, (part) => part.toLowerCase());

  // `at`: where the first invalid character is, -1 for none
  const syntaxError = (production, text, at) => __codecError(TypeError, 'ERR_INVALID_MIME_SYNTAX',
    `The MIME syntax for a ${production} in "${text}" is invalid` + (at === -1 ? '' : ` at ${at}`));
  const checked = (production, text, given = text) => {
    const at = text.search(NO_TOKEN);
    if (text === '' || at !== -1) throw syntaxError(production, given, at);
    return lower(text);
  };
  const cut = (text, mark) => {
    const at = text.indexOf(mark);
    return at === -1 ? [text, undefined] : [text.slice(0, at), text.slice(at + 1)];
  };

  // [type, subtype, the text of the parameters]
  function parseType(input) {
    const [type, rest] = cut(trimStart(input), '/');
    const at = type.search(NO_TOKEN);
    if (type === '' || at !== -1 || rest === undefined) throw syntaxError('type', input, at);
    const [subtype, parameters = ''] = cut(rest, ';');
    return [lower(type), checked('subtype', trimEnd(subtype), input), parameters];
  }

  // The value of `text`, which begins after the `=`, and what follows it. A quoted one ends at its
  // quote, and what stands between that and the next `;` is dropped.
  function parseValue(text) {
    if (text[0] !== '"') {
      const [value, rest = ''] = cut(text, ';');
      return [trimEnd(value) || undefined, rest];
    }
    const [inside] = /^(?:\\[^]|[^"\\])*\\?/.exec(text.slice(1));
    const after = text.slice(1 + inside.length + 1);
    return [inside.replace(/\\([^])/g, '$1'), after.slice(1)];
  }
  function parseParameters(text, add) {
    text = trimEnd(text);
    while (text !== '') {
      text = trimStart(text);
      const end = text.search(/[;=]|$/);
      const name = lower(text.slice(0, end));
      const mark = text[end];
      text = text.slice(end + 1);
      if (mark === ';') continue;
      if (text === '') return;
      const [value, rest] = parseValue(text);
      if (value !== undefined) add(name, value);
      text = rest;
    }
  }

  let paramsOf;
  class MIMEParams {
    #data = new Map();
    // the text it is made from, read when it is first needed
    #text = '';
    static {
      paramsOf = (text) => {
        const params = new MIMEParams();
        params.#text = text;
        return params;
      };
    }
    #read() {
      const text = this.#text;
      this.#text = '';
      if (text !== '') parseParameters(text, (name, value) => this.#add(name, value));
      return this.#data;
    }
    #add(name, value) {
      if (name === '' || NO_TOKEN.test(name) || NO_QUOTED.test(value) || this.#data.has(name)) return;
      this.#data.set(name, value);
    }
    delete(name) { this.#read().delete(lower(`${name}`)); }
    get(name) { return this.#read().get(lower(`${name}`)) ?? null; }
    has(name) { return this.#read().has(lower(`${name}`)); }
    set(name, value) {
      const data = this.#read();
      name = checked('parameter name', lower(`${name}`));
      value = `${value}`;
      const at = value.search(NO_QUOTED);
      if (at !== -1) throw syntaxError('parameter value', value, at);
      data.set(name, value);
    }
    *entries() { yield* this.#read().entries(); }
    *keys() { yield* this.#read().keys(); }
    *values() { yield* this.#read().values(); }
    toString() {
      const encode = (value) => (value === '' || NO_TOKEN.test(value) ? `"${value.replace(/["\\]/g, '\\$&')}"` : value);
      return Array.from(this.#read(), ([name, value]) => `${name}=${encode(value)}`).join(';');
    }
  }
  const text = MIMEParams.prototype.toString;
  const hidden = (value) => ({ value, writable: true, configurable: true });
  Object.defineProperties(MIMEParams.prototype, { [Symbol.iterator]: hidden(MIMEParams.prototype.entries), toJSON: hidden(text) });

  class MIMEType {
    #type;
    #subtype;
    #params;
    constructor(input) {
      const [type, subtype, parameters] = parseType(`${input}`);
      this.#type = type;
      this.#subtype = subtype;
      this.#params = paramsOf(parameters);
    }
    static parse(input) {
      const text = `${input}`;
      try { return new MIMEType(text); } catch { return null; }
    }
    get type() { return this.#type; }
    set type(value) { this.#type = checked('type', `${value}`); }
    get subtype() { return this.#subtype; }
    set subtype(value) { this.#subtype = checked('subtype', `${value}`); }
    get essence() { return `${this.#type}/${this.#subtype}`; }
    get params() { return this.#params; }
    toString() {
      const parameters = text.call(this.#params);
      return this.essence + (parameters && `;${parameters}`);
    }
  }
  Object.defineProperty(MIMEType.prototype, 'toJSON', hidden(MIMEType.prototype.toString));
  return { MIMEType, MIMEParams };
})()
