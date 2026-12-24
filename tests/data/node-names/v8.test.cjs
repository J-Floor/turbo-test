const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const v8 = require('node:v8');
const code = (run) => { try { run(); } catch (error) { return error.code ?? error.message; } return 'nothing thrown'; };
const write = (Class, ...values) => { const writer = new Class(); writer.writeHeader(); for (const value of values) writer.writeValue(value); return writer.releaseBuffer(); };

test('a Serializer writes the bytes of V8', () => {
  const vectors = [
    [{ a: 1 }, 'ff0f6f22016149027b01'], [[1, 'a'], 'ff0f4102490222016124 0002'], [1.5, 'ff0f4e000000000000f83f'], [-0, 'ff0f4e0000000000000080'], ['\u65e5', 'ff0f6302e565'],
    [12345678901234567890n, 'ff0f5a10d20a1feb8ca954ab'], [new Map([[1, true]]), 'ff0f3b4902543a02'], [new Set([null]), 'ff0f27302c01'], [new Date(5), 'ff0f440000000000001440'], [/a/g, 'ff0f5222016101'],
  ];
  for (const [value, bytes] of vectors) {
    const hex = bytes.replaceAll(' ', '');
    assert.strictEqual(write(v8.Serializer, value).toString('hex'), hex);
    assert.deepStrictEqual(v8.deserialize(Buffer.from(hex, 'hex')), value);
  }
});

test('views go as Node writes them', () => {
  assert.strictEqual(write(v8.DefaultSerializer, Buffer.from('hey')).toString('hex'), 'ff0f5c0a03686579');
  assert.strictEqual(write(v8.DefaultSerializer, new Uint16Array([1])).toString('hex'), 'ff0f5c04020100');
  const value = { a: Buffer.from('hey'), b: new Float64Array([1.5]), c: new DataView(new ArrayBuffer(4), 1, 2) };
  assert.deepStrictEqual(v8.deserialize(write(v8.DefaultSerializer, value)), value);
  const loop = {};
  loop.self = loop;
  const copy = v8.deserialize(write(v8.DefaultSerializer, loop));
  assert.strictEqual(copy.self, copy);
});

test('single numbers and bytes', () => {
  const writer = new v8.Serializer();
  writer.writeUint32(300);
  writer.writeUint64(1, 2);
  writer.writeDouble(1.5);
  writer.writeRawBytes(Buffer.from('zz'));
  const reader = new v8.Deserializer(writer.releaseBuffer());
  assert.deepStrictEqual([reader.readUint32(), reader.readUint64(), reader.readDouble(), reader.readRawBytes(2).toString()], [300, [1, 2], 1.5, 'zz']);
  const empty = () => new v8.Deserializer(Buffer.alloc(0));
  assert.deepStrictEqual([code(() => empty().readUint32()), code(() => empty().readDouble()), code(() => empty().readRawBytes(1))], ['ReadUint32() failed', 'ReadDouble() failed', 'ReadRawBytes() failed']);
  assert.deepStrictEqual([code(() => v8.Serializer()), code(() => new v8.Deserializer({})), code(() => new v8.Serializer().writeRawBytes('a'))], ['ERR_CONSTRUCT_CALL_REQUIRED', 'ERR_INVALID_ARG_TYPE', 'ERR_INVALID_ARG_TYPE']);
});

test('a class of the test takes part', () => {
  class Writer extends v8.Serializer {
    _writeHostObject(view) { this.writeUint32(view.length + 40); return true; }
    _getSharedArrayBufferId() { return 4; }
  }
  class Reader extends v8.Deserializer { _readHostObject() { return { read: this.readUint32() }; } }
  const writer = new Writer();
  writer._setTreatArrayBufferViewsAsHostObjects(true);
  writer.writeHeader();
  writer.writeValue([new Uint8Array(2)]);
  const reader = new Reader(writer.releaseBuffer());
  assert.deepStrictEqual([reader.readHeader(), reader.getWireFormatVersion(), reader.readValue()], [true, 15, [{ read: 42 }]]);
  assert.strictEqual(write(Writer, new SharedArrayBuffer(1)).toString('hex'), 'ff0f7504');
  class Refusal extends Error {}
  class Strict extends v8.Serializer { get _getDataCloneError() { return Object.assign((message) => new Refusal(message), {}); } }
  assert.throws(() => write(Strict, () => 1), (error) => error instanceof Refusal && /could not be cloned/.test(error.message));
  const { buffer } = new Uint8Array([1, 2, 3]);
  const sender = new v8.Serializer();
  sender.transferArrayBuffer(7, buffer);
  sender.writeValue({ buffer });
  const receiver = new v8.Deserializer(sender.releaseBuffer());
  receiver.transferArrayBuffer(7, buffer);
  assert.strictEqual(receiver.readValue().buffer, buffer);
});

test('facts and snapshots of the heap', async () => {
  assert.deepStrictEqual(['abc', '\u65e5'].map(v8.isStringOneByteRepresentation), [true, false]);
  assert.deepStrictEqual([typeof v8.cachedDataVersionTag(), Object.keys(v8.getHeapCodeStatistics())], ['number', ['code_and_metadata_size', 'bytecode_and_metadata_size', 'external_script_source_size', 'cpu_profiler_metadata_size']]);
  assert.ok(v8.getHeapCodeStatistics().bytecode_and_metadata_size > 0);
  const space = v8.getHeapSpaceStatistics().find((one) => one.space_name === 'old_space');
  assert.deepStrictEqual(Object.keys(space).sort(), ['physical_space_size', 'space_available_size', 'space_name', 'space_size', 'space_used_size']);
  assert.ok(space.space_used_size > 0);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'made-up-'));
  const file = path.join(folder, 'a.heapsnapshot');
  assert.strictEqual(v8.writeHeapSnapshot(file), file);
  assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).slice(0, 3), ['snapshot', 'nodes', 'edges']);
  fs.rmSync(folder, { recursive: true });
  assert.strictEqual(code(() => v8.writeHeapSnapshot(file)), 'ENOENT');
  let text = '';
  for await (const chunk of v8.getHeapSnapshot()) text += chunk.toString('latin1');
  assert.ok(text.startsWith('{"snapshot":') && text.trimEnd().endsWith('}'));
}, 30000);
