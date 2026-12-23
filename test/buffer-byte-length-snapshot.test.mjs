import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const read=name=>fs.readFileSync(new URL(`../src/${name}.js`,import.meta.url),'utf8');
// the two names of the shared runtime that these sources use while they load
const runtime=read('runtime').match(/^const (?:__textEncodings|__utf8Decode) = .*$/gm).join('\n');
const source=[runtime,read('node_buffer_byte_length'),read('node_buffer_ops')].join('\n');
test('shared buffer byte length survives constructor installation after framework snapshot',()=>{
 const context=vm.createContext({SharedArrayBuffer:undefined});
 vm.runInContext(source+'\nglobalThis.byteLength=__bufferByteLength;',context);
 context.SharedArrayBuffer=SharedArrayBuffer;
 assert.equal(context.byteLength(new SharedArrayBuffer(11)),11);
 assert.throws(()=>context.byteLength({byteLength:11}),{code:'ERR_INVALID_ARG_TYPE'});
 context.SharedArrayBuffer=undefined;
 assert.equal(context.byteLength(new SharedArrayBuffer(7)),7);
});
