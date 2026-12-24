//! How an imported module prints: as a module, without what the runner keeps on it.
#![cfg(unix)]
mod common;
mod modes;

const TEST: &str = "import { expect, it } from 'vitest';
import util from 'node:util';
import * as own from './own.mjs';
import * as path from 'node:path';
import * as common from 'common';
import * as packed from 'packed';
it('prints modules', async () => {
  for (const module of [own, path, common, packed, await import('./own.mjs')]) {
    expect(util.inspect(module)).toContain('[Module');
    expect(util.format('%o', module)).not.toMatch(/turbo-test/);
  }
});
it('prints a regular expression of a class of its own', () => {
  class Named extends RegExp {}
  const plain = (value) => util.stripVTControlCharacters(util.inspect(value, { colors: true }));
  expect([plain(new Named('ab', 'g')), plain(/a(b)/)]).toEqual(['Named /ab/g', '/a(b)/']);
});
";

#[test]
fn an_imported_module_prints_as_one() {
    let files = [
        ("a.test.js", TEST),
        ("own.mjs", "export const a = 1; export default 2;"),
        ("node_modules/common/package.json", r#"{"name":"common"}"#),
        ("node_modules/common/index.js", "exports.kind = 'common';"),
        (
            "node_modules/packed/package.json",
            r#"{"name":"packed","type":"module","exports":"./index.js"}"#,
        ),
        (
            "node_modules/packed/index.js",
            "export const kind = 'packed';",
        ),
    ];
    for mode in modes::MODES {
        modes::passes_in(&modes::project("module-inspect", &files), mode, 2);
    }
}
