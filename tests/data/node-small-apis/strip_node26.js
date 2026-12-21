const { stripTypeScriptTypes } = require('node:module');
test('Node 26 has only the strip mode', () => {
 expect(stripTypeScriptTypes('const a: number = 1;')).toBe('const a         = 1;');
 let error;
 try { stripTypeScriptTypes('enum E { A }', { mode: 'transform' }); } catch (e) { error = e; }
 expect([error.name, error.code, error.message]).toEqual(['TypeError', 'ERR_INVALID_ARG_VALUE', "The property 'options.mode' must be one of: 'strip'. Received 'transform'"]);
});
