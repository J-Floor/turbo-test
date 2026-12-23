//! `navigator` in the DOM environments. Expected values are Vitest's with jsdom.
#![cfg(unix)]

mod common;
use common::{json_report, turbo_test, Project};

#[test]
fn navigator_answers_as_the_environment_does() {
    for environment in ["jsdom", "happy-dom"] {
        let p = Project::new("navigator-answers-as-the-envir");
        p.with_esbuild();
        p.file("package.json", r#"{"name":"fixture","type":"module"}"#);
        p.file(
            "vitest.config.mjs",
            &format!("export default {{ test: {{ environment: '{environment}' }} }};\n"),
        );
        p.file("a.test.js", r##"import { expect, it, vi } from 'vitest';
it('navigator', () => { expect([navigator.onLine, typeof navigator.userAgent, window.navigator === navigator]).toEqual([true, 'string', true]); });
it('bare listener', () => { const f = vi.fn(); addEventListener('online', f); window.dispatchEvent(new Event('online')); expect(f).toHaveBeenCalledTimes(1); removeEventListener('online', f); window.dispatchEvent(new Event('online')); expect(f).toHaveBeenCalledTimes(1); });
it('bare dispatch', () => { const f = vi.fn(); window.addEventListener('x', f); dispatchEvent(new Event('x')); expect(f).toHaveBeenCalledTimes(1); });
it('visibility', () => { expect([document.hidden, document.visibilityState]).toEqual([false, 'visible']); const f = vi.fn(); document.addEventListener('visibilitychange', f); document.dispatchEvent(new Event('visibilitychange')); expect(f).toHaveBeenCalledTimes(1); });
it('a getter can be replaced and comes back', () => { const spy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false); expect(navigator.onLine).toBe(false); spy.mockRestore(); expect(navigator.onLine).toBe(true); });
it('the rest', () => { expect([navigator.cookieEnabled, navigator.language, [...navigator.languages], navigator.appName, navigator.product, navigator.vendorSub]).toEqual([true, 'en-US', ['en-US', 'en'], 'Netscape', 'Gecko', '']); expect(navigator.userAgent).toMatch(/^Mozilla\/5\.0 \(.*(jsdom|HappyDOM)\/\d/); expect(navigator instanceof Navigator).toBe(true); expect(String(navigator)).toBe('[object Navigator]'); expect(navigator.hardwareConcurrency).toBeGreaterThan(0); });
"##);
        let r = turbo_test(&p.dir, &["--reporter", "json"], &[("TURBO_VITE_HOST", "1")]);
        assert_eq!(
            json_report(&r)["numPassedTests"],
            6,
            "{environment}: {}",
            r.all()
        );
        assert_eq!(r.code, Some(0), "{environment}: {}", r.all());
    }
}
