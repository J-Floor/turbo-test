const { stripTypeScriptTypes } = require('node:module');
const failure = (f) => { try { f(); } catch (e) { return [e.name, e.code, e.message]; } return 'no error'; };
test('transform mode lowers enums, namespaces and parameter properties', () => {
 const code = stripTypeScriptTypes('enum E { A, B }\nnamespace N { export const x = 1 }\nclass C { constructor(private y: number) {} }\nconst z: number = 1;', { mode: 'transform' });
 expect(code).toContain('E[E["A"] = 0] = "A"');
 expect(code).toContain('_N.x = 1');
 expect(code).toContain('this.y = y');
 expect(code).toContain('const z = 1;');
 expect(code).not.toContain('number');
 expect(() => new Function(code)).not.toThrow();
});
test('transform mode attaches a source map or a sourceURL on request', () => {
 const mapped = stripTypeScriptTypes('const a: number = 1;', { mode: 'transform', sourceMap: true });
 const [body, comment] = mapped.split('\n\n//# sourceMappingURL=data:application/json;base64,');
 expect(body).toBe('const a = 1;\n');
 const map = JSON.parse(Buffer.from(comment, 'base64').toString());
 expect([map.version, typeof map.mappings, map.mappings.length > 0]).toEqual([3, 'string', true]);
 expect(stripTypeScriptTypes('const a: number = 1;', { mode: 'transform', sourceUrl: 'u.ts' })).toBe('const a = 1;\n\n\n//# sourceURL=u.ts');
});
test('transform mode reports source that does not parse', () => {
 expect(failure(() => stripTypeScriptTypes('let = ;', { mode: 'transform' }))[1]).toBe('ERR_INVALID_TYPESCRIPT_SYNTAX');
});
