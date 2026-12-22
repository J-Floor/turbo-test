// ---- node:punycode: RFC 3492, with the names, the errors and the version Node's module has ----
const __punyMax = 0x7fffffff;
const __punyErrors = { overflow: 'Overflow: input needs wider integers to process', basic: 'Illegal input >= 0x80 (not a basic code point)', input: 'Invalid input' };
function __punyCheck(good, failure) { if (!good) throw new RangeError(__punyErrors[failure]); }
function __punyAdapt(delta, count, first) {
  delta = first ? Math.floor(delta / 700) : delta >> 1;
  delta += Math.floor(delta / count);
  let k = 0;
  for (; delta > 455; k += 36) delta = Math.floor(delta / 35);
  return k + Math.floor((36 * delta) / (delta + 38));
}
const __punyThreshold = (k, bias) => Math.min(Math.max(k - bias, 1), 26);
const __punyLetter = (digit) => String.fromCharCode(digit + (digit < 26 ? 97 : 22));
function __punyDigit(letter) {
  const digit = /^[0-9]$/.test(letter) ? Number(letter) + 26 : /^[a-z]$/i.test(letter) ? letter.toLowerCase().charCodeAt(0) - 97 : -1;
  __punyCheck(digit >= 0, 'input');
  return digit;
}
// one variable-length integer from `at`: its value added to `start`, and where the next begins
function __punyRead(input, at, start, bias) {
  let value = start;
  for (let weight = 1, k = 36; ; k += 36) {
    const digit = __punyDigit(input.charAt(at++)), threshold = __punyThreshold(k, bias);
    __punyCheck(digit <= Math.floor((__punyMax - value) / weight), 'overflow');
    value += digit * weight;
    if (digit < threshold) return { value, at };
    __punyCheck(weight <= Math.floor(__punyMax / (36 - threshold)), 'overflow');
    weight *= 36 - threshold;
  }
}
function __punyDecode(input) {
  const basic = Math.max(input.lastIndexOf('-'), 0);
  const output = Array.from(input.slice(0, basic).split(''), (letter) => letter.charCodeAt(0));
  __punyCheck(output.every((code) => code < 128), 'basic');
  let point = 128, bias = 72, place = 0;
  for (let at = basic > 0 ? basic + 1 : 0; at < input.length;) {
    const read = __punyRead(input, at, place, bias), count = output.length + 1;
    bias = __punyAdapt(read.value - place, count, place === 0);
    __punyCheck(Math.floor(read.value / count) <= __punyMax - point, 'overflow');
    point += Math.floor(read.value / count);
    place = read.value % count;
    output.splice(place++, 0, point);
    at = read.at;
  }
  return String.fromCodePoint(...output);
}
function __punyWrite(delta, bias) {
  let text = '';
  for (let k = 36; ; k += 36) {
    const threshold = __punyThreshold(k, bias);
    if (delta < threshold) return text + __punyLetter(delta);
    text += __punyLetter(threshold + ((delta - threshold) % (36 - threshold)));
    delta = Math.floor((delta - threshold) / (36 - threshold));
  }
}
// the smallest code point not written yet, at each place it has in the input
function __punyEncodePoint(points, state) {
  const next = points.reduce((least, point) => (point >= state.point && point < least ? point : least), __punyMax);
  __punyCheck(next - state.point <= Math.floor((__punyMax - state.delta) / (state.done + 1)), 'overflow');
  state.delta += (next - state.point) * (state.done + 1);
  for (const point of points) {
    if (point < next) state.delta++;
    if (point !== next) continue;
    state.text += __punyWrite(state.delta, state.bias);
    state.bias = __punyAdapt(state.delta, state.done + 1, state.done === state.basic);
    state.delta = 0; state.done++;
  }
  state.delta++; state.point = next + 1;
}
const __punyPoints = (text) => Array.from(text, (letter) => letter.codePointAt(0));
function __punyEncode(input) {
  const points = __punyPoints(input), basic = points.filter((point) => point < 128);
  const state = { text: String.fromCodePoint(...basic) + (basic.length ? '-' : ''), basic: basic.length, done: basic.length, point: 128, delta: 0, bias: 72 };
  while (state.done < points.length) __punyEncodePoint(points, state);
  return state.text;
}
// each label of a domain, or of the domain of an address
function __punyLabels(text, change) {
  const [first, domain] = text.split('@');
  const labels = (domain ?? first).replace(/[\u3002\uff0e\uff61]/g, '.').split('.').map(change).join('.');
  return domain === undefined ? labels : first + '@' + labels;
}
const __punycode = {
  version: '2.1.0',
  ucs2: { decode: __punyPoints, encode: (points) => String.fromCodePoint(...points) },
  decode: __punyDecode,
  encode: __punyEncode,
  toASCII: (text) => __punyLabels(text, (label) => (/[^\0-\x7f]/.test(label) ? 'xn--' + __punyEncode(label) : label)),
  toUnicode: (text) => __punyLabels(text, (label) => (label.startsWith('xn--') ? __punyDecode(label.slice(4).toLowerCase()) : label)),
};
globalThis.__nodeBuiltins.punycode = __punycode;
__module.builtinModules.push('punycode');
__module.builtinModules.sort();
