//! gunzipSync and inflateSync take rejectGarbageAfterEnd when it is the only option, as the
//! streams do.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

#[test]
fn the_sync_helpers_reject_trailing_bytes_when_asked() {
    let p = Project::new("zlib-sync-garbage");
    p.file("package.json", r#"{"type":"module"}"#);
    p.file(
        "zlib.test.js",
        r#"import { expect, it } from 'vitest';
import zlib from 'node:zlib';
it.each([['gzipSync', 'gunzipSync', 0], ['deflateSync', 'inflateSync', 1]])('%s, %s', (pack, unpack, byte) => {
  const input = Buffer.concat([zlib[pack]('data'), Buffer.from([byte])]);
  expect(String(zlib[unpack](input))).toBe('data');
  expect(() => zlib[unpack](input, { rejectGarbageAfterEnd: true })).toThrow(expect.objectContaining({ code: 'ERR_TRAILING_JUNK_AFTER_STREAM_END' }));
});
"#,
    );
    let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], 2, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
}
