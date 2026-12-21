//! module.stripTypeScriptTypes: the strip pass against Node 26's own output for the same sources
//! (every case below is what Node prints), the refusals, and the transform mode.
use super::*;

enum Expect {
    Ok(&'static str),
    Unsupported(&'static str),
    Invalid,
}
use Expect::{Invalid, Ok, Unsupported};

const CASES: &[(&str, Expect)] = &[
    ("const a: number = 1;", Ok("const a         = 1;")),
    ("enum E {A}", Unsupported("TypeScript enum is not supported in strip-only mode")),
    ("declare enum E {A}", Ok("                  ")),
    ("export enum E {A}", Unsupported("TypeScript enum is not supported in strip-only mode")),
    ("export const enum E {A}", Unsupported("TypeScript enum is not supported in strip-only mode")),
    ("namespace N { export const x = 1 }", Unsupported("TypeScript namespace declaration is not supported in strip-only mode")),
    ("namespace N { export type T = 1 }", Ok("                                 ")),
    ("namespace N { interface I {} }", Ok("                              ")),
    ("declare namespace N { const x: number }", Ok("                                       ")),
    ("module M {}", Unsupported("`module` keyword is not supported. Use `namespace` instead.")),
    ("declare module \"x\" { export const a: number }", Ok("                                             ")),
    ("declare global { interface W {} }", Ok("                                 ")),
    ("class A { constructor(private x: number) {} }", Unsupported("TypeScript parameter property is not supported in strip-only mode")),
    ("class A { constructor(public x) {} }", Unsupported("TypeScript parameter property is not supported in strip-only mode")),
    ("class A { constructor(readonly x: number) {} }", Unsupported("TypeScript parameter property is not supported in strip-only mode")),
    ("import fs = require(\"fs\")", Unsupported("TypeScript import equals declaration is not supported in strip-only mode")),
    ("export = 1", Unsupported("TypeScript export assignment is not supported in strip-only mode")),
    ("interface I { a: string }\nconst x = 1", Ok("                         \nconst x = 1")),
    ("type T = string; let y: T = \"a\" as T;", Ok("                 let y    = \"a\"     ;")),
    ("function f<T>(a?: number, b: string = \"x\"): void {}", Ok("function f   (a         , b         = \"x\")       {}")),
    ("class A<T> extends B<T> implements C, D<T> { private x: number = 1; public readonly y?: string; declare z: number; static s: number; protected m?(): void {} }", Ok("class A    extends B                       {         x         = 1;                 y         ;                    static s        ;           m ()       {} }")),
    ("abstract class A { abstract x: number; protected abstract m(): void; n() {} }", Ok("         class A {                                                   n() {} }")),
    ("export abstract class A {}", Ok("export          class A {}")),
    ("let x = y!; let z = (w as any)!.q;", Ok("let x = y ; let z = (w       ) .q;")),
    ("let z = <any>w;", Unsupported("The angle-bracket syntax for type assertions, `<T>expr`, is not supported in type strip mode. Instead, use the 'as' syntax: `expr as T`.")),
    ("import type {A} from \"a\"; import {type B, c} from \"b\"; export type {D}; export {type E}", Ok("                          import {        c} from \"b\";                  export {      }")),
    ("import type X from \"x\"; import Y, {type Z} from \"y\"; export type * from \"z\"; export * from \"q\"", Ok("                        import Y, {      } from \"y\";                         export * from \"q\"")),
    ("const f = async <T,>(a: T): Promise<T> => a", Ok("const f = async     (a   )             => a")),
    ("let a = b satisfies C", Ok("let a = b            ")),
    ("this_is(  ;", Invalid),
    ("declare const x: number; declare function f(): void; export declare class C {}", Ok("                                                                              ")),
    ("function f(this: Window, a: number): void; function f(a: any) {}", Ok("                                           function f(a     ) {}")),
    ("function g(this: Foo, a) {}", Ok("function g(           a) {}")),
    ("const x = {a: 1} as const; label: for(;;){}", Ok("const x = {a: 1}         ; label: for(;;){}")),
    ("class A { x!: number; y = 1; z?: string; [\"k\"]?: number }", Ok("class A { x         ; y = 1; z         ; [\"k\"]          }")),
    ("const x = <T>(a: T) => a; f<number>(1); new Map<string,number>(); tag<string>`x`", Ok("const x =    (a   ) => a; f        (1); new Map               (); tag        `x`")),
    ("export default interface I {}", Ok("                             ")),
    ("export default class {}", Ok("export default class {}")),
    ("export default function f(): void {}", Ok("export default function f()       {}")),
    ("let a: Array<number> = [], b: { x: number } = {x:1}", Ok("let a                = [], b                = {x:1}")),
    ("function f(): asserts x is string {}", Ok("function f()                      {}")),
    ("let v = (a as any).b;", Ok("let v = (a       ).b;")),
    ("class A { [key: string]: number; static [k: string]: any; x = 1 }", Ok("class A {                                                 x = 1 }")),
    ("function f(...args: number[]) {}", Ok("function f(...args          ) {}")),
    ("const {a, b}: {a: number, b: string} = o;", Ok("const {a, b}                         = o;")),
    ("for (const x of y as any[]) {}", Ok("for (const x of y         ) {}")),
    ("let x!: number;", Ok("let x         ;")),
    ("var fn: (a: number) => void = () => {};", Ok("var fn                      = () => {};")),
    ("export type { T } from \"./t\"; export { type U, V } from \"./u\";", Ok("                              export {         V } from \"./u\";")),
    ("class A { constructor(); constructor(a?: number) {} m(): void; m(a?: number) {} }", Ok("class A {                constructor(a         ) {}            m(a         ) {} }")),
    ("const o = { m<T>(this: X, a: T): T { return a } }", Ok("const o = { m   (         a   )    { return a } }")),
    ("x = a ? (b as c) : d;", Ok("x = a ? (b     ) : d;")),
    ("if (a as any) {}", Ok("if (a       ) {}")),
    ("a = <T,>(b: T) => b;", Ok("a =     (b   ) => b;")),
    ("function f<const T extends readonly unknown[]>(x: T) {}", Ok("function f                                    (x   ) {}")),
    ("class A { accessor x = 1 }", Ok("class A { accessor x = 1 }")),
    ("type A = {\n  a: string\n  b: number\n}\nconst x = 1", Ok("          \n           \n           \n \nconst x = 1")),
    ("interface I {\n  a: string;\n}\nlet s = \"interface\"", Ok("             \n            \n \nlet s = \"interface\"")),
    ("const s = `${a as string} text`;", Ok("const s = `${a          } text`;")),
    ("let a = b as unknown as string;", Ok("let a = b                     ;")),
    ("abstract class B { constructor(protected readonly x: number) {} }", Unsupported("TypeScript parameter property is not supported in strip-only mode")),
    ("class C { private constructor() {} }", Ok("class C {         constructor() {} }")),
    ("let t: typeof import(\"x\");", Ok("let t                    ;")),
    ("import json from \"./x.json\" with { type: \"json\" }", Ok("import json from \"./x.json\" with { type: \"json\" }")),
    ("/* c */ let a: number /* d */ = 1; // t", Ok("/* c */ let a         /* d */ = 1; // t")),
    ("export const x: number = 1, y: string = \"a\";", Ok("export const x         = 1, y         = \"a\";")),
    ("label: { }", Ok("label: { }")),
    ("try {} catch (e: unknown) {}", Ok("try {} catch (e         ) {}")),
    ("function f(a: number, b?: string) {}", Ok("function f(a        , b         ) {}")),
    ("const f = (a?: number) => a", Ok("const f = (a         ) => a")),
    ("class A { m(a?: number, b?: string) {} }", Ok("class A { m(a         , b         ) {} }")),
    ("let [a, b]: [number, string] = t;", Ok("let [a, b]                   = t;")),
    ("const fn = function <T>(x: T): T { return x };", Ok("const fn = function    (x   )    { return x };")),
    ("class B extends A { override m() {} }", Ok("class B extends A {          m() {} }")),
    ("class A extends B { override x = 1; override readonly y: number = 2; }", Ok("class A extends B {          x = 1;                   y         = 2; }")),
    ("namespace N { f() }", Unsupported("TypeScript namespace declaration is not supported in strip-only mode")),
];

#[test]
fn strip_types_prints_what_node_prints() {
    for (source, expect) in CASES {
        let got = strip_types(source);
        match expect {
            Ok(text) => assert_eq!(got.as_deref(), std::result::Result::Ok(*text), "{source:?}"),
            Unsupported(message) => assert_eq!(
                got,
                Err(StripError::Unsupported((*message).to_owned())),
                "{source:?}"
            ),
            Invalid => assert!(matches!(got, Err(StripError::Invalid(_))), "{source:?}"),
        }
    }
}

#[test]
fn blanked_text_keeps_line_breaks_and_utf16_columns() {
    let stripped = strip_types("let s: \"é😀\" = 1;\r\nlet t: number = 2;").unwrap();
    let (first, second) = stripped.split_once("\r\n").unwrap();
    assert_eq!(first, format!("let s{}= 1;", " ".repeat(8)));
    assert_eq!(second, "let t         = 2;");
    let multiline = strip_types("type T = {\n  a: string\n}\nlet x = 1").unwrap();
    assert_eq!(multiline, "          \n           \n \nlet x = 1");
}

#[test]
fn a_namespace_of_types_and_an_ambient_module_are_blanked() {
    for source in [
        "namespace A.B { type T = 1; export interface I {} }",
        "declare module \"x\";",
        "namespace N { declare const x: number; export declare function f(): void; export type { T }; }",
        "namespace N { namespace M { type T = 1 } }",
    ] {
        let stripped = strip_types(source).unwrap();
        assert_eq!(stripped.trim(), "", "{source:?}");
        assert_eq!(stripped.len(), source.len());
    }
    assert!(matches!(
        strip_types("namespace A.B { export const x = 1 }"),
        Err(StripError::Unsupported(_))
    ));
}

#[test]
fn transform_types_lowers_typescript_features() {
    let (code, map) = transform_types("enum E { A }\nconst a: number = 1;", false).unwrap();
    assert!(code.contains("E[E[\"A\"] = 0] = \"A\""), "{code}");
    assert!(code.contains("const a = 1;"), "{code}");
    assert_eq!(map, None);
    let (_, map) = transform_types("namespace N { export const x = 1 }", true).unwrap();
    let map = map.unwrap();
    assert!(map.contains("\"mappings\""), "{map}");
    assert!(map.contains("\"version\":3"), "{map}");
}

#[test]
fn transform_types_reports_a_source_it_cannot_parse() {
    assert!(matches!(
        transform_types("let = ;", false),
        Err(StripError::Invalid(message)) if message.contains("parse errors")
    ));
}
