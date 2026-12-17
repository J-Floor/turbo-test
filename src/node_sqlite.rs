//! Native `node:sqlite` (`DatabaseSync` / `StatementSync`) backed by bundled SQLite (`rusqlite`).
//! Connections live in a thread-local table (one worker thread per V8 isolate) and are dropped on
//! `close()` or when the isolate exits (`reset()`).

use rusqlite::{
    types::{Value as SqlValue, ValueRef},
    Connection, OpenFlags, Statement,
};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::time::Duration;

thread_local! {
    static DBS: RefCell<HashMap<u32, Connection>> = RefCell::new(HashMap::new());
    static NEXT_ID: Cell<u32> = const { Cell::new(1) };
}

pub fn reset() {
    DBS.with(|dbs| dbs.borrow_mut().clear());
}

fn throw_error(scope: &mut v8::PinScope, message: &str, code: Option<&str>, is_type: bool) {
    let text = v8::String::new(scope, message).unwrap();
    let err = if is_type {
        v8::Exception::type_error(scope, text)
    } else {
        v8::Exception::error(scope, text)
    };
    if let Some(code_str) = code {
        if let Some(obj) = err.to_object(scope) {
            let k = v8::String::new(scope, "code").unwrap();
            let v = v8::String::new(scope, code_str).unwrap();
            obj.set(scope, k.into(), v.into());
        }
    }
    scope.throw_exception(err);
}

fn throw_sqlite_err(scope: &mut v8::PinScope, err: rusqlite::Error) {
    let message = err.to_string();
    throw_error(scope, &message, Some("ERR_SQLITE_ERROR"), false);
}

fn with_db<T>(
    scope: &mut v8::PinScope,
    id: u32,
    f: impl FnOnce(&mut Connection, &mut v8::PinScope) -> Option<T>,
) -> Option<T> {
    DBS.with(|cell| {
        let mut map = cell.borrow_mut();
        let Some(conn) = map.get_mut(&id) else {
            throw_error(
                scope,
                "database is not open",
                Some("ERR_INVALID_STATE"),
                false,
            );
            return None;
        };
        f(conn, scope)
    })
}

fn open_connection(
    location: &str,
    read_only: bool,
    enable_fk: bool,
    timeout_ms: u64,
) -> Result<Connection, rusqlite::Error> {
    let conn = if location == ":memory:" {
        Connection::open_in_memory()?
    } else {
        let flags = if read_only {
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX
        } else {
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NO_MUTEX
        };
        Connection::open_with_flags(location, flags)?
    };
    if timeout_ms > 0 {
        conn.busy_timeout(Duration::from_millis(timeout_ms))?;
    }
    conn.execute_batch(if enable_fk {
        "PRAGMA foreign_keys = ON;"
    } else {
        "PRAGMA foreign_keys = OFF;"
    })?;
    Ok(conn)
}

fn native_open(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let location = args.get(0).to_rust_string_lossy(scope);
    let read_only = args.get(1).boolean_value(scope);
    let enable_fk = args.get(2).boolean_value(scope);
    let timeout_ms = args.get(3).integer_value(scope).unwrap_or(0).max(0) as u64;
    match open_connection(&location, read_only, enable_fk, timeout_ms) {
        Ok(conn) => {
            let id = NEXT_ID.with(|n| {
                let id = n.get();
                n.set(id.wrapping_add(1).max(1));
                id
            });
            DBS.with(|dbs| dbs.borrow_mut().insert(id, conn));
            rv.set(v8::Number::new(scope, id as f64).into());
        }
        Err(err) => throw_sqlite_err(scope, err),
    }
}

fn native_close(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    _rv: v8::ReturnValue,
) {
    let id = args.get(0).uint32_value(scope).unwrap_or(0);
    let removed = DBS.with(|dbs| dbs.borrow_mut().remove(&id));
    if removed.is_none() {
        throw_error(
            scope,
            "database is not open",
            Some("ERR_INVALID_STATE"),
            false,
        );
    }
}

fn native_is_transaction(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let id = args.get(0).uint32_value(scope).unwrap_or(0);
    let in_tx = DBS.with(|dbs| {
        dbs.borrow()
            .get(&id)
            .is_some_and(|conn| !conn.is_autocommit())
    });
    rv.set(v8::Boolean::new(scope, in_tx).into());
}

fn native_exec(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    _rv: v8::ReturnValue,
) {
    let id = args.get(0).uint32_value(scope).unwrap_or(0);
    let sql = args.get(1).to_rust_string_lossy(scope);
    with_db(scope, id, |conn, scope| {
        if let Err(err) = conn.execute_batch(&sql) {
            throw_sqlite_err(scope, err);
        }
        Some(())
    });
}

fn native_prepare_check(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    _rv: v8::ReturnValue,
) {
    let id = args.get(0).uint32_value(scope).unwrap_or(0);
    let sql = args.get(1).to_rust_string_lossy(scope);
    with_db(scope, id, |conn, scope| {
        if let Err(err) = conn.prepare_cached(&sql) {
            throw_sqlite_err(scope, err);
        }
        Some(())
    });
}

fn js_to_sql_value(
    scope: &mut v8::PinScope,
    val: v8::Local<v8::Value>,
    param_label: &str,
) -> Option<SqlValue> {
    if val.is_null() {
        return Some(SqlValue::Null);
    }
    if val.is_boolean() {
        return Some(SqlValue::Integer(if val.boolean_value(scope) {
            1
        } else {
            0
        }));
    }
    if val.is_number() {
        let n = val.number_value(scope).unwrap_or(0.0);
        if n.is_finite()
            && n.fract() == 0.0
            && (-9_007_199_254_740_991.0..=9_007_199_254_740_991.0).contains(&n)
        {
            return Some(SqlValue::Integer(n as i64));
        }
        return Some(SqlValue::Real(n));
    }
    if let Ok(bi) = v8::Local::<v8::BigInt>::try_from(val) {
        let (v, lossless) = bi.i64_value();
        if !lossless {
            throw_error(
                scope,
                &format!("BigInt value is too large to bind to SQLite parameter {param_label}."),
                Some("ERR_OUT_OF_RANGE"),
                false,
            );
            return None;
        }
        return Some(SqlValue::Integer(v));
    }
    if val.is_string() {
        return Some(SqlValue::Text(val.to_rust_string_lossy(scope)));
    }
    if let Ok(view) = v8::Local::<v8::ArrayBufferView>::try_from(val) {
        let len = view.byte_length();
        let mut buf = vec![0u8; len];
        if len > 0 {
            view.copy_contents(&mut buf);
        }
        return Some(SqlValue::Blob(buf));
    }
    throw_error(
        scope,
        &format!("Provided value cannot be bound to SQLite parameter {param_label}."),
        Some("ERR_INVALID_ARG_TYPE"),
        true,
    );
    None
}

fn bind_named_param(
    scope: &mut v8::PinScope,
    obj: v8::Local<v8::Object>,
    name: &str,
    allow_bare: bool,
) -> Option<Option<SqlValue>> {
    let exact_key = v8::String::new(scope, name).unwrap();
    if obj.has_own_property(scope, exact_key.into()) == Some(true) {
        let val = obj.get(scope, exact_key.into())?;
        return Some(Some(js_to_sql_value(scope, val, name)?));
    }
    if allow_bare && name.len() > 1 {
        let bare = &name[1..];
        let bare_key = v8::String::new(scope, bare).unwrap();
        if obj.has_own_property(scope, bare_key.into()) == Some(true) {
            let val = obj.get(scope, bare_key.into())?;
            return Some(Some(js_to_sql_value(scope, val, name)?));
        }
    }
    Some(None)
}

fn validate_unknown_named(
    scope: &mut v8::PinScope,
    stmt: &Statement,
    obj: v8::Local<v8::Object>,
    allow_bare: bool,
) -> bool {
    let Some(keys) = obj.get_own_property_names(scope, v8::GetPropertyNamesArgs::default()) else {
        return true;
    };
    let param_count = stmt.parameter_count();
    let mut known: Vec<String> = Vec::with_capacity(param_count * 2);
    for idx in 1..=param_count {
        if let Some(name) = stmt.parameter_name(idx) {
            known.push(name.to_string());
            if allow_bare && name.len() > 1 {
                known.push(name[1..].to_string());
            }
        }
    }
    for i in 0..keys.length() {
        if let Some(k) = keys.get_index(scope, i) {
            let ks = k.to_rust_string_lossy(scope);
            if !known.iter().any(|n| n == &ks) {
                throw_error(
                    scope,
                    &format!("Unknown named parameter '{ks}'"),
                    Some("ERR_INVALID_STATE"),
                    false,
                );
                return false;
            }
        }
    }
    true
}

fn bind_params(
    scope: &mut v8::PinScope,
    stmt: &mut Statement,
    named: Option<v8::Local<v8::Object>>,
    positional: Option<v8::Local<v8::Array>>,
    allow_bare: bool,
    allow_unknown: bool,
) -> Option<()> {
    stmt.clear_bindings();
    if let Some(obj) = named {
        if !allow_unknown && !validate_unknown_named(scope, stmt, obj, allow_bare) {
            return None;
        }
    }
    let param_count = stmt.parameter_count();
    let mut pos_idx: u32 = 0;
    let pos_len = positional.map_or(0, |a| a.length());
    for idx in 1..=param_count {
        let name = stmt.parameter_name(idx).map(str::to_string);
        if let (Some(obj), Some(param_name)) = (named, name.as_deref()) {
            if let Some(sql_val) = bind_named_param(scope, obj, param_name, allow_bare)? {
                if let Err(err) = stmt.raw_bind_parameter(idx, sql_val) {
                    throw_sqlite_err(scope, err);
                    return None;
                }
                continue;
            }
        }
        if let Some(arr) = positional {
            if pos_idx < pos_len {
                let val = arr.get_index(scope, pos_idx)?;
                pos_idx += 1;
                let label = idx.to_string();
                let sql_val = js_to_sql_value(scope, val, &label)?;
                if let Err(err) = stmt.raw_bind_parameter(idx, sql_val) {
                    throw_sqlite_err(scope, err);
                    return None;
                }
            }
        }
    }
    Some(())
}

fn sql_value_to_js<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    val: ValueRef<'_>,
    read_bigints: bool,
) -> v8::Local<'s, v8::Value> {
    match val {
        ValueRef::Null => v8::null(scope).into(),
        ValueRef::Integer(i) => {
            if read_bigints {
                v8::BigInt::new_from_i64(scope, i).into()
            } else {
                v8::Number::new(scope, i as f64).into()
            }
        }
        ValueRef::Real(f) => v8::Number::new(scope, f).into(),
        ValueRef::Text(bytes) => {
            let s = std::str::from_utf8(bytes).unwrap_or("");
            v8::String::new(scope, s).unwrap().into()
        }
        ValueRef::Blob(bytes) => {
            let store = v8::ArrayBuffer::new_backing_store_from_vec(bytes.to_vec()).make_shared();
            let ab = v8::ArrayBuffer::with_backing_store(scope, &store);
            v8::Uint8Array::new(scope, ab, 0, bytes.len())
                .unwrap()
                .into()
        }
    }
}

fn row_to_js<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    row: &rusqlite::Row<'_>,
    col_names: &[String],
    read_bigints: bool,
    return_arrays: bool,
) -> Result<v8::Local<'s, v8::Value>, rusqlite::Error> {
    if return_arrays {
        let arr = v8::Array::new(scope, col_names.len() as i32);
        for (i, _) in col_names.iter().enumerate() {
            let val = sql_value_to_js(scope, row.get_ref(i)?, read_bigints);
            arr.set_index(scope, i as u32, val);
        }
        return Ok(arr.into());
    }
    let null_proto: v8::Local<v8::Value> = v8::null(scope).into();
    let names: Vec<v8::Local<v8::Name>> = col_names
        .iter()
        .map(|n| v8::String::new(scope, n).unwrap().into())
        .collect();
    let mut values: Vec<v8::Local<v8::Value>> = Vec::with_capacity(col_names.len());
    for i in 0..col_names.len() {
        values.push(sql_value_to_js(scope, row.get_ref(i)?, read_bigints));
    }
    let obj = v8::Object::with_prototype_and_properties(scope, null_proto, &names, &values);
    Ok(obj.into())
}

type ExecArgs<'a> = (
    u32,
    String,
    Option<v8::Local<'a, v8::Object>>,
    Option<v8::Local<'a, v8::Array>>,
    bool,
    bool,
    bool,
    bool,
);

fn parse_exec_args<'a>(
    scope: &mut v8::PinScope,
    args: &v8::FunctionCallbackArguments<'a>,
) -> ExecArgs<'a> {
    let id = args.get(0).uint32_value(scope).unwrap_or(0);
    let sql = args.get(1).to_rust_string_lossy(scope);
    let named = (!args.get(2).is_null_or_undefined())
        .then(|| v8::Local::<v8::Object>::try_from(args.get(2)).ok())
        .flatten();
    let positional = (!args.get(3).is_null_or_undefined())
        .then(|| v8::Local::<v8::Array>::try_from(args.get(3)).ok())
        .flatten();
    let allow_bare = args.get(4).boolean_value(scope);
    let allow_unknown = args.get(5).boolean_value(scope);
    let read_bigints = args.get(6).boolean_value(scope);
    let return_arrays = args.get(7).boolean_value(scope);
    (
        id,
        sql,
        named,
        positional,
        allow_bare,
        allow_unknown,
        read_bigints,
        return_arrays,
    )
}

fn native_run(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let (id, sql, named, positional, allow_bare, allow_unknown, read_bigints, _) =
        parse_exec_args(scope, &args);
    with_db(scope, id, |conn, scope| {
        let mut stmt = match conn.prepare_cached(&sql) {
            Ok(s) => s,
            Err(err) => {
                throw_sqlite_err(scope, err);
                return None;
            }
        };
        bind_params(
            scope,
            &mut stmt,
            named,
            positional,
            allow_bare,
            allow_unknown,
        )?;
        let changes = match stmt.raw_execute() {
            Ok(c) => c as i64,
            Err(err) => {
                throw_sqlite_err(scope, err);
                return None;
            }
        };
        drop(stmt);
        let last_id = conn.last_insert_rowid();
        let out = v8::Object::new(scope);
        let k_changes = v8::String::new(scope, "changes").unwrap();
        let k_rowid = v8::String::new(scope, "lastInsertRowid").unwrap();
        let v_changes: v8::Local<v8::Value> = if read_bigints {
            v8::BigInt::new_from_i64(scope, changes).into()
        } else {
            v8::Number::new(scope, changes as f64).into()
        };
        let v_rowid: v8::Local<v8::Value> = if read_bigints {
            v8::BigInt::new_from_i64(scope, last_id).into()
        } else {
            v8::Number::new(scope, last_id as f64).into()
        };
        out.set(scope, k_changes.into(), v_changes);
        out.set(scope, k_rowid.into(), v_rowid);
        rv.set(out.into());
        Some(())
    });
}

fn native_get(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let (id, sql, named, positional, allow_bare, allow_unknown, read_bigints, return_arrays) =
        parse_exec_args(scope, &args);
    with_db(scope, id, |conn, scope| {
        let mut stmt = match conn.prepare_cached(&sql) {
            Ok(s) => s,
            Err(err) => {
                throw_sqlite_err(scope, err);
                return None;
            }
        };
        bind_params(
            scope,
            &mut stmt,
            named,
            positional,
            allow_bare,
            allow_unknown,
        )?;
        let col_names: Vec<String> = stmt
            .column_names()
            .iter()
            .map(|s| (*s).to_string())
            .collect();
        let mut rows = stmt.raw_query();
        match rows.next() {
            Ok(Some(row)) => match row_to_js(scope, row, &col_names, read_bigints, return_arrays) {
                Ok(val) => rv.set(val),
                Err(err) => throw_sqlite_err(scope, err),
            },
            Ok(None) => rv.set(v8::undefined(scope).into()),
            Err(err) => throw_sqlite_err(scope, err),
        }
        Some(())
    });
}

fn native_all(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let (id, sql, named, positional, allow_bare, allow_unknown, read_bigints, return_arrays) =
        parse_exec_args(scope, &args);
    with_db(scope, id, |conn, scope| {
        let mut stmt = match conn.prepare_cached(&sql) {
            Ok(s) => s,
            Err(err) => {
                throw_sqlite_err(scope, err);
                return None;
            }
        };
        bind_params(
            scope,
            &mut stmt,
            named,
            positional,
            allow_bare,
            allow_unknown,
        )?;
        let col_names: Vec<String> = stmt
            .column_names()
            .iter()
            .map(|s| (*s).to_string())
            .collect();
        let mut rows = stmt.raw_query();
        let mut results: Vec<v8::Local<v8::Value>> = Vec::new();
        loop {
            match rows.next() {
                Ok(Some(row)) => {
                    match row_to_js(scope, row, &col_names, read_bigints, return_arrays) {
                        Ok(val) => results.push(val),
                        Err(err) => {
                            throw_sqlite_err(scope, err);
                            return None;
                        }
                    }
                }
                Ok(None) => break,
                Err(err) => {
                    throw_sqlite_err(scope, err);
                    return None;
                }
            }
        }
        let arr = v8::Array::new_with_elements(scope, &results);
        rv.set(arr.into());
        Some(())
    });
}

fn native_columns(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let id = args.get(0).uint32_value(scope).unwrap_or(0);
    let sql = args.get(1).to_rust_string_lossy(scope);
    with_db(scope, id, |conn, scope| {
        let stmt = match conn.prepare_cached(&sql) {
            Ok(s) => s,
            Err(err) => {
                throw_sqlite_err(scope, err);
                return None;
            }
        };
        let cols: Vec<v8::Local<v8::Value>> = stmt
            .column_names()
            .into_iter()
            .map(|name| {
                let obj = v8::Object::new(scope);
                let set_opt = |k: &str, v: Option<&str>| {
                    let ks = v8::String::new(scope, k).unwrap();
                    let vs: v8::Local<v8::Value> = match v {
                        Some(s) => v8::String::new(scope, s).unwrap().into(),
                        None => v8::null(scope).into(),
                    };
                    obj.set(scope, ks.into(), vs);
                };
                set_opt("name", Some(name));
                set_opt("column", None);
                set_opt("database", None);
                set_opt("table", None);
                set_opt("type", None);
                obj.into()
            })
            .collect();
        let arr = v8::Array::new_with_elements(scope, &cols);
        rv.set(arr.into());
        Some(())
    });
}

fn bind(
    scope: &mut v8::PinScope,
    global: v8::Local<v8::Object>,
    name: &str,
    function: impl v8::MapFnTo<v8::FunctionCallback>,
) {
    let template = v8::FunctionTemplate::new(scope, function);
    let value = template.get_function(scope).unwrap();
    let key = v8::String::new(scope, name).unwrap();
    global.set(scope, key.into(), value.into());
}

pub(crate) fn install(scope: &mut v8::PinScope, global: v8::Local<v8::Object>) {
    bind(scope, global, "__ttSqliteOpen", native_open);
    bind(scope, global, "__ttSqliteClose", native_close);
    bind(
        scope,
        global,
        "__ttSqliteIsTransaction",
        native_is_transaction,
    );
    bind(scope, global, "__ttSqliteExec", native_exec);
    bind(
        scope,
        global,
        "__ttSqlitePrepareCheck",
        native_prepare_check,
    );
    bind(scope, global, "__ttSqliteRun", native_run);
    bind(scope, global, "__ttSqliteGet", native_get);
    bind(scope, global, "__ttSqliteAll", native_all);
    bind(scope, global, "__ttSqliteColumns", native_columns);
}
