const { stripTypeScriptTypes } = require('node:module');
const failure = (f) => { try { f(); } catch (e) { return [e.name, e.code, e.message]; } return 'no error'; };
test('strip mode blanks the types and keeps every other character in place', () => {
 expect(stripTypeScriptTypes('const a: number = 1;')).toBe('const a         = 1;');
 expect(stripTypeScriptTypes('interface I { a: string }\nconst x = 1')).toBe('                         \nconst x = 1');
 expect(stripTypeScriptTypes('type T = string; let y: T = "a" as T;')).toBe('                 let y    = "a"     ;');
 expect(stripTypeScriptTypes('function f<T>(a?: number, b: string = "x"): void {}')).toBe('function f   (a         , b         = "x")       {}');
 expect(stripTypeScriptTypes('let a = b satisfies C; let c = d!;')).toBe('let a = b            ; let c = d ;');
 expect(stripTypeScriptTypes('const f = async <T,>(a: T): Promise<T> => a')).toBe('const f = async     (a   )             => a');
 expect(stripTypeScriptTypes('declare const x: number;\nexport declare class C {}')).toBe('                        \n                         ');
});
test('strip mode removes modifiers, implements clauses, overloads and type-only imports', () => {
 expect(stripTypeScriptTypes('abstract class A { abstract x: number; protected abstract m(): void; n() {} }')).toBe('         class A {                                                   n() {} }');
 expect(stripTypeScriptTypes('class B extends A implements C { private x: number = 1; static s?: string; z!: number; m?(): void {} }')).toBe('class B extends A              {         x         = 1; static s         ; z         ; m ()       {} }');
 expect(stripTypeScriptTypes('import type {A} from "a"; import {type B, c} from "b"; export type {D}; export {type E}')).toBe('                          import {        c} from "b";                  export {      }');
 expect(stripTypeScriptTypes('function f(this: Window, a: number): void; function f(a: any) {}')).toBe('                                           function f(a     ) {}');
});
test('strip mode appends a sourceURL comment and keeps line breaks', () => {
 expect(stripTypeScriptTypes('const a: number = 1;', { mode: 'strip', sourceUrl: 'source.ts' })).toBe('const a         = 1;\n\n//# sourceURL=source.ts');
 expect(stripTypeScriptTypes('type T = {\n  a: string\n}\nlet x = 1')).toBe('          \n           \n \nlet x = 1');
});
test('strip mode refuses what needs a transform', () => {
 const unsupported = (code) => failure(() => stripTypeScriptTypes(code));
 expect(unsupported('enum E {A}')).toEqual(['SyntaxError', 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX', 'TypeScript enum is not supported in strip-only mode']);
 expect(unsupported('namespace N { export const x = 1 }')[2]).toBe('TypeScript namespace declaration is not supported in strip-only mode');
 expect(unsupported('class A { constructor(private x: number) {} }')[2]).toBe('TypeScript parameter property is not supported in strip-only mode');
 expect(unsupported('import fs = require("fs")')[2]).toBe('TypeScript import equals declaration is not supported in strip-only mode');
 expect(unsupported('export = 1')[2]).toBe('TypeScript export assignment is not supported in strip-only mode');
 expect(unsupported('let z = <any>w;')[1]).toBe('ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX');
 expect(stripTypeScriptTypes('namespace N { export type T = 1 }')).toBe('                                 ');
 expect(failure(() => stripTypeScriptTypes('this_is(  ;'))[1]).toBe('ERR_INVALID_TYPESCRIPT_SYNTAX');
});
test('stripTypeScriptTypes checks its arguments', () => {
 expect(failure(() => stripTypeScriptTypes(5))).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "code" argument must be of type string. Received type number (5)']);
 expect(failure(() => stripTypeScriptTypes('', 5))[2]).toBe('The "options" argument must be of type object. Received type number (5)');
 expect(failure(() => stripTypeScriptTypes('', { mode: 'other' }))[1]).toBe('ERR_INVALID_ARG_VALUE');
 expect(failure(() => stripTypeScriptTypes('', { sourceMap: true }))).toEqual(['TypeError', 'ERR_INVALID_ARG_VALUE', "The property 'options.sourceMap' must be one of: false, undefined. Received true"]);
 expect(failure(() => stripTypeScriptTypes('', { sourceUrl: 1 }))[2]).toBe('The "options.sourceUrl" property must be of type string. Received type number (1)');
 expect(stripTypeScriptTypes.name).toBe('stripTypeScriptTypes');
});
