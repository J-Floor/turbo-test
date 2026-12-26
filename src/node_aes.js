// AES-GCM, CBC, CTR and ECB over the RustCrypto backends, and Node's classes Cipheriv and
// Decipheriv around them (lib/internal/crypto/cipher.js).
function __aesError(message, code, Type = Error) { return Object.assign(new Type(message), { code }); }
const __aesStateError = (operation) => __aesError('Invalid state' + (operation ? ' for operation ' + operation : ''), 'ERR_CRYPTO_INVALID_STATE');
function __aesCheckOpen(state, operation) { if (state.closed) throw __aesStateError(operation); }
const __aesAddError = () => new Error('Trying to add data in unsupported state');

// GCM. Its bytes are those of CTR from the nonce's second block on, so they come as the data does;
// the tag is made of the whole at the end. IVs of another length than 12 bytes are not supported.
const __aesGcmName = /^(?:id-aes|aes-)(128|192|256)-gcm$/i;
function __aesTagLength(value) {
  if (value === undefined || [4, 8, 12, 13, 14, 15, 16].includes(value)) return value;
  throw __aesError(`Invalid authentication tag length: ${__shownText(value)}`, 'ERR_CRYPTO_INVALID_AUTH_TAG', TypeError);
}
function __aesNonce(iv) {
  if (iv === null || iv.length === 0) throw __aesError('Invalid initialization vector', 'ERR_CRYPTO_INVALID_IV', TypeError);
  if (iv.length !== 12) throw __aesError('AES-GCM currently requires a 12-byte IV', 'ERR_CRYPTO_INVALID_IV', TypeError);
  return new Uint8Array(iv);
}
function __aesKeyOf(key, length) {
  if (key.length !== length) throw __aesError('Invalid key length', 'ERR_CRYPTO_INVALID_KEYLEN', RangeError);
  return new Uint8Array(key);
}
const __aesGcm = {
  open([, bits], { key, iv, tagLength, decrypt }) {
    const material = __aesKeyOf(key, bits / 8), nonce = __aesNonce(iv);
    return { decrypt, key: material, nonce, iv: Uint8Array.of(...nonce, 0, 0, 0, 2), held: __aesNoBytes, chunks: [], aad: [],
      tagLength: decrypt ? __aesTagLength(tagLength) : __aesTagLength(tagLength) ?? 16, tag: null, closed: false, started: false };
  },
  update(state, bytes) {
    if (state.closed) throw __aesAddError();
    const output = __aesCounterUpdate(state, bytes);
    state.chunks.push(Buffer.from(state.decrypt ? output : bytes));
    if (bytes.length) state.started = true;
    return output;
  },
  final(state) {
    __aesCheckOpen(state);
    state.closed = true;
    const data = Buffer.concat(state.chunks);
    const tag = globalThis.__ttAesGcm(false, state.key, state.nonce, data, Buffer.concat(state.aad), 16).subarray(data.length);
    for (const bytes of [state.key, ...state.chunks]) bytes.fill(0);
    if (!state.decrypt) state.tag = Buffer.from(tag.subarray(0, state.tagLength));
    else if (!state.tag?.every((byte, at) => byte === tag[at])) throw new Error('Unsupported state or unable to authenticate data');
    return __aesNoBytes;
  },
  setAutoPadding(state) { __aesCheckOpen(state, 'setAutoPadding'); },
  setAAD(state, bytes) {
    if (state.closed || state.started) throw __aesStateError('setAAD');
    state.aad.push(Buffer.from(bytes));
  },
  setAuthTag(state, tag) {
    if (state.closed || state.tag) throw __aesStateError('setAuthTag');
    __aesTagLength(tag.length);
    if ((state.tagLength ?? tag.length) !== tag.length) throw __aesError(`Invalid authentication tag length: ${tag.length}`, 'ERR_CRYPTO_INVALID_AUTH_TAG', TypeError);
    state.tag = Buffer.from(tag);
  },
  getAuthTag(state) {
    if (!state.closed) throw __aesStateError('getAuthTag');
    return Buffer.from(state.tag);
  },
};

// AES-CBC, AES-CTR and AES-ECB, over the native block transform. `held` is the input that is not
// a whole block yet; a padded decipher also holds its last block back, for `final` to unpad.
const __aesBlockName = /^aes(?=\d+$|-\d+-)-?(128|192|256)(?:-(cbc|ctr|ecb))?$/i;
const __aesNoBytes = new Uint8Array(0);
function __aesBlockIv(mode, iv) {
  const bytes = iv ?? __aesNoBytes;
  if (bytes.length !== (mode === 'ecb' ? 0 : 16)) throw __aesError('Invalid initialization vector', 'ERR_CRYPTO_INVALID_IV', TypeError);
  return bytes.length ? new Uint8Array(bytes) : new Uint8Array(16);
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
const __aesWrongLength = 'error:1C80006B:Provider routines::wrong final block length', __aesBadDecrypt = 'error:1C800064:Provider routines::bad decrypt';
const __aesFinalBlockError = () => __osslError(__aesWrongLength, __aesWrongLength);
function __aesUnpad(block) {
  const count = block[15];
  const valid = count > 0 && count <= 16 && block.subarray(16 - count).every((byte) => byte === count);
  if (!valid) throw __osslError(__aesBadDecrypt, __aesBadDecrypt);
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
const __aesUnauthenticated = (operation) => () => { throw __aesStateError(operation); };
const __aesBlockModes = {
  open([, bits, mode], { key, iv, decrypt }) {
    const name = (mode || 'cbc').toLowerCase(), material = __aesKeyOf(key, bits / 8);
    return { decrypt, mode: name, key: material, iv: __aesBlockIv(name, iv), held: __aesNoBytes, padding: name !== 'ctr', closed: false };
  },
  update(state, bytes) {
    if (state.closed) throw __aesAddError();
    return __aesBlockUpdate(state, bytes);
  },
  final(state) {
    __aesCheckOpen(state);
    state.closed = true;
    try { return __aesBlockFinal(state); } finally { state.key.fill(0); }
  },
  setAutoPadding(state, padding) {
    __aesCheckOpen(state, 'setAutoPadding');
    state.padding = padding && state.mode !== 'ctr';
  },
  setAAD: __aesUnauthenticated('setAAD'),
  setAuthTag: __aesUnauthenticated('setAuthTag'),
  getAuthTag: __aesUnauthenticated('getAuthTag'),
};

function __aesModeOf(name) {
  for (const [pattern, mode] of [[__aesBlockName, __aesBlockModes], [__aesGcmName, __aesGcm]]) {
    const match = pattern.exec(name);
    if (match) return { mode, match };
  }
  throw __aesError('Unknown cipher', 'ERR_CRYPTO_UNKNOWN_CIPHER');
}
class CipherBase {
  #mode;
  #state;
  constructor(name, options) {
    const { mode, match } = __aesModeOf(name);
    this.#mode = mode;
    this.#state = mode.open(match, options);
  }
  update(data, encoding) { return Buffer.from(this.#mode.update(this.#state, __hashBytes(data, encoding))); }
  final() { return Buffer.from(this.#mode.final(this.#state)); }
  call(operation, value) { return this.#mode[operation](this.#state, value); }
}
// a number that an option may give: undefined when it does not
function __cryptoUint(options, name) {
  const value = options?.[name];
  if (value === undefined || value === null) return undefined;
  if (value >>> 0 !== value) throw __cryptoInvalid(`options.${name}`, value);
  return value + 0;
}
function __cipherOpen(cipher, name, key, iv, options, decrypt) {
  __cryptoText('cipher', name);
  const secret = __cryptoSecretBytes(key, options?.encoding), start = iv === null ? null : __cryptoBytes('iv', iv);
  cipher[__cryptoHandle] = new CipherBase(name, { key: secret, iv: start, tagLength: __cryptoUint(options, 'authTagLength'), decrypt });
  cipher._decoder = null;
  __LazyTransform.call(cipher, options);
}
function __cipherText(cipher, bytes, encoding, step) {
  if (!encoding || encoding === 'buffer') return bytes;
  const decoder = cipher._decoder ??= new __StringDecoder(encoding);
  const wanted = __hashEncoding(encoding);
  if (wanted === undefined) throw __codecError(TypeError, 'ERR_UNKNOWN_ENCODING', `Unknown encoding: ${__shownText(encoding)}`);
  if (decoder.encoding !== wanted) throw __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'outputEncoding' cannot be changed from '${decoder.encoding}'. Received ${__shownValue(encoding)}`);
  return decoder[step](bytes);
}
const __cipherMethods = {
  _transform: function _transform(chunk, encoding, callback) { this.push(this[__cryptoHandle].update(chunk, encoding)); callback(); },
  _flush: function _flush(callback) {
    try { this.push(this[__cryptoHandle].final()); } catch (error) { callback(error); return; }
    callback();
  },
  update: function update(data, inputEncoding, outputEncoding) { return __cipherText(this, this[__cryptoHandle].update(data, inputEncoding), outputEncoding, 'write'); },
  final: function final(outputEncoding) { return __cipherText(this, this[__cryptoHandle].final(), outputEncoding, 'end'); },
  setAutoPadding: function setAutoPadding(ap = true) { this[__cryptoHandle].call('setAutoPadding', !!ap); return this; },
};
const __cipherAAD = {
  setAAD: function setAAD(aadbuf, options) {
    __cryptoUint(options, 'plaintextLength');
    this[__cryptoHandle].call('setAAD', __cryptoBytes('aadbuf', aadbuf, options?.encoding));
    return this;
  },
};
const __Cipheriv = function Cipheriv(cipher, key, iv, options) {
  if (!(this instanceof __Cipheriv)) return new __Cipheriv(cipher, key, iv, options);
  __cipherOpen(this, cipher, key, iv, options, false);
};
__inheritsStream(__Cipheriv, __LazyTransform, { ...__cipherMethods, getAuthTag: function getAuthTag() { return this[__cryptoHandle].call('getAuthTag'); }, ...__cipherAAD });
const __Decipheriv = function Decipheriv(cipher, key, iv, options) {
  if (!(this instanceof __Decipheriv)) return new __Decipheriv(cipher, key, iv, options);
  __cipherOpen(this, cipher, key, iv, options, true);
};
__inheritsStream(__Decipheriv, __LazyTransform, {
  ...__cipherMethods,
  setAuthTag: function setAuthTag(tagbuf, encoding) { this[__cryptoHandle].call('setAuthTag', __cryptoBytes('buffer', tagbuf, encoding)); return this; },
  ...__cipherAAD,
});
Object.assign(__crypto, {
  Cipheriv: __Cipheriv,
  Decipheriv: __Decipheriv,
  createCipheriv: function createCipheriv(cipher, key, iv, options) { return new __Cipheriv(cipher, key, iv, options); },
  createDecipheriv: function createDecipheriv(cipher, key, iv, options) { return new __Decipheriv(cipher, key, iv, options); },
});
