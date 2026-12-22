//! How long the drive loop of this thread has waited for I/O or a timer: the idle half of
//! performance.eventLoopUtilization().
use std::cell::Cell;
use std::time::{Duration, Instant};

thread_local! {
    static IDLE: Cell<Duration> = const { Cell::new(Duration::ZERO) };
}

/// Run `wait` and count its time as idle.
pub fn during<T>(wait: impl FnOnce() -> T) -> T {
    let start = Instant::now();
    let result = wait();
    IDLE.set(IDLE.get() + start.elapsed());
    result
}

/// native __ttLoopIdle(): the idle time in ms
pub fn native_idle(
    _scope: &mut v8::PinScope,
    _args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    rv.set_double(IDLE.get().as_secs_f64() * 1000.0);
}
