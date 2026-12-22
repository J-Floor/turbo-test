// ---- the second set, backend-only modules ----
// The web globals node:http re-exports, where there is one; else a name of the ES module only.
// Node 22 exports CloseEvent here and has no global of that name.
for (const name of ['WebSocket', 'CloseEvent', 'MessageEvent']) {
  const own = name === 'CloseEvent' ? __CloseEvent : undefined;
  if (!(name in __http)) Object.defineProperty(__http, name, { get: () => globalThis[name] ?? own, enumerable: true, configurable: true });
}
__addUnsupported(__http, 'http', 'WebSocket CloseEvent MessageEvent');
__addUnsupported(__http, 'http', '_connectionListener');
__addMissing(__cluster, { _maxListeners: undefined });
__addUnsupported(__net, 'net', '_createServerHandle _normalizeArgs _setSimultaneousAccepts');
__addUnsupported(__childProcess, 'child_process', '_forkChild');
__addUnsupported(__dgram, 'dgram', '_createSocketHandle');

// node:crypto's names no implementation here has: Node 22 has Cipher and Decipher as undefined
__addMissing(__crypto, { Cipher: undefined, Decipher: undefined });
__addUnsupported(__crypto, 'crypto', 'Certificate Cipheriv Decipheriv DiffieHellman DiffieHellmanGroup ECDH Hash Hmac Sign Verify checkPrime checkPrimeSync createDiffieHellman createDiffieHellmanGroup createECDH generateKey generateKeySync generatePrime generatePrimeSync getCipherInfo getDiffieHellman getFips privateDecrypt privateEncrypt publicDecrypt publicEncrypt randomFill secureHeapUsed setEngine setFips');

// zlib.codes (both ways) and zlib.crc32 (Node 22.2)
const __zlibCodes = {};
['Z_OK', 'Z_STREAM_END', 'Z_NEED_DICT'].forEach((name, code) => { __zlibCodes[__zlibCodes[name] = code] = name; });
['Z_ERRNO', 'Z_STREAM_ERROR', 'Z_DATA_ERROR', 'Z_MEM_ERROR', 'Z_BUF_ERROR', 'Z_VERSION_ERROR'].forEach((name, index) => { __zlibCodes[__zlibCodes[name] = -1 - index] = name; });
const __crcEntry = (index) => {
  let entry = index;
  for (let bit = 0; bit < 8; bit++) entry = entry & 1 ? 0xedb88320 ^ (entry >>> 1) : entry >>> 1;
  return entry >>> 0;
};
let __crcTable = null;
function __crcInput(data) {
  if (typeof data === 'string') return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw __argTypeError('data', 'of type string or an instance of Buffer, TypedArray, or DataView', data);
}
function __crcStart(value) {
  if (typeof value !== 'number') throw __argTypeError('value', 'of type number', value);
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw Object.assign(new RangeError('The value of "value" is out of range. It must be >= 0 && <= 4294967295. Received ' + value), { code: 'ERR_OUT_OF_RANGE' });
  return value;
}
function __crc32(data, value = 0) {
  const bytes = __crcInput(data);
  let crc = ~__crcStart(value) >>> 0;
  __crcTable = __crcTable || Array.from({ length: 256 }, (_, index) => __crcEntry(index));
  for (const byte of bytes) crc = __crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}
__addMissing(__zlib, { codes: Object.freeze(__zlibCodes), crc32: __crc32 });

// objects of functions, for the ES modules only
const __unsupportedObject = (module, names) => Object.fromEntries(names.split(' ').map((name) => [name, __unsupportedExport(module + '.' + name)]));
const __inspectorObjects = {
  Network: __unsupportedObject('inspector.Network', 'requestWillBeSent responseReceived loadingFinished loadingFailed dataSent dataReceived'),
  NetworkResources: __unsupportedObject('inspector.NetworkResources', 'put'),
};
__addEsmOnly(__inspector, __inspectorObjects);
__addEsmOnly(__inspectorPromises, __inspectorObjects);
__addEsmOnly(__v8, { promiseHooks: __unsupportedObject('v8.promiseHooks', 'createHook onInit onBefore onAfter onSettled') });
// code asks whether a snapshot is being built before anything else
__addMissing(__v8, {
  startupSnapshot: Object.assign(__unsupportedObject('v8.startupSnapshot', 'addDeserializeCallback addSerializeCallback setDeserializeMainFunction'), { isBuildingSnapshot: () => false }),
});
