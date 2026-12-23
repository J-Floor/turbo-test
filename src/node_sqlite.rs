//! The engine behind `node:sqlite` (`DatabaseSync` / `StatementSync`): bundled SQLite through
//! rusqlite's bindings. `node_sqlite.js` speaks to it with one JSON request per call and gets one
//! JSON response (`call`); the V8 binding is `node_sqlite_native.rs`, a prepared statement is
//! `node_sqlite_statement.rs`. Connections live in a thread-local table (one worker thread per V8
//! isolate) until `close()` or `reset()`.
//!
//! SQLite calls JavaScript functions in the middle of a request (`node_sqlite_callbacks.rs`), and
//! those send requests of their own. So no borrow of the tables is held while SQLite runs.
//!
//! Value cells cross the boundary losslessly: JSON `null`, strings and finite numbers are
//! themselves; integers, blobs and non-finite reals are tagged objects (`{"int": "…"}`,
//! `{"blob": "<base64>"}`, `{"real": "…"}`). JavaScript numbers are always sent as `{"real"}`
//! so that no float is rounded by a JSON parser.

use crate::node_sqlite_callbacks as callbacks;
use crate::node_sqlite_statement::Statement;
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{
    config::DbConfig,
    ffi,
    types::{Value, ValueRef},
    Connection, OpenFlags,
};
use serde_json::{json, Value as Json};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ffi::{c_int, CStr, CString};
use std::rc::Rc;
use std::time::Duration;

/// 2^53 - 1: the largest integer a JavaScript number holds exactly.
pub const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

/// The first number of statements at which `sweep` looks for the ones JavaScript has dropped.
const SWEEP_AT: usize = 256;

/// Everything this thread holds open.
struct Registry {
    statements: RefCell<HashMap<u32, Rc<Statement>>>,
    databases: RefCell<HashMap<u32, Rc<Database>>>,
    next_statement: Cell<u32>,
    next_database: Cell<u32>,
    sweep_at: Cell<usize>,
}

/// An open connection. Its statements hold it too, so it closes after the last of them.
pub struct Database {
    connection: Connection,
    id: u32,
    /// How many JavaScript callbacks of this connection are running now.
    pub depth: Rc<Cell<u32>>,
}

impl Database {
    pub fn handle(&self) -> *mut ffi::sqlite3 {
        // SAFETY: the pointer is used only while `self` keeps the connection open.
        unsafe { self.connection.handle() }
    }

    /// The error of a result code that is not `SQLITE_OK`, as SQLite describes it now.
    pub fn check(&self, code: c_int) -> Result<(), Fault> {
        match code {
            ffi::SQLITE_OK => Ok(()),
            _ => Err(self.fault()),
        }
    }

    pub fn fault(&self) -> Fault {
        let handle = self.handle();
        // SAFETY: the connection is open; the message is copied before SQLite is called again.
        let (code, message) = unsafe {
            let message = CStr::from_ptr(ffi::sqlite3_errmsg(handle));
            (
                ffi::sqlite3_extended_errcode(handle),
                message.to_string_lossy().into_owned(),
            )
        };
        Fault::sqlite(code, message)
    }
}

/// One call from JavaScript: the JSON request, and the V8 values that came with it.
pub struct Request {
    body: Json,
    pub values: callbacks::Values,
}

impl std::ops::Deref for Request {
    type Target = Json;

    fn deref(&self) -> &Json {
        &self.body
    }
}

thread_local! {
    static REGISTRY: Registry = Registry {
        statements: RefCell::new(HashMap::new()),
        databases: RefCell::new(HashMap::new()),
        next_statement: Cell::new(1),
        next_database: Cell::new(1),
        sweep_at: Cell::new(SWEEP_AT),
    };
}

/// The next id after `next` that `in_use` does not hold, so a wrapped counter never replaces a
/// live entry.
fn fresh_id(next: &Cell<u32>, in_use: impl Fn(u32) -> bool) -> u32 {
    loop {
        let id = next.get();
        next.set(id.wrapping_add(1).max(1));
        if !in_use(id) {
            return id;
        }
    }
}

/// Close every connection this thread still holds.
pub fn reset() {
    drop_statements(|_| true);
    let databases = REGISTRY.with(|registry| registry.databases.take());
    drop(databases);
}

/// Finalize the statements that `doomed` picks. SQLite can call back while it finalizes, so they
/// leave the table first.
fn drop_statements(doomed: impl Fn(&Statement) -> bool) {
    let dropped: Vec<_> = REGISTRY.with(|registry| {
        let mut statements = registry.statements.borrow_mut();
        statements
            .extract_if(|_, statement| doomed(statement))
            .collect()
    });
    drop(dropped);
}

/// Finalize the statements whose JavaScript object is gone, as Node does when it collects one.
/// Each sweep waits until the table has doubled, so that `prepare` stays cheap.
fn sweep() {
    let count = || REGISTRY.with(|registry| registry.statements.borrow().len());
    if count() < REGISTRY.with(|registry| registry.sweep_at.get()) {
        return;
    }
    drop_statements(Statement::is_abandoned);
    let next = (count() * 2).max(SWEEP_AT);
    REGISTRY.with(|registry| registry.sweep_at.set(next));
}

/// An error as Node throws it: the JavaScript class, its `code` and message, and for a SQLite
/// failure its `errcode` / `errstr`.
#[derive(Debug)]
pub struct Fault {
    class: &'static str,
    pub code: &'static str,
    pub message: String,
    sqlite: Option<(i32, String)>,
}

impl Fault {
    pub fn new(class: &'static str, code: &'static str, message: impl Into<String>) -> Fault {
        Fault {
            class,
            code,
            message: message.into(),
            sqlite: None,
        }
    }

    pub fn state(message: impl Into<String>) -> Fault {
        Fault::new("Error", "ERR_INVALID_STATE", message)
    }

    pub fn sqlite(code: c_int, message: String) -> Fault {
        Fault {
            sqlite: Some((code, error_string(code))),
            ..Fault::new("Error", "ERR_SQLITE_ERROR", message)
        }
    }

    fn to_json(&self) -> Json {
        let mut fault = json!({"type": self.class, "code": self.code, "message": self.message});
        if let Some((errcode, errstr)) = &self.sqlite {
            fault["errcode"] = json!(errcode);
            fault["errstr"] = json!(errstr);
        }
        fault
    }
}

/// `sqlite3_errstr`: the generic text of a result code (Node's `errstr`).
fn error_string(code: i32) -> String {
    // SAFETY: sqlite3_errstr returns a pointer to a static, NUL-terminated string for any code.
    let text = unsafe { CStr::from_ptr(rusqlite::ffi::sqlite3_errstr(code)) };
    text.to_string_lossy().into_owned()
}

impl From<rusqlite::Error> for Fault {
    fn from(error: rusqlite::Error) -> Fault {
        let (code, message) = match &error {
            rusqlite::Error::SqliteFailure(failure, message) => (
                failure.extended_code,
                message.clone().unwrap_or_else(|| error.to_string()),
            ),
            other => (rusqlite::ffi::SQLITE_ERROR, other.to_string()),
        };
        Fault::sqlite(code, message)
    }
}

/// A string for SQLite, which ends at a null character as it does in Node.
pub fn c_text(text: &str) -> CString {
    let end = text.find('\0').unwrap_or(text.len());
    CString::new(&text[..end]).unwrap_or_default()
}

pub fn text<'a>(request: &'a Json, key: &str) -> &'a str {
    request[key].as_str().unwrap_or("")
}

pub fn flag(request: &Json, key: &str) -> bool {
    request[key].as_bool().unwrap_or(false)
}

pub fn items<'a>(request: &'a Json, key: &str) -> &'a [Json] {
    request[key].as_array().map_or(&[], Vec::as_slice)
}

fn not_open() -> Fault {
    Fault::state("database is not open")
}

fn number(request: &Json, key: &str) -> u32 {
    request[key].as_u64().unwrap_or(0) as u32
}

fn database_of(request: &Request) -> Result<Rc<Database>, Fault> {
    let id = number(request, "id");
    let found = REGISTRY.with(|registry| registry.databases.borrow().get(&id).cloned());
    found.ok_or_else(not_open)
}

fn statement_of(request: &Request) -> Result<Rc<Statement>, Fault> {
    let id = number(request, "statement");
    let found = REGISTRY.with(|registry| registry.statements.borrow().get(&id).cloned());
    found.ok_or_else(|| Fault::state("statement has been finalized"))
}

/// The statement, unless it is running: SQLite cannot enter one twice.
fn idle_statement(request: &Request) -> Result<Rc<Statement>, Fault> {
    let statement = statement_of(request)?;
    if statement.is_busy() {
        return Err(Fault::state("statement is already being executed"));
    }
    Ok(statement)
}

fn open_flags(read_only: bool) -> OpenFlags {
    let mode = if read_only {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    } else {
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE
    };
    mode | OpenFlags::SQLITE_OPEN_NO_MUTEX
}

fn configure(database: &Connection, request: &Json) -> Result<(), Fault> {
    // rusqlite waits 5 s on a locked database by default; Node waits only when asked to.
    let timeout = request["timeout"].as_u64().unwrap_or(0);
    database.busy_timeout(Duration::from_millis(timeout))?;
    database.set_db_config(
        DbConfig::SQLITE_DBCONFIG_ENABLE_FKEY,
        flag(request, "foreignKeys"),
    )?;
    let double_quotes = flag(request, "doubleQuotes");
    database.set_db_config(DbConfig::SQLITE_DBCONFIG_DQS_DML, double_quotes)?;
    database.set_db_config(DbConfig::SQLITE_DBCONFIG_DQS_DDL, double_quotes)?;
    database.set_db_config(
        DbConfig::SQLITE_DBCONFIG_DEFENSIVE,
        flag(request, "defensive"),
    )?;
    Ok(())
}

/// rusqlite appends the path to "unable to open database file"; Node reports SQLite's text.
fn open_fault(error: rusqlite::Error, location: &str) -> Fault {
    let mut fault = Fault::from(error);
    let suffix = format!(": {location}");
    if let Some(message) = fault.message.strip_suffix(&suffix).map(str::to_string) {
        fault.message = message;
    }
    fault
}

fn open(request: &Request) -> Result<Json, Fault> {
    let flags = open_flags(flag(request, "readOnly"));
    let location = text(request, "location");
    let connection = Connection::open_with_flags(location, flags)
        .map_err(|error| open_fault(error, location))?;
    configure(&connection, request)?;
    let id = REGISTRY.with(|registry| {
        let mut databases = registry.databases.borrow_mut();
        let id = fresh_id(&registry.next_database, |id| databases.contains_key(&id));
        let database = Database {
            connection,
            id,
            depth: Rc::new(Cell::new(0)),
        };
        databases.insert(id, Rc::new(database));
        id
    });
    Ok(json!(id))
}

fn close(request: &Request) -> Result<Json, Fault> {
    let database = database_of(request)?;
    if database.depth.get() > 0 {
        return Err(Fault::state(
            "database cannot be closed while in a callback",
        ));
    }
    drop_statements(|statement| statement.database.id == database.id);
    REGISTRY.with(|registry| registry.databases.borrow_mut().remove(&database.id));
    Ok(Json::Null)
}

fn exec(request: &Request) -> Result<Json, Fault> {
    let database = database_of(request)?;
    let sql = c_text(text(request, "sql"));
    // SAFETY: the connection is open and `sql` ends with a null character.
    let code = unsafe {
        ffi::sqlite3_exec(
            database.handle(),
            sql.as_ptr(),
            None,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    database.check(code).map(|()| Json::Null)
}

fn defensive(request: &Request) -> Result<Json, Fault> {
    let active = flag(request, "active");
    let database = database_of(request)?;
    let connection = &database.connection;
    connection.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, active)?;
    Ok(Json::Null)
}

fn prepare(request: &Request) -> Result<Json, Fault> {
    let database = database_of(request)?;
    let owner = request.values.owner.clone();
    let statement = Statement::prepare(database, text(request, "sql"), owner)?;
    sweep();
    let id = REGISTRY.with(|registry| {
        let mut statements = registry.statements.borrow_mut();
        let id = fresh_id(&registry.next_statement, |id| statements.contains_key(&id));
        statements.insert(id, Rc::new(statement));
        id
    });
    Ok(json!(id))
}

/// `close()` of a statement.
fn finalize(request: &Request) -> Result<Json, Fault> {
    let statement = idle_statement(request)?;
    let id = number(request, "statement");
    REGISTRY.with(|registry| registry.statements.borrow_mut().remove(&id));
    drop(statement);
    Ok(Json::Null)
}

fn in_transaction(request: &Request) -> Result<Json, Fault> {
    Ok(json!(!database_of(request)?.connection.is_autocommit()))
}

fn define_function(request: &Request) -> Result<Json, Fault> {
    callbacks::define_function(&*database_of(request)?, request)?;
    Ok(Json::Null)
}

fn columns(request: &Request) -> Result<Json, Fault> {
    Ok(statement_of(request)?.columns())
}

fn source_sql(request: &Request) -> Result<Json, Fault> {
    Ok(json!(statement_of(request)?.source_sql()))
}

fn expanded_sql(request: &Request) -> Result<Json, Fault> {
    Ok(json!(statement_of(request)?.expanded_sql()))
}

fn unbindable(index: usize) -> Fault {
    Fault::new(
        "TypeError",
        "ERR_INVALID_ARG_TYPE",
        format!("Provided value cannot be bound to SQLite parameter {index}."),
    )
}

fn parse_integer(digits: &str) -> Result<Value, Fault> {
    digits.parse::<i64>().map(Value::Integer).map_err(|_| {
        Fault::new(
            "TypeError",
            "ERR_INVALID_ARG_VALUE",
            "BigInt value is too large to bind.",
        )
    })
}

/// The SQLite value for one encoded JavaScript argument, bound to parameter `index`.
pub fn to_value(cell: &Json, index: usize) -> Result<Value, Fault> {
    let tagged = cell.as_object().and_then(|object| object.iter().next());
    match (cell, tagged) {
        (Json::Null, _) => Ok(Value::Null),
        (Json::String(string), _) => Ok(Value::Text(string.clone())),
        (_, Some((tag, digits))) => tagged_value(tag, digits.as_str().unwrap_or(""), index),
        _ => Err(unbindable(index)),
    }
}

fn tagged_value(tag: &str, digits: &str, index: usize) -> Result<Value, Fault> {
    match tag {
        "int" => parse_integer(digits),
        "real" => digits
            .parse::<f64>()
            .map(Value::Real)
            .map_err(|_| unbindable(index)),
        "blob" => STANDARD
            .decode(digits)
            .map(Value::Blob)
            .map_err(|_| unbindable(index)),
        _ => Err(unbindable(index)),
    }
}

pub fn out_of_range(value: i64) -> Fault {
    Fault::new(
        "RangeError",
        "ERR_OUT_OF_RANGE",
        format!("Value is too large to be represented as a JavaScript number: {value}"),
    )
}

fn integer_cell(value: i64, big_ints: bool) -> Result<Json, Fault> {
    if big_ints {
        return Ok(json!({"int": value.to_string()}));
    }
    if value.unsigned_abs() > MAX_SAFE_INTEGER {
        return Err(out_of_range(value));
    }
    Ok(json!(value))
}

fn real_cell(value: f64) -> Json {
    match serde_json::Number::from_f64(value) {
        Some(number) => Json::Number(number),
        None if value > 0.0 => json!({"real": "Infinity"}),
        None => json!({"real": "-Infinity"}),
    }
}

pub fn cell(value: ValueRef<'_>, big_ints: bool) -> Result<Json, Fault> {
    match value {
        ValueRef::Null => Ok(Json::Null),
        ValueRef::Integer(integer) => integer_cell(integer, big_ints),
        ValueRef::Real(real) => Ok(real_cell(real)),
        ValueRef::Text(bytes) => Ok(json!(String::from_utf8_lossy(bytes))),
        ValueRef::Blob(bytes) => Ok(json!({"blob": STANDARD.encode(bytes)})),
    }
}

/// `run`, `get` and `all`: bind, step, and report the rows, or the connection's counters.
fn query(request: &Request) -> Result<Json, Fault> {
    let statement = idle_statement(request)?;
    statement.restart(request)?;
    let _busy = statement.occupy();
    let big_ints = flag(request, "bigints");
    match text(request, "op") {
        "run" => statement.run(),
        "get" => statement.first_row(big_ints),
        _ => statement.every_row(big_ints),
    }
}

/// `iterate`: bind the statement and leave it unstepped. Its iterators know by the generation
/// whether they are still the last one.
fn iterate(request: &Request) -> Result<Json, Fault> {
    let statement = idle_statement(request)?;
    statement.restart(request)?;
    Ok(json!(statement.generation()))
}

/// `next`: one more row, or `{"done": true}`.
fn next(request: &Request) -> Result<Json, Fault> {
    let statement = idle_statement(request)?;
    if number(request, "generation") != statement.generation() {
        return Err(Fault::state("iterator was invalidated"));
    }
    let _busy = statement.occupy();
    statement.next_row(flag(request, "bigints"))
}

/// `finish`: `return()` of an iterator.
fn finish(request: &Request) -> Result<Json, Fault> {
    idle_statement(request)?.reset();
    Ok(Json::Null)
}

type Operation = fn(&Request) -> Result<Json, Fault>;

const OPERATIONS: &[(&str, Operation)] = &[
    ("open", open),
    ("close", close),
    ("exec", exec),
    ("prepare", prepare),
    ("finalize", finalize),
    ("function", define_function),
    ("transaction", in_transaction),
    ("defensive", defensive),
    ("columns", columns),
    ("source", source_sql),
    ("expanded", expanded_sql),
    ("run", query),
    ("get", query),
    ("all", query),
    ("iterate", iterate),
    ("next", next),
    ("finish", finish),
];

fn dispatch(request: &Request) -> Result<Json, Fault> {
    let operation = text(request, "op");
    match OPERATIONS.iter().find(|(name, _)| *name == operation) {
        Some((_, handler)) => handler(request),
        None => Err(Fault::state(format!(
            "unknown sqlite operation '{operation}'"
        ))),
    }
}

/// One request in, one response out: `{"ok": …}` or `{"error": {type, code, message, …}}`.
pub fn call(request: &str, values: callbacks::Values) -> String {
    let outcome = serde_json::from_str::<Json>(request)
        .map_err(|error| Fault::state(error.to_string()))
        .and_then(|body| dispatch(&Request { body, values }));
    match outcome {
        Ok(value) => json!({"ok": value}),
        Err(fault) => json!({"error": fault.to_json()}),
    }
    .to_string()
}

#[cfg(test)]
#[path = "node_sqlite_tests.rs"]
mod tests;
