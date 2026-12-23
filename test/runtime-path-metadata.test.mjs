import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {assembled} from './support/runtime-source.mjs';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import * as chai from 'chai';
const require=createRequire(import.meta.url);
function context(jestMode) {
 const realm=vm.createContext({TextEncoder,TextDecoder,__ttLoadChai:()=>chai,log(){},__ttWrite(){},
  __ttRandomBytes:length=>new Uint8Array(crypto.randomBytes(length)),__ttRunMicrotasks(){}});
 vm.runInContext(assembled('runtime.js'),realm,{timeout:3000});realm.__ttJestProject=jestMode;
 const builtins=vm.runInContext('__nodeBuiltins',realm);
 realm.require=specifier=>builtins[specifier] || require('../tests/data/path_metadata_review/'+specifier);
 realm.__ttImportActual=(_directory,specifier)=>realm.require(specifier);return realm;
}
for(const [name,jestMode,count]of [['path-names',true,3],['vitest-controls',false,1]]) {
 test(name+' preserves its framework-specific mock semantics',async()=>{
  const realm=context(jestMode),cases=[];realm.test=(name,body)=>cases.push([name,body]);
  vm.runInContext(fs.readFileSync(new URL('../tests/data/path_metadata_review/'+name+'.test.cjs',import.meta.url),'utf8'),realm);
  assert.equal(cases.length,count);
  for(const [name,body]of cases)await assert.doesNotReject(async()=>body(),name);
 });
}
