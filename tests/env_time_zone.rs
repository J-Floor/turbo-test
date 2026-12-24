//! `process.env.TZ` set while the tests run, as in Vitest's default pool, where every file has a
//! process.
#![cfg(unix)]
mod common;
mod modes;
use common::{json_report, turbo_test};

const CHANGES: &str = "import { expect, it, vi } from 'vitest';
const date = new Date(0);
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
it('has the zone of the setup file', () => {
  expect([date.getTimezoneOffset(), zone()]).toEqual([300, 'America/New_York']);
  expect(date.toString()).toBe('Wed Dec 31 1969 19:00:00 GMT-0500 (Eastern Standard Time)');
  expect(date.toLocaleString('en-US')).toBe('12/31/1969, 7:00:00 PM');
});
it('follows each change', () => {
  const before = new Intl.DateTimeFormat('en', { hour: 'numeric' });
  const hour = (value) => { process.env.TZ = value; return [date.getHours(), date.toLocaleTimeString('en', { hour: 'numeric' })]; };
  expect(hour('Asia/Tokyo')).toEqual([9, '9 AM']);
  expect(hour(':Asia/Tokyo')).toEqual([9, '9 AM']);
  expect(hour('UTC+3')).toEqual([21, '9 PM']);
  expect(hour('Etc/GMT-3')).toEqual([3, '3 AM']);
  expect(hour('no zone')).toEqual([0, '12 AM']);
  expect(before.format(date)).toBe('7 PM');
  delete process.env.TZ;
  const machine = [date.getHours(), zone()];
  expect(hour('Asia/Tokyo')).toEqual([9, '9 AM']);
  delete process.env.TZ;
  expect([date.getHours(), zone()]).toEqual(machine);
});
it('leaves Intl as it was otherwise', () => {
  process.env.TZ = 'Asia/Tokyo';
  const format = new Intl.DateTimeFormat('en');
  expect(format).toBeInstanceOf(Intl.DateTimeFormat);
  expect(format.constructor).toBe(Intl.DateTimeFormat);
  expect(Intl.DateTimeFormat.name).toBe('DateTimeFormat');
  expect(Intl.DateTimeFormat.supportedLocalesOf('en')).toEqual(['en']);
  expect(Intl.DateTimeFormat('en', { timeZone: 'UTC' }).resolvedOptions().timeZone).toBe('UTC');
  expect(() => date.toLocaleString('en', null)).toThrow(TypeError);
});
it('is the zone of what was taken before', () => {
  delete process.env.TZ;
  const { DateTimeFormat } = Intl;
  const spy = vi.spyOn(Date.prototype, 'toLocaleString');
  process.env.TZ = 'Asia/Tokyo';
  spy.mockRestore();
  expect(DateTimeFormat().resolvedOptions().timeZone).toBe('Asia/Tokyo');
  expect(date.toLocaleString('en-US')).toBe('1/1/1970, 9:00:00 AM');
});
it('goes with vi.stubEnv and fake timers', () => {
  process.env.TZ = 'America/New_York';
  vi.stubEnv('TZ', 'Europe/Paris');
  vi.useFakeTimers({ now: 0 });
  expect([new Date().getHours(), zone()]).toEqual([1, 'Europe/Paris']);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  expect(date.getHours()).toBe(19);
});
";

/// One that runs beside the others has its own zone.
fn beside(zone: &str, hour: u8) -> String {
    format!(
        "import {{ expect, it }} from 'vitest';
process.env.TZ = '{zone}';
it('keeps its zone', async () => {{
  for (let i = 0; i < 20; i++) {{
    expect([new Date(0).getHours(), Intl.DateTimeFormat().resolvedOptions().timeZone]).toEqual([{hour}, '{zone}']);
    await new Promise((done) => setTimeout(done, 5));
    process.env.TZ = '{zone}';
  }}
}});
"
    )
}

const PLAIN: &str = "import { expect, it } from 'vitest';
it('keeps the zone of the process', async () => {
  for (let i = 0; i < 200; i++) {
    expect([new Date(0).getHours(), Intl.DateTimeFormat().resolvedOptions().timeZone, new Date(0).toLocaleTimeString('en')]).toEqual([0, 'UTC', '12:00:00 AM']);
    if (i % 20 === 0) await new Promise((done) => setTimeout(done));
  }
});
";

/// Files that set a zone, beside files that do not, in threads of one process.
#[test]
fn a_zone_stays_in_its_file() {
    let project = modes::project("env-zone-beside", &[]);
    for file in 0..24 {
        project.file(&format!("plain{file}.test.js"), PLAIN);
        project.file(
            &format!("zone{file}.test.js"),
            &beside("America/New_York", 19),
        );
    }
    for mode in modes::MODES {
        let env = [mode, &[("TZ", "UTC")]].concat();
        let args = ["--jobs", "8", "--globals", "--reporter", "json"];
        let run = turbo_test(&project.dir, &args, &env);
        assert_eq!(json_report(&run)["numPassedTests"], 48, "{}", run.all());
    }
}

/// What a globalSetup sets, the files have.
#[test]
fn a_global_setup_sets_the_zone_of_the_files() {
    let files = [
        (
            "global.js",
            "new Date().getHours(); export default () => { process.env.TZ = 'Asia/Tokyo'; };",
        ),
        (
            "vitest.config.js",
            "export default { test: { globalSetup: ['./global.js'] } };",
        ),
        (
            "a.test.js",
            "import { expect, it } from 'vitest';
it('has it', () => expect([new Date(0).getHours(), Intl.DateTimeFormat().resolvedOptions().timeZone]).toEqual([9, 'Asia/Tokyo']));",
        ),
    ];
    modes::passes_in(
        &modes::project("env-zone-global", &files),
        modes::MODES[0],
        1,
    );
}

#[test]
fn dates_follow_the_environment() {
    let (tokyo, paris) = (beside("Asia/Tokyo", 9), beside("Europe/Paris", 1));
    let files = [
        ("setup.js", "process.env.TZ = 'America/New_York';"),
        (
            "vitest.config.js",
            "export default { test: { setupFiles: ['./setup.js'] } };",
        ),
        ("a.test.js", CHANGES),
        ("b.test.js", &tokyo),
        ("c.test.js", &paris),
        (
            "d.test.js",
            "import { expect, it } from 'vitest';
it('has the zone of the setup file', () => expect(new Date(0).getHours()).toBe(19));",
        ),
    ];
    for mode in modes::MODES {
        modes::passes_in(&modes::project("env-time-zone", &files), mode, 8);
    }
}

const WORKERS: &str = "import { Worker } from 'node:worker_threads';
import { expect, it } from 'vitest';
const run = (code, options) => new Promise((resolve, reject) => {
  const w = new Worker(`const { parentPort, workerData } = require('node:worker_threads'); parentPort.postMessage((() => { ${code} })());`, { eval: true, workerData: new SharedArrayBuffer(8), ...options });
  w.once('message', resolve); w.once('error', reject);
});
const zone = 'return [new Date(0).getHours(), Intl.DateTimeFormat().resolvedOptions().timeZone]';
it('a worker has the zone of its file', async () => {
  expect(await run(zone)).toEqual([new Date(0).getHours(), Intl.DateTimeFormat().resolvedOptions().timeZone]);
  process.env.TZ = 'Asia/Tokyo';
  expect(await run(zone)).toEqual([9, 'Asia/Tokyo']);
  expect(new Date(0).getHours()).toBe(9);
});
it('a TZ set in a worker is not of the process', async () => {
  expect(await run(`process.env.TZ = 'America/New_York'; ${zone}`)).toEqual([9, 'Asia/Tokyo']);
});
";

/// A worker is in its file's zone, and has a copy of the environment, whose TZ does nothing.
#[test]
fn a_worker_has_the_zone_of_its_file() {
    for mode in modes::MODES {
        let project = modes::project("env-zone-worker", &[("a.test.js", WORKERS)]);
        modes::passes_in(&project, mode, 2);
    }
}
