//! `DatabaseSync.aggregate()`: aggregate and window functions in JavaScript.
//!
//! In Node 24 an exception of `step` is lost when `result` then returns. Here the first exception
//! ends the query, and no more JavaScript runs in it (`node_sqlite_callbacks.rs`).

use crate::node_sqlite::{c_text, flag, text, Database, Fault, Request};
use crate::node_sqlite_callbacks::{
    arguments, call, in_scope, registered, result_threw, set_result, text_flags, to_js, unregister,
    Inside, Scope,
};
use rusqlite::ffi;
use std::cell::Cell;
use std::ffi::{c_int, c_void};
use std::rc::Rc;

struct Aggregate {
    start: v8::Global<v8::Value>,
    step: v8::Global<v8::Function>,
    inverse: Option<v8::Global<v8::Function>>,
    result: Option<v8::Global<v8::Function>>,
    big_ints: bool,
    depth: Rc<Cell<u32>>,
}

/// The value of one group or window, from its first row to `xFinal`.
struct Group {
    value: v8::Global<v8::Value>,
    is_window: bool,
}

/// Where SQLite keeps the pointer to the group. It is null at first.
///
/// # Safety
/// `context` is that of the running callback, here and in the functions below.
unsafe fn slot<'a>(context: *mut ffi::sqlite3_context) -> Option<&'a Cell<*mut Group>> {
    let size = std::mem::size_of::<*mut Group>() as c_int;
    let memory = ffi::sqlite3_aggregate_context(context, size);
    memory.cast::<Cell<*mut Group>>().as_ref()
}

unsafe fn drop_group(context: *mut ffi::sqlite3_context) {
    let Some(slot) = slot(context) else {
        return;
    };
    let group = slot.replace(std::ptr::null_mut());
    if !group.is_null() {
        drop(Box::from_raw(group));
    }
}

impl Aggregate {
    /// The first value of a group: `start`, or what it returns.
    fn first_value<'s>(&self, scope: &mut Scope<'s, '_>) -> Option<v8::Local<'s, v8::Value>> {
        let start = v8::Local::new(scope, &self.start);
        let Ok(function) = v8::Local::<v8::Function>::try_from(start) else {
            return Some(start);
        };
        let receiver = v8::null(scope).into();
        function.call(scope, receiver, &[])
    }

    unsafe fn group(
        &self,
        scope: &mut Scope,
        context: *mut ffi::sqlite3_context,
    ) -> Option<*mut Group> {
        let slot = slot(context)?;
        if slot.get().is_null() {
            let value = self.first_value(scope)?;
            slot.set(Box::into_raw(Box::new(Group {
                value: v8::Global::new(scope, value),
                is_window: false,
            })));
        }
        Some(slot.get())
    }

    /// A row that enters the group (`step`) or leaves the window (`inverse`).
    unsafe fn advance(
        &self,
        scope: &mut Scope,
        context: *mut ffi::sqlite3_context,
        function: &v8::Global<v8::Function>,
        values: &[*mut ffi::sqlite3_value],
    ) -> Option<()> {
        let _inside = Inside::of(&self.depth);
        let group = self.group(scope, context)?;
        let mut arguments = vec![v8::Local::new(scope, &(*group).value)];
        for value in values {
            arguments.push(to_js(scope, *value, self.big_ints)?);
        }
        let receiver = v8::undefined(scope).into();
        let next = call(scope, function, receiver, &arguments)?;
        (*group).value = v8::Global::new(scope, next);
        Some(())
    }

    unsafe fn conclude(
        &self,
        scope: &mut Scope,
        context: *mut ffi::sqlite3_context,
        is_final: bool,
    ) -> Option<()> {
        let _inside = Inside::of(&self.depth);
        let group = self.group(scope, context)?;
        if is_final && (*group).is_window {
            return Some(());
        }
        (*group).is_window = !is_final;
        let mut value = v8::Local::new(scope, &(*group).value);
        if let Some(function) = &self.result {
            let receiver = v8::null(scope).into();
            value = call(scope, function, receiver, &[value])?;
        }
        set_result(context, scope, value);
        Some(())
    }
}

unsafe fn answer(
    context: *mut ffi::sqlite3_context,
    work: impl FnOnce(&Aggregate, &mut Scope) -> Option<()>,
) {
    let aggregate = registered::<Aggregate>(context);
    let answered = in_scope(|scope| work(&aggregate, scope));
    if answered.flatten().is_none() {
        result_threw(context);
    }
}

unsafe extern "C" fn step(
    context: *mut ffi::sqlite3_context,
    count: c_int,
    values: *mut *mut ffi::sqlite3_value,
) {
    let values = arguments(count, values);
    answer(context, |aggregate, scope| {
        aggregate.advance(scope, context, &aggregate.step, values)
    });
}

unsafe extern "C" fn inverse(
    context: *mut ffi::sqlite3_context,
    count: c_int,
    values: *mut *mut ffi::sqlite3_value,
) {
    let values = arguments(count, values);
    answer(context, |aggregate, scope| {
        aggregate.advance(scope, context, aggregate.inverse.as_ref()?, values)
    });
}

unsafe extern "C" fn value(context: *mut ffi::sqlite3_context) {
    answer(context, |aggregate, scope| {
        aggregate.conclude(scope, context, false)
    });
}

unsafe extern "C" fn finish(context: *mut ffi::sqlite3_context) {
    answer(context, |aggregate, scope| {
        aggregate.conclude(scope, context, true)
    });
    drop_group(context);
}

type RowCallback =
    unsafe extern "C" fn(*mut ffi::sqlite3_context, c_int, *mut *mut ffi::sqlite3_value);
type ValueCallback = unsafe extern "C" fn(*mut ffi::sqlite3_context);

pub fn define(database: &Database, request: &Request) -> Result<(), Fault> {
    let values = &request.values;
    let (Some(start), Some(step_function)) = (values.get(0), values.function(1)) else {
        return Err(Fault::state("a function is missing"));
    };
    let aggregate = Aggregate {
        start,
        step: step_function,
        inverse: values.function(2),
        result: values.function(3),
        big_ints: flag(request, "useBigIntArguments"),
        depth: database.depth.clone(),
    };
    let is_window = aggregate.inverse.is_some();
    let name = c_text(text(request, "name"));
    // SAFETY: as in `define_function`.
    let code = unsafe {
        ffi::sqlite3_create_window_function(
            database.handle(),
            name.as_ptr(),
            request["count"].as_i64().unwrap_or(-1) as c_int,
            text_flags(request),
            Rc::into_raw(Rc::new(aggregate)) as *mut c_void,
            Some(step),
            Some(finish),
            is_window.then_some(value as ValueCallback),
            is_window.then_some(inverse as RowCallback),
            Some(unregister::<Aggregate>),
        )
    };
    database.check(code)
}
