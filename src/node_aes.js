// In-memory AES-GCM accumulators backed by RustCrypto; no cipher or tag placeholders.
function __aesError(message, code, Type = Error) { return Object.assign(new Type(message), { code }); }
function __aesCheckOpen(state) {
  if (state.closed) throw __aesError('Invalid state', 'ERR_CRYPTO_INVALID_STATE');
}
function __aesBytes(value, encoding, strings = true) {
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (typeof value === 'string' && !strings) throw new TypeError('Expected a byte view');
  return __hashBytes(value, encoding);
}
// Node 26's argument checks, in its order (#450): the cipher, key and iv types, then the cipher
// name, key length, iv and auth tag. GCM tags of 4 / 8 bytes and IVs other than 12 bytes are
// valid in Node but beyond this AES-GCM implementation, which reports them explicitly.
const __aesKeyTypes = 'string or an instance of ArrayBuffer, Buffer, TypedArray, DataView, KeyObject, or CryptoKey';
const __aesIvTypes = 'string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView';
const __aesIsBytes = (value) => typeof value === 'string' || value instanceof ArrayBuffer || ArrayBuffer.isView(value);
function __aesArgType(name, types, value) {
  return __aesError(`The "${name}" argument must be of type ${types}. Received ${__bufferReceived(value)}`, 'ERR_INVALID_ARG_TYPE', TypeError);
}
function __aesCheckArgs(algorithm, key, iv) {
  if (typeof algorithm !== 'string') throw __aesArgType('cipher', 'string', algorithm);
  if (!__aesIsBytes(key)) throw __aesArgType('key', __aesKeyTypes, key);
  if (iv !== null && !__aesIsBytes(iv)) throw __aesArgType('iv', __aesIvTypes, iv);
}
function __aesTagLength(value) {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value)) throw __aesError(`The property 'options.authTagLength' is invalid. Received ${__util.inspect(value)}`, 'ERR_INVALID_ARG_VALUE', TypeError);
  if (value === 4 || value === 8) throw __aesError('AES-GCM authentication tags of 4 or 8 bytes are not supported by turbo-test', 'ERR_CRYPTO_INVALID_AUTH_TAG', RangeError);
  if (value < 12 || value > 16) throw __aesError(`Invalid authentication tag length: ${value}`, 'ERR_CRYPTO_INVALID_AUTH_TAG', TypeError);
  return value;
}
function __aesMaterial(key, iv, length) {
  const material = __aesBytes(key);
  if (material.length !== length) throw __aesError('Invalid key length', 'ERR_CRYPTO_INVALID_KEYLEN', RangeError);
  const nonce = iv === null ? new Uint8Array(0) : __aesBytes(iv);
  if (nonce.length === 0) throw __aesError('Invalid initialization vector', 'ERR_CRYPTO_INVALID_IV', TypeError);
  if (nonce.length !== 12) throw __aesError('AES-GCM currently requires a 12-byte IV', 'ERR_CRYPTO_INVALID_IV', TypeError);
  return { material, nonce };
}
function __aesCreateState(algorithm, key, iv, options, decrypt) {
  const [, bits] = /^(?:id-aes|aes-)(128|192|256)-gcm$/i.exec(algorithm) || [];
  if (!bits) throw __aesError('Unsupported cipher: ' + algorithm, 'ERR_CRYPTO_UNKNOWN_CIPHER');
  options = options || {};
  const { material, nonce } = __aesMaterial(key, iv, bits / 8);
  const tagLength = __aesTagLength(options.authTagLength);
  return { decrypt, key: material, iv: nonce, chunks: [], aad: [], offset: 0,
    tagLength: decrypt ? tagLength : tagLength ?? 16, tag: null, resultTag: null,
    closed: false, decoder: null, started: false };
}
function __aesNative(state, decrypt, data, tagLength) {
  return Buffer.from(globalThis.__ttAesGcm(decrypt, state.key, state.iv, data, Buffer.concat(state.aad), tagLength));
}
function __aesOutput(state, bytes, encoding, final) {
  if (!encoding || encoding === 'buffer') return Buffer.from(bytes);
  const decoder = new __StringDecoder(encoding);
  if (state.decoder && state.decoder.encoding !== decoder.encoding) throw __aesError('Cannot change encoding', 'ERR_CRYPTO_INVALID_STATE');
  state.decoder = state.decoder || decoder;
  return final ? state.decoder.end(bytes) : state.decoder.write(bytes);
}
function __aesUpdate(state, data, encoding, outputEncoding) {
  __aesCheckOpen(state);
  const bytes = __hashBytes(data, encoding);
  state.chunks.push(bytes);
  if (bytes.length) state.started = true;
  const input = Buffer.concat(state.chunks);
  // GCM encryption is CTR XOR followed by authentication. Encrypting ciphertext gives
  // the incremental plaintext bytes; decipher.final separately verifies the real tag.
  const output = __aesNative(state, false, input, 16).subarray(state.offset, input.length);
  state.offset = input.length;
  return __aesOutput(state, output, outputEncoding, false);
}
function __aesClear(state) {
  state.key.fill(0); state.iv.fill(0);
  state.chunks.forEach((bytes) => bytes.fill(0));
  state.aad.forEach((bytes) => bytes.fill(0));
  state.chunks = []; state.aad = [];
}
function __aesFinalBytes(state) {
  const input = Buffer.concat(state.chunks);
  if (state.decrypt) {
    if (!state.tag) throw new Error('Unsupported state or unable to authenticate data');
    return __aesNative(state, true, Buffer.concat([input, state.tag]), state.tag.length).subarray(state.offset);
  }
  const encrypted = __aesNative(state, false, input, state.tagLength);
  state.resultTag = Buffer.from(encrypted.subarray(input.length));
  return encrypted.subarray(state.offset, input.length);
}
function __aesFinal(state, encoding) {
  __aesCheckOpen(state);
  state.closed = true;
  try { return __aesOutput(state, __aesFinalBytes(state), encoding, true); }
  finally { __aesClear(state); }
}
function __aesAAD(state, value) {
  __aesCheckOpen(state);
  if (state.started) throw __aesError('Invalid state for operation setAAD', 'ERR_CRYPTO_INVALID_STATE');
  state.aad.push(__aesBytes(value, undefined, false));
}
function __aesSetTag(state, value) {
  __aesCheckOpen(state);
  if (state.tag) throw __aesError('Invalid state for operation setAuthTag', 'ERR_CRYPTO_INVALID_STATE');
  const tag = __aesBytes(value, undefined, false);
  __aesTagLength(tag.length);
  if (state.tagLength !== undefined && state.tagLength !== tag.length) throw __aesError('Invalid authentication tag length', 'ERR_CRYPTO_INVALID_AUTH_TAG');
  state.tag = tag;
}
function __aesGetTag(state) {
  if (!state.resultTag) throw __aesError('Invalid state for operation getAuthTag', 'ERR_CRYPTO_INVALID_STATE');
  return Buffer.from(state.resultTag);
}
function __aesCipher(algorithm, key, iv, options, decrypt) {
  key = __cryptoKeyInput(key);
  __aesCheckArgs(algorithm, key, iv);
  const blocks = __aesBlockName.exec(algorithm);
  if (blocks) return __aesBlockCipher(blocks, key, iv, decrypt);
  const state = __aesCreateState(algorithm, key, iv, options, decrypt);
  const api = {
    update(data, encoding, outputEncoding) { return __aesUpdate(state, data, encoding, outputEncoding); },
    final(encoding) { return __aesFinal(state, encoding); },
    setAAD(value) { __aesAAD(state, value); return this; },
    setAutoPadding() { __aesCheckOpen(state); return this; },
  };
  if (decrypt) api.setAuthTag = function(value) { __aesSetTag(state, value); return this; };
  else api.getAuthTag = () => __aesGetTag(state);
  return api;
}
const __nodeAes = {
  createCipheriv: (algorithm, key, iv, options) => __aesCipher(algorithm, key, iv, options, false),
  createDecipheriv: (algorithm, key, iv, options) => __aesCipher(algorithm, key, iv, options, true),
};

// AES-CBC, AES-CTR and AES-ECB, over the native block transform. `held` is the input that is not
// a whole block yet; a padded decipher also holds its last block back, for `final` to unpad.
const __aesBlockName = /^aes-?(128|192|256)(?:-(cbc|ctr|ecb))?$/i;
const __aesNoBytes = new Uint8Array(0);
function __aesBlockIv(mode, iv) {
  const bytes = iv === null ? __aesNoBytes : __aesBytes(iv);
  if (bytes.length !== (mode === 'ecb' ? 0 : 16)) throw __aesError('Invalid initialization vector', 'ERR_CRYPTO_INVALID_IV', TypeError);
  return bytes.length ? new Uint8Array(bytes) : new Uint8Array(16);
}
function __aesBlockState([, bits, mode], key, iv, decrypt) {
  const material = new Uint8Array(__aesBytes(key));
  if (material.length !== bits / 8) throw __aesError('Invalid key length', 'ERR_CRYPTO_INVALID_KEYLEN', RangeError);
  const name = (mode || 'cbc').toLowerCase();
  return { decrypt, mode: name, key: material, iv: __aesBlockIv(name, iv), held: __aesNoBytes, padding: name !== 'ctr', closed: false, decoder: null };
}
// The big-endian counter in `bytes`, `blocks` further on.
function __aesAdvance(bytes, blocks) {
  let carry = blocks;
  for (let index = 15; index >= 0 && carry > 0; index--) {
    carry += bytes[index];
    bytes[index] = carry % 256;
    carry = Math.floor(carry / 256);
  }
}
// CTR: `held` is what the current counter block has already covered.
function __aesCounterUpdate(state, input) {
  const used = state.held.length;
  const data = Buffer.concat([state.held, input]);
  const output = globalThis.__ttAesBlocks('ctr', state.key, state.iv, data).subarray(used);
  const whole = Math.floor(data.length / 16);
  __aesAdvance(state.iv, whole);
  state.held = new Uint8Array(data.length - whole * 16);
  return output;
}
function __aesBlocks(state, data) {
  if (data.length === 0) return data;
  const output = globalThis.__ttAesBlocks(state.mode + (state.decrypt ? '-decrypt' : '-encrypt'), state.key, state.iv, data);
  if (state.mode === 'cbc') state.iv.set((state.decrypt ? data : output).subarray(-16));
  return output;
}
function __aesBlockUpdate(state, input) {
  if (state.mode === 'ctr') return __aesCounterUpdate(state, input);
  const data = Buffer.concat([state.held, input]);
  let whole = data.length - data.length % 16;
  if (state.decrypt && state.padding && whole === data.length && whole > 0) whole -= 16;
  state.held = data.subarray(whole);
  return __aesBlocks(state, data.subarray(0, whole));
}
const __aesFinalBlockError = () => __aesError('error:1C80006B:Provider routines::wrong final block length', 'ERR_OSSL_WRONG_FINAL_BLOCK_LENGTH');
function __aesUnpad(block) {
  const count = block[15];
  const valid = count > 0 && count <= 16 && block.subarray(16 - count).every((byte) => byte === count);
  if (!valid) throw __aesError('error:1C800064:Provider routines::bad decrypt', 'ERR_OSSL_BAD_DECRYPT');
  return block.subarray(0, 16 - count);
}
function __aesBlockFinal(state) {
  if (state.mode === 'ctr') return __aesNoBytes;
  if (!state.padding) {
    if (state.held.length) throw __aesFinalBlockError();
    return __aesNoBytes;
  }
  if (!state.decrypt) return __aesBlocks(state, Buffer.concat([state.held, Buffer.alloc(16 - state.held.length, 16 - state.held.length)]));
  if (state.held.length !== 16) throw __aesFinalBlockError();
  return __aesUnpad(__aesBlocks(state, state.held));
}
function __aesOpenFor(state, operation) {
  if (state.closed) throw __aesError('Invalid state for operation ' + operation, 'ERR_CRYPTO_INVALID_STATE');
}
function __aesBlockCipher(match, key, iv, decrypt) {
  const state = __aesBlockState(match, key, iv, decrypt);
  const unauthenticated = (operation) => { throw __aesError('Invalid state for operation ' + operation, 'ERR_CRYPTO_INVALID_STATE'); };
  return {
    update(data, encoding, outputEncoding) {
      if (state.closed) throw new Error('Trying to add data in unsupported state');
      return __aesOutput(state, __aesBlockUpdate(state, __hashBytes(data, encoding)), outputEncoding, false);
    },
    final(encoding) {
      __aesCheckOpen(state);
      state.closed = true;
      try { return __aesOutput(state, __aesBlockFinal(state), encoding, true); }
      finally { state.key.fill(0); }
    },
    setAutoPadding(padding = true) {
      __aesOpenFor(state, 'setAutoPadding');
      state.padding = !!padding && state.mode !== 'ctr';
      return this;
    },
    setAAD: () => unauthenticated('setAAD'),
    ...(decrypt ? { setAuthTag: () => unauthenticated('setAuthTag') } : { getAuthTag: () => unauthenticated('getAuthTag') }),
  };
}
