// ---- a child's IPC channel: `child.channel`, and the messages of `serialization: 'advanced'` ----
// Node's index of each class of byte view in such a message.
const __ipcViews = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, DataView, Buffer, BigInt64Array, BigUint64Array];
function __ipcClassOf(view) {
  if (Buffer.isBuffer(view)) return 10;
  const index = __ipcViews.findIndex((View) => view instanceof View);
  if (index < 0) throw new Error(`Unserializable host object: ${view.constructor.name}`);
  return index;
}
function __ipcView(index, buffer) {
  if (index === 10) return Buffer.from(buffer);
  const View = __ipcViews[index];
  if (!View) throw new Error('Unable to deserialize the IPC message');
  return new View(buffer);
}
const __ipcEncode = (message) => Buffer.from(globalThis.__ttIpcSerialize(message, __ipcClassOf)).toString('base64');
const __ipcDecode = (text) => globalThis.__ttIpcDeserialize(Buffer.from(text, 'base64'), __ipcView);
const __ipcInternal = (message) => typeof message?.cmd === 'string' && message.cmd.startsWith('NODE_');
// The channel keeps the run alive on its own, also after `child.unref()`.
const __ipcHolding = new WeakSet();
const __IpcControl = class Control extends __EventEmitter {
  constructor() { super(); __ipcHolding.add(this); }
  ref() { __ipcHolding.add(this); __asyncChildEnsurePoll(); }
  unref() { __ipcHolding.delete(this); __asyncChildEnsurePoll(); }
};
