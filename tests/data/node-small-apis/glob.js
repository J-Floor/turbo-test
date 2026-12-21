const path = require('node:path');
const failure = (f) => { try { f(); } catch (e) { return [e.name, e.code, e.message]; } return 'no error'; };
const POSIX = [
 ['/foo/bar', '/foo/*', true], ['/foo/bar*', 'foo/bird', false], ['a/b/c.js', '**/*.js', true], ['a/b/c.js', '*.js', false],
 ['c.js', '**/*.js', true], ['src/a/b/x.ts', 'src/**/*.ts', true], ['src/x.ts', 'src/**', true], ['src', 'src/**', false],
 ['a/.hidden/c.js', '**/*.js', false], ['.hidden', '*', false], ['.hidden', '.*', true], ['a/.b', 'a/.b', true],
 ['file1', 'file?', true], ['file10', 'file?', false], ['file3', 'file[0-9]', true], ['filex', 'file[!0-9]', true], ['b', '[a-c]', true],
 ['x.js', '*.{js,ts}', true], ['x.css', '*.{js,ts}', false], ['a/b', '{a,c}/*', true], ['file02', 'file{01..03}', true], ['file04', 'file{01..03}', false],
 ['b', '{a..c}', true], ['ab', '+(a|b)', true], ['abc', '+(a|b)', false], ['foo.js', '@(foo|bar).js', true], ['baz.js', '@(foo|bar).js', false],
 ['a', '?(a)', true], ['', '?(a)', true], ['aaa', '*(a)', true], ['b.js', '!(a).js', true], ['a.js', '!(a).js', false],
 ['a', '[[:alpha:]]', true], ['1', '[[:alpha:]]', false], ['a//b', 'a/b', true], ['a/./b', 'a/b', true], ['a/x/../b', 'a/b', true],
 ['a\\b', 'a\\b', false], ['A.JS', '*.js', process.platform === 'darwin'], ['abc', 'a*c', true], ['ac', 'a*c', true], ['a/c', 'a*c', false],
];
test('path.matchesGlob matches a path against a glob as minimatch does', () => {
 for (const [file, glob, expected] of POSIX) expect([file, glob, path.matchesGlob(file, glob)]).toEqual([file, glob, expected]);
 expect(path.posix.matchesGlob('a/b', 'a/*')).toBe(true);
 expect(path.matchesGlob.name).toBe('matchesGlob');
});
test('path.win32.matchesGlob reads backslashes in the path as separators', () => {
 expect(path.win32.matchesGlob('a\\b\\c.js', '**/*.js')).toBe(true);
 expect(path.win32.matchesGlob('a\\b\\c.js', 'a/*/c.js')).toBe(true);
 expect(path.win32.matchesGlob('a\\b\\c.css', '**/*.js')).toBe(false);
 expect(path.posix.matchesGlob('a\\b\\c.js', 'a/*/c.js')).toBe(false);
});
test('path.matchesGlob needs two strings', () => {
 expect(failure(() => path.matchesGlob(1, 'a'))).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "path" argument must be of type string. Received type number (1)']);
 expect(failure(() => path.matchesGlob('a', null))).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "pattern" argument must be of type string. Received null']);
});
test('node:path/posix and node:path/win32 are the posix and win32 flavours', async () => {
 expect(require('node:path/posix')).toBe(path.posix);
 expect(require('path/posix')).toBe(path.posix);
 expect(require('node:path/win32')).toBe(path.win32);
 expect(require('path/win32')).toBe(path.win32);
 const posix = await import('node:path/posix');
 expect(posix.join('a', 'b')).toBe('a/b');
 expect(typeof posix.matchesGlob).toBe('function');
 const win32 = await import('node:path/win32');
 expect(win32.sep).toBe('\\');
});
