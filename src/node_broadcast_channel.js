// BroadcastChannel, adapted from Node's lib/internal/worker/io.js: each channel has a pair of
// message ports, and a message goes to the ports of the others of its name. The channels are those
// of the test file: a worker, which is a Node process of its own here, is not reached.
(() => {
const open = new Set();
const invalidThis = () => __codecError(TypeError, 'ERR_INVALID_THIS', 'Value of "this" must be of type BroadcastChannel');
const missing = (name) => __codecError(TypeError, 'ERR_MISSING_ARGS', `The "${name}" argument must be specified`);
class BroadcastChannel extends __NodeEventTarget {
  #name;
  #ports;
  constructor(name) {
    if (arguments.length === 0) throw missing('name');
    super();
    this.#name = `${name}`;
    this.#ports = new __NodeMessageChannel();
    for (const type of ['message', 'messageerror']) this.#ports.port2.on(type, (data) => { if (this.#ports) this.dispatchEvent(new __NodeMessageEvent(type, { data })); });
    open.add(this);
  }
  static #of(channel) {
    if (channel === null || typeof channel !== 'object' || !(#name in channel)) throw invalidThis();
    return channel;
  }
  static receiver(value) { return value !== null && typeof value === 'object' && #name in value ? value.#ports?.port2 : value; }
  [__kInspect](depth, options) {
    const channel = BroadcastChannel.#of(this);
    if (depth < 0) return 'BroadcastChannel';
    return `BroadcastChannel ${__util.inspect({ name: channel.#name, active: channel.#ports !== undefined }, { ...options, depth: options.depth == null ? null : options.depth - 1 })}`;
  }
  get name() { return BroadcastChannel.#of(this).#name; }
  close() {
    const channel = BroadcastChannel.#of(this), ports = channel.#ports;
    channel.#ports = undefined;
    open.delete(channel);
    ports?.port1.close();
  }
  postMessage(message) {
    const channel = BroadcastChannel.#of(this);
    if (arguments.length === 0) throw missing('message');
    if (!channel.#ports) throw new DOMException('BroadcastChannel is closed.', 'InvalidStateError');
    const sent = globalThis.__ttStructuredClone(message, [], []);
    for (const other of [...open]) if (other !== channel && other.#name === channel.#name) other.#ports.port1.postMessage(sent);
  }
  ref() { BroadcastChannel.#of(this).#ports?.port2.ref(); return this; }
  unref() { BroadcastChannel.#of(this).#ports?.port2.unref(); return this; }
}
const { receiver } = BroadcastChannel;
delete BroadcastChannel.receiver;
for (const name of ['name', 'close', 'postMessage']) Object.defineProperty(BroadcastChannel.prototype, name, { enumerable: true });
__defineEventHandler(BroadcastChannel.prototype, 'message');
__defineEventHandler(BroadcastChannel.prototype, 'messageerror');
const isPort = (port) => port instanceof __NodeMessagePort && __portWeakGet(__portHandles, port) !== undefined;
// takes what waits, before any listener hears it
function receiveMessageOnPort(port) {
  const target = receiver(port);
  if (!isPort(target)) throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', 'The "port" argument must be a MessagePort instance');
  const record = globalThis.__ttPortDetached(target) ? undefined : __portEndpoint(target);
  return record?.queue.length ? { message: record.queue.shift().data } : undefined;
}
// the channels of a test file end with it
__runtimeBackendResets.push(() => open.clear());
return { BroadcastChannel, receiveMessageOnPort };
})()
