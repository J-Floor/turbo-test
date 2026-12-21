//! TextDecoderStream and TextEncoderStream (Node 18), and a throwing transform erroring its readable.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

#[test]
fn text_codec_streams_decode_and_encode_across_chunk_boundaries() {
    let p = Project::new("text-codec-streams");
    p.with_esbuild();
    p.file(
        "package.json",
        r#"{"name":"text-codec-streams","type":"module"}"#,
    );
    p.file(
        "vitest.config.ts",
        "export default {test:{environment:'node'}};",
    );
    p.file(
        "fixture.test.ts",
        r#"
import { expect, it } from 'vitest';
const collect = async (stream: ReadableStream) => { const out: any[] = []; const reader = stream.getReader(); for (let step = await reader.read(); !step.done; step = await reader.read()) out.push(step.value); return out; };
const sourceOf = (...chunks: any[]) => new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); } });
it('TextDecoderStream decodes a character split across chunks', async () => {
  const bytes = new TextEncoder().encode('é€');
  const out = await collect(sourceOf(bytes.slice(0, 1), bytes.slice(1, 3), bytes.slice(3)).pipeThrough(new TextDecoderStream() as any));
  expect(out.join('')).toBe('é€');
  const stream = new TextDecoderStream('utf-8', { fatal: true, ignoreBOM: true });
  expect([stream.encoding, stream.fatal, stream.ignoreBOM]).toEqual(['utf-8', true, true]);
  expect(stream.readable).toBeInstanceOf(ReadableStream);
  expect(stream.writable).toBeInstanceOf(WritableStream);
});
it('TextDecoderStream rejects invalid bytes when fatal and replaces them otherwise', async () => {
  const bad = new Uint8Array([0xff]);
  expect((await collect(sourceOf(bad).pipeThrough(new TextDecoderStream() as any))).join('')).toBe('\ufffd');
  await expect(collect(sourceOf(bad).pipeThrough(new TextDecoderStream('utf-8', { fatal: true }) as any))).rejects.toThrow();
});
it('TextEncoderStream encodes strings and keeps a surrogate pair together', async () => {
  const out = await collect(sourceOf('a\ud83d', '\ude00b').pipeThrough(new TextEncoderStream() as any));
  expect(Buffer.concat(out).toString('utf8')).toBe('a\u{1f600}b');
  expect(new TextEncoderStream().encoding).toBe('utf-8');
  const lone = await collect(sourceOf('x\ud83d').pipeThrough(new TextEncoderStream() as any));
  expect(Buffer.concat(lone).toString('utf8')).toBe('x\ufffd');
});
it('a transform that throws errors the readable side', async () => {
  const boom = new Error('boom');
  const failing = new TransformStream({ transform() { throw boom; } });
  await expect(collect(sourceOf('x').pipeThrough(failing))).rejects.toBe(boom);
  const flushing = new TransformStream({ flush() { throw boom; } });
  await expect(collect(sourceOf().pipeThrough(flushing))).rejects.toBe(boom);
});
"#,
    );
    let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], 4, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
}
