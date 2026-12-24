// v8.Serializer and the classes on it, adapted from Node's lib/v8.js, over V8's own serializer
// (node_serdes.rs); and the snapshots of the heap, adapted from lib/internal/heap_utils.js.
(() => {
// the native half of an object that nobody has any more is freed
const closing = new FinalizationRegistry(([native, id]) => globalThis[native]('close', id));
const isBuffer = (value) => value instanceof ArrayBuffer || value instanceof SharedArrayBuffer;
const typeError = (message) => __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', message);
const checkView = (value, name, one) => { if (!ArrayBuffer.isView(value)) throw typeError(`${name} must be a TypedArray or ${one}DataView`); };
function checkNew(target, name) { if (!target) throw __codecError(TypeError, 'ERR_CONSTRUCT_CALL_REQUIRED', `Class constructor ${name} cannot be invoked without 'new'`); }
function opened(object, native, data) {
  const id = globalThis[native]('open', 0, data);
  closing.register(object, [native, id]);
  return id;
}
const ids = new WeakMap();
const call = (native) => (object, operation, first, second) => {
  if (!ids.has(object)) throw new TypeError('Illegal invocation');
  return globalThis[native](operation, ids.get(object), first, second, object);
};
const write = call('__ttSerializer'), read = call('__ttDeserializer');

function Serializer() {
  checkNew(new.target, 'Serializer');
  ids.set(this, opened(this, '__ttSerializer'));
}
const writers = {
  writeHeader() { write(this, 'header'); },
  writeValue(value) { return write(this, 'value', value); },
  releaseBuffer() { return Buffer.from(write(this, 'release').buffer); },
  transferArrayBuffer(id, buffer) {
    if (!(buffer instanceof ArrayBuffer)) throw typeError('arrayBuffer must be an ArrayBuffer');
    write(this, 'transfer', id, buffer);
  },
  writeUint32(value) { write(this, 'uint32', value); },
  writeUint64(high, low) { write(this, 'uint64', high, low); },
  writeDouble(value) { write(this, 'double', value); },
  writeRawBytes(source) { checkView(source, 'source', 'a '); write(this, 'raw', source); },
  _setTreatArrayBufferViewsAsHostObjects(mode) { write(this, 'views', mode); },
  _getDataCloneError: Error,
};
const failed = (name) => new Error(`${name}() failed`);
function number(object, name) {
  const value = read(object, name.slice(4).toLowerCase());
  if (value === undefined) throw failed(name);
  return value;
}
function Deserializer(buffer) {
  checkNew(new.target, 'Deserializer');
  checkView(buffer, 'buffer', 'a ');
  ids.set(this, opened(this, '__ttDeserializer', buffer));
  this.buffer = buffer;
}
const readers = {
  readHeader() { return read(this, 'header'); },
  readValue() { return read(this, 'value'); },
  getWireFormatVersion() { return read(this, 'version'); },
  transferArrayBuffer(id, buffer) {
    if (!isBuffer(buffer)) throw typeError('arrayBuffer must be an ArrayBuffer or SharedArrayBuffer');
    read(this, 'transfer', id, buffer);
  },
  readUint32() { return number(this, 'ReadUint32'); },
  readUint64() {
    const value = number(this, 'ReadUint64');
    return [Number(value >> 32n), Number(value & 0xffffffffn)];
  },
  readDouble() { return number(this, 'ReadDouble'); },
  _readRawBytes(length) {
    const offset = read(this, 'raw', length);
    if (offset === undefined) throw failed('ReadRawBytes');
    return offset;
  },
  readRawBytes(length) {
    const offset = this._readRawBytes(length);
    // `this.buffer` can be a plain view, whose slice would not be a Buffer
    return Buffer.from(this.buffer.buffer, this.buffer.byteOffset + offset, length);
  },
};
for (const [Class, methods] of [[Serializer, writers], [Deserializer, readers]]) {
  for (const [name, method] of Object.entries(methods)) Class.prototype[name] = method;
}

// the index of each class on the wire; 10 is Node's Buffer
const views = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, DataView, Buffer, BigInt64Array, BigUint64Array, globalThis.Float16Array];
const viewNames = views.map((view) => (view === Buffer ? undefined : view?.name));
function indexOf(view, refuse) {
  if (view.constructor === Buffer) return 10;
  const index = viewNames.indexOf(Object.prototype.toString.call(view).slice(8, -1));
  if (index < 0) throw new refuse(`Unserializable host object: ${__util.inspect(view)}`);
  return index;
}
const viewOf = (index, buffer, offset, length) => (index === 10 ? Buffer.from(buffer, offset, length) : new views[index](buffer, offset, length / (views[index].BYTES_PER_ELEMENT || 1)));
function viewAt(data, index, length, start) {
  const { buffer, byteOffset } = data, offset = byteOffset + start;
  if (offset % (views[index].BYTES_PER_ELEMENT || 1) === 0) return viewOf(index, buffer, offset, length);
  return viewOf(index, buffer.slice(offset, offset + length), 0, length); // aligned
}
// A view goes as its own bytes: the rest of a Buffer's pool may hold what is not to be sent.
class DefaultSerializer extends Serializer {
  constructor() {
    super();
    this._setTreatArrayBufferViewsAsHostObjects(true);
  }
  _writeHostObject(view) {
    this.writeUint32(indexOf(view, this._getDataCloneError));
    this.writeUint32(view.byteLength);
    this.writeRawBytes(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  }
}
class DefaultDeserializer extends Deserializer {
  _readHostObject() {
    const index = this.readUint32(), length = this.readUint32();
    return viewAt(this.buffer, index, length, this._readRawBytes(length));
  }
}

const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
// serialize() and deserialize() are one native call, which comes back only for views: with id 0, the
// call that is running
const put = (operation, value) => globalThis.__ttSerializer(operation, 0, value);
const viewWriter = {
  _getDataCloneError: Error,
  _writeHostObject(view) {
    put('uint32', indexOf(view, Error));
    put('uint32', view.byteLength);
    put('raw', new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  },
};
function taken(operation, name, value) {
  const result = globalThis.__ttDeserializer(operation, 0, value);
  if (result === undefined) throw failed(name);
  return result;
}
const viewReader = (data) => ({
  _readHostObject() {
    const index = taken('uint32', 'ReadUint32'), length = taken('uint32', 'ReadUint32');
    return viewAt(data, index, length, taken('raw', 'ReadRawBytes', length));
  },
});
function serialize(value) { return Buffer.from(globalThis.__ttSerializer('whole', 0, value, undefined, viewWriter).buffer); }
function deserialize(buffer) {
  checkView(buffer, 'buffer', 'a ');
  return globalThis.__ttDeserializer('whole', 0, buffer, undefined, viewReader(buffer));
}

function checkOptions(options = {}) {
  if (!isPlain(options)) throw __argTypeError('options', 'of type object', options);
  for (const name of ['exposeInternals', 'exposeNumericValues']) {
    if (typeof (options[name] ?? false) !== 'boolean') throw __usageTypeError(`options.${name}`, 'property', 'boolean', options[name]);
  }
}
const snapshotPath = (name) => __fsPathValue((__fsPathArg(name), name));
let written = 0;
// Heap.<date>.<time>.<pid>.<thread>.<number>.heapsnapshot, as Node's own reports are named
function snapshotName() {
  const now = new __loop.RealDate(), digits = (value, length = 2) => String(value).padStart(length, '0');
  const date = digits(now.getFullYear(), 4) + digits(now.getMonth() + 1) + digits(now.getDate());
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map((value) => digits(value)).join('');
  return `Heap.${date}.${time}.${process.pid}.0.${digits(++written, 3)}.heapsnapshot`;
}
function writeHeapSnapshot(filename, options) {
  const path = filename === undefined ? snapshotName() : snapshotPath(filename);
  checkOptions(options);
  __fs.closeSync(__fs.openSync(path, 'w')); // its error says what is wrong with the file
  globalThis.__ttHeapFacts('write snapshot', __path.resolve(path));
  return path;
}
function getHeapSnapshot(options) {
  checkOptions(options);
  const data = Buffer.from(globalThis.__ttHeapFacts('snapshot').buffer), size = 65536;
  let at = 0;
  return new __stream.Readable({ read() { this.push(at < data.length ? data.subarray(at, at += size) : null); } });
}
return { serialize, deserialize, Serializer, Deserializer, DefaultSerializer, DefaultDeserializer, writeHeapSnapshot, getHeapSnapshot };
})()
