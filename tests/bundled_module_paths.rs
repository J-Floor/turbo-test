//! A package of node_modules is loaded as one bundle. Each file in it still has the path, folder
//! and `require` that Node gives it, with Node as the control on the same package.
#![cfg(unix)]
mod common;
mod modes;

/// A file that gives the free names a value of its own; the others keep theirs.
const ASSIGNS: &str = "'use strict';\n\
    if (typeof __dirname === 'undefined') __dirname = '/';\n\
    const before = [__dirname, __filename];\n\
    __filename += '!';\n\
    ({ __dirname } = { __dirname: 'given' });\n\
    module.exports = { before, after: { __dirname, __filename } };\n";

const FILES: [(&str, &str); 15] = [
    (
        "paths.test.cjs",
        include_str!("data/bundled-paths/paths.test.cjs"),
    ),
    (
        "node_modules/paths-cjs/package.json",
        r#"{"name":"paths-cjs","version":"1.0.0","main":"index.js"}"#,
    ),
    (
        "node_modules/paths-cjs/index.js",
        "module.exports = { entry: [__filename, __dirname], ...require('./lib/inner'), own: require('./lib/own'), assigned: require('./lib/assigns') };\n",
    ),
    (
        "node_modules/paths-cjs/lib/inner.js",
        "const path = require('path');\n\
         const file = ['.', 'computed'].join('/');\n\
         exports.inner = [__filename, __dirname];\n\
         exports.deep = require('./deep');\n\
         exports.name = require(path.join(__dirname, '..', 'package.json')).name;\n\
         exports.resolved = require.resolve('./data.json');\n\
         exports.computed = require(file);\n",
    ),
    (
        "node_modules/paths-cjs/lib/deep/index.js",
        "module.exports = { __dirname, __filename };\n",
    ),
    ("node_modules/paths-cjs/lib/assigns.js", ASSIGNS),
    ("node_modules/paths-cjs/lib/data.json", "{}"),
    (
        "node_modules/paths-cjs/lib/computed.js",
        "exports.from = 'lib';\n",
    ),
    (
        "node_modules/paths-cjs/computed.js",
        "exports.from = 'root';\n",
    ),
    (
        "node_modules/paths-cjs/lib/own.js",
        "var __dirname = 'mine';\nmodule.exports = ((__filename) => [__dirname, __filename])('also mine');\n",
    ),
    (
        "node_modules/paths-esm/package.json",
        r#"{"name":"paths-esm","version":"1.0.0","type":"module","main":"index.js"}"#,
    ),
    (
        "node_modules/paths-esm/index.js",
        "export { inner, lazy } from './lib/inner.js';\nexport const entry = import.meta.dirname;\n",
    ),
    (
        "node_modules/paths-esm/lib/inner.js",
        "export const inner = [import.meta.dirname, import.meta.filename, import.meta.url.split('/').pop()];\n\
         export const lazy = () => import('./lazy.js');\n",
    ),
    (
        "node_modules/paths-esm/lib/lazy.js",
        "export const where = import.meta.dirname;\n",
    ),
    (
        "node_modules/paths-esm/lazy.js",
        "export const where = 'the wrong file';\n",
    ),
];

#[test]
fn every_file_of_a_bundled_package_has_its_own_paths() {
    modes::matches_node("bundled-paths", &FILES, 5);
}

/// The esbuild bundle, which the runner falls back to: it writes ES and CommonJS files into one
/// scope.
#[test]
fn the_esbuild_bundle_has_them_too() {
    let files = [
        (
            "paths.test.cjs",
            "test('paths', () => { const { assigned, inner, outer } = require('paths-mixed');\n\
             expect(inner).toEqual([__dirname + '/node_modules/paths-mixed/lib/inner.js', { __dirname: __dirname + '/node_modules/paths-mixed/lib' }]);\n\
             expect(assigned.before).toEqual([__dirname + '/node_modules/paths-mixed/lib', __dirname + '/node_modules/paths-mixed/lib/assigns.js']);\n\
             expect(assigned.after).toEqual({ __dirname: 'given', __filename: assigned.before[1] + '!' });\n\
             expect(outer).toBe(__dirname + '/node_modules/paths-mixed'); });\n",
        ),
        (
            "node_modules/paths-mixed/package.json",
            r#"{"name":"paths-mixed","version":"1.0.0","main":"index.js"}"#,
        ),
        (
            "node_modules/paths-mixed/index.js",
            "'use strict';\nexports.assigned = require('./lib/assigns.js');\nexports.inner = require('./lib/inner.js');\nexports.outer = __dirname;\n",
        ),
        ("node_modules/paths-mixed/lib/assigns.js", ASSIGNS),
        (
            "node_modules/paths-mixed/lib/inner.js",
            "module.exports = [__filename, { __dirname }];\n",
        ),
    ];
    let p = modes::project("bundled-paths-esbuild", &files);
    modes::passes_in(&p, &[("TURBO_NATIVE_DEPS", "0")], 1);
}
