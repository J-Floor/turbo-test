// util.styleText, ported from Node v24.22.0 lib/util.js (MIT, Node.js contributors): the same
// colour table, hex colours, nested close-code replacement and stream-based colour decision.
const __styleTextColors = {"reset":[0,0],"bold":[1,22],"dim":[2,22],"italic":[3,23],"underline":[4,24],"blink":[5,25],"inverse":[7,27],"hidden":[8,28],"strikethrough":[9,29],"doubleunderline":[21,24],"black":[30,39],"red":[31,39],"green":[32,39],"yellow":[33,39],"blue":[34,39],"magenta":[35,39],"cyan":[36,39],"white":[37,39],"bgBlack":[40,49],"bgRed":[41,49],"bgGreen":[42,49],"bgYellow":[43,49],"bgBlue":[44,49],"bgMagenta":[45,49],"bgCyan":[46,49],"bgWhite":[47,49],"framed":[51,54],"overlined":[53,55],"gray":[90,39],"redBright":[91,39],"greenBright":[92,39],"yellowBright":[93,39],"blueBright":[94,39],"magentaBright":[95,39],"cyanBright":[96,39],"whiteBright":[97,39],"bgGray":[100,49],"bgRedBright":[101,49],"bgGreenBright":[102,49],"bgYellowBright":[103,49],"bgBlueBright":[104,49],"bgMagentaBright":[105,49],"bgCyanBright":[106,49],"bgWhiteBright":[107,49]};
function __styleTextError(Base, code, message) {
  const error = new Base(message);
  Object.defineProperty(error, 'code', { value: code, enumerable: true, configurable: true, writable: true });
  return error;
}
function __styleTextInvalidType(name, expected, value) {
  const kind = name.includes('.') ? 'property' : 'argument';
  const shown = value == null ? String(value) : typeof value === 'object' ? 'an instance of ' + (value.constructor?.name ?? 'Object') : 'type ' + typeof value + ' (' + __nodeInspect(value) + ')';
  return __styleTextError(TypeError, 'ERR_INVALID_ARG_TYPE', 'The "' + name + '" ' + kind + ' must be ' + expected + '. Received ' + shown);
}
function __styleTextInvalidValue(name, value, reason) {
  let inspected = __nodeInspect(value);
  if (inspected.length > 128) inspected = inspected.slice(0, 128) + '...';
  const kind = name.includes('.') ? 'property' : 'argument';
  return __styleTextError(TypeError, 'ERR_INVALID_ARG_VALUE', "The " + kind + " '" + name + "' " + reason + '. Received ' + inspected);
}
function __styleTextReplaceClose(str, closeSeq, openSeq, keepClose) {
  let index = str.indexOf(closeSeq);
  if (index === -1) return str;
  let result = '', lastIndex = 0;
  const replacement = keepClose ? closeSeq + openSeq : openSeq;
  do {
    const afterClose = index + closeSeq.length;
    if (afterClose >= str.length) break;
    result += str.slice(lastIndex, index) + replacement;
    lastIndex = afterClose;
    index = str.indexOf(closeSeq, lastIndex);
  } while (index !== -1);
  return result + str.slice(lastIndex);
}
function __styleTextColorDepth() {
  const force = globalThis.process.env.FORCE_COLOR;
  if (force === '' || force === '1' || force === 'true') return 4;
  if (force === '2') return 8;
  if (force === '3') return 24;
  return 1;
}
function __styleTextShouldColorize(stream) {
  if (globalThis.process.env.FORCE_COLOR !== undefined) return __styleTextColorDepth() > 2;
  return Boolean(stream?.isTTY && (typeof stream.getColorDepth === 'function' ? stream.getColorDepth() > 2 : true));
}
function __styleText(format, text, options) {
  const validateStream = options?.validateStream ?? true;
  if (typeof text !== 'string') throw __styleTextInvalidType('text', 'of type string', text);
  if (options !== undefined && (options === null || typeof options !== 'object' || Array.isArray(options))) throw __styleTextInvalidType('options', 'of type object', options);
  if (typeof validateStream !== 'boolean') throw __styleTextInvalidType('options.validateStream', 'of type boolean', validateStream);
  let skipColorize = false;
  if (validateStream) {
    const stream = options?.stream ?? globalThis.process.stdout;
    if (stream === null || typeof stream !== 'object') throw __styleTextInvalidType('stream', 'an instance of ReadableStream, WritableStream, or Stream', stream);
    skipColorize = !__styleTextShouldColorize(stream);
  }
  let openCodes = '', closeCodes = '', processed = text;
  for (const key of Array.isArray(format) ? format : [format]) {
    if (key === 'none') continue;
    if (typeof key === 'string' && key[0] === '#') {
      if (!/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(key)) throw __styleTextInvalidValue('format', key, 'must be a valid hex color (#RGB or #RRGGBB)');
      if (skipColorize) continue;
      const hex = key.length === 4 ? key[1] + key[1] + key[2] + key[2] + key[3] + key[3] : key.slice(1);
      const open = '\u001b[38;2;' + parseInt(hex.slice(0, 2), 16) + ';' + parseInt(hex.slice(2, 4), 16) + ';' + parseInt(hex.slice(4, 6), 16) + 'm';
      openCodes += open;
      closeCodes = '\u001b[39m' + closeCodes;
      processed = __styleTextReplaceClose(processed, '\u001b[39m', open, false);
      continue;
    }
    const codes = Object.prototype.hasOwnProperty.call(__styleTextColors, key) ? __styleTextColors[key] : undefined;
    if (!codes) throw __styleTextInvalidValue('format', key, 'must be one of: ' + Object.keys(__styleTextColors).map((v) => "'" + v + "'").join(', '));
    const open = '\u001b[' + codes[0] + 'm', close = '\u001b[' + codes[1] + 'm';
    openCodes += open;
    closeCodes = close + closeCodes;
    processed = __styleTextReplaceClose(processed, close, open, codes[0] === 1 || codes[0] === 2);
  }
  if (skipColorize) return text;
  return openCodes + processed + closeCodes;
}
