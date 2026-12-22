//! os.getPriority / setPriority, process.threadCpuUsage, availableMemory and constrainedMemory.

fn errno_name(errno: i32) -> &'static str {
    match errno {
        libc::ESRCH => "ESRCH",
        libc::EPERM => "EPERM",
        libc::EACCES => "EACCES",
        libc::EINVAL => "EINVAL",
        _ => "UNKNOWN",
    }
}

fn last_errno() -> i32 {
    std::io::Error::last_os_error().raw_os_error().unwrap_or(0)
}

/// -1 is a priority too: only errno, cleared first, tells a failure.
fn read_priority(pid: i32) -> Result<i32, i32> {
    // SAFETY: errno is this thread's own; getpriority takes any numbers.
    let priority = unsafe {
        #[cfg(target_os = "linux")]
        let errno = libc::__errno_location();
        #[cfg(not(target_os = "linux"))]
        let errno = libc::__error();
        *errno = 0;
        libc::getpriority(libc::PRIO_PROCESS, pid as libc::id_t)
    };
    match last_errno() {
        0 => Ok(priority),
        errno => Err(errno),
    }
}

fn write_priority(pid: i32, priority: i32) -> Result<i32, i32> {
    // SAFETY: setpriority takes any numbers and reports a bad one.
    let status = unsafe { libc::setpriority(libc::PRIO_PROCESS, pid as libc::id_t, priority) };
    if status == 0 {
        Ok(0)
    } else {
        Err(last_errno())
    }
}

/// native __ttPriority(pid[, priority]): the priority, 0 once it is set, or [code, errno].
fn native_priority(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let pid = args.get(0).int32_value(scope).unwrap_or(0);
    let result = match args.get(1).is_undefined() {
        true => read_priority(pid),
        false => write_priority(pid, args.get(1).int32_value(scope).unwrap_or(0)),
    };
    match result {
        Ok(value) => rv.set_int32(value),
        Err(errno) => {
            let code = v8::String::new(scope, errno_name(errno)).unwrap();
            let errno = v8::Integer::new(scope, errno);
            rv.set(v8::Array::new_with_elements(scope, &[code.into(), errno.into()]).into());
        }
    }
}

fn set_pair(scope: &mut v8::PinScope, rv: &mut v8::ReturnValue, pair: [f64; 2]) {
    let pair = pair.map(|value| v8::Number::new(scope, value).into());
    rv.set(v8::Array::new_with_elements(scope, &pair).into());
}

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use serde_json::{json, Value};

    fn micros(time: libc::timeval) -> f64 {
        time.tv_sec as f64 * 1e6 + time.tv_usec as f64
    }

    fn c_text(text: &[libc::c_char]) -> String {
        let bytes: Vec<u8> = text.iter().map(|byte| *byte as u8).collect();
        let end = bytes.iter().position(|byte| *byte == 0);
        String::from_utf8_lossy(&bytes[..end.unwrap_or(bytes.len())]).into_owned()
    }

    fn system() -> Value {
        // SAFETY: utsname is plain character arrays, filled by the call.
        let names = unsafe {
            let mut names: libc::utsname = std::mem::zeroed();
            libc::uname(&mut names);
            names
        };
        json!({
            "release": c_text(&names.release),
            "version": c_text(&names.version),
            "hostname": c_text(&names.nodename),
        })
    }

    /// A field of the user's password entry; null when the entry has none.
    fn entry_text(text: *const libc::c_char) -> Value {
        if text.is_null() {
            return Value::Null;
        }
        // SAFETY: a password entry's fields are C strings in the caller's live buffer.
        let text = unsafe { std::ffi::CStr::from_ptr(text) };
        Value::from(text.to_string_lossy())
    }

    fn user() -> Value {
        let mut buffer = vec![0; 16384];
        // SAFETY: the entry points into `buffer`, which outlives its uses below.
        unsafe {
            let (uid, gid) = (libc::geteuid(), libc::getegid());
            let mut entry: libc::passwd = std::mem::zeroed();
            let mut found = std::ptr::null_mut();
            libc::getpwuid_r(
                uid,
                &mut entry,
                buffer.as_mut_ptr(),
                buffer.len(),
                &mut found,
            );
            if found.is_null() {
                return json!({"uid":uid,"gid":gid,"username":uid.to_string(),"homedir":"/","shell":null});
            }
            json!({
                "uid": entry.pw_uid,
                "gid": entry.pw_gid,
                "username": entry_text(entry.pw_name),
                "homedir": entry_text(entry.pw_dir),
                "shell": entry_text(entry.pw_shell),
            })
        }
    }

    fn load() -> Value {
        let memory = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
        let uptime = std::fs::read_to_string("/proc/uptime").unwrap_or_default();
        let mut averages = [0.0; 3];
        // SAFETY: the call writes at most the three numbers it is told of.
        unsafe { libc::getloadavg(averages.as_mut_ptr(), 3) };
        json!({
            "uptime": uptime.split(' ').next().and_then(|text| text.parse::<f64>().ok()),
            "loadavg": averages,
            "totalmem": meminfo(&memory, "MemTotal"),
            "freemem": meminfo(&memory, "MemAvailable"),
            "availableParallelism": std::thread::available_parallelism().map_or(1, |count| count.get()),
        })
    }

    /// os.cpus() from the texts of /proc/cpuinfo and /proc/stat, whose ticks are 10 ms.
    pub fn cpus(info: &str, stat: &str) -> Value {
        let named = |name: &'static str| {
            info.lines()
                .filter_map(move |line| line.strip_prefix(name)?.split_once(": "))
                .map(|(_, value)| value.trim().to_owned())
        };
        let mut models = named("model name");
        let mut speeds = named("cpu MHz");
        let ticks = stat.lines().filter(|line| {
            let digit = line
                .strip_prefix("cpu")
                .and_then(|rest| rest.chars().next());
            digit.is_some_and(|first| first.is_ascii_digit())
        });
        let processors = ticks.map(|line| {
            let times: Vec<u64> = line
                .split_whitespace()
                .skip(1)
                .map(|text| text.parse::<u64>().unwrap_or(0) * 10)
                .collect();
            let time = |index: usize| times.get(index).copied().unwrap_or(0);
            let speed = speeds.next().and_then(|text| text.parse::<f64>().ok());
            json!({
                "model": models.next().unwrap_or_else(|| "unknown".into()),
                "speed": speed.unwrap_or(0.0) as u64,
                "times": {"user":time(0),"nice":time(1),"sys":time(2),"idle":time(3),"irq":time(5)},
            })
        });
        processors.collect()
    }

    /// native __ttOsFacts(kind): the `system`, `user`, `load` or `cpus` part of `node:os`, as JSON
    pub fn native_os_facts(
        scope: &mut v8::PinScope,
        args: v8::FunctionCallbackArguments,
        mut rv: v8::ReturnValue,
    ) {
        let read = |path: &str| std::fs::read_to_string(path).unwrap_or_default();
        let facts = match args.get(0).to_rust_string_lossy(scope).as_str() {
            "system" => system(),
            "user" => user(),
            "load" => load(),
            _ => cpus(&read("/proc/cpuinfo"), &read("/proc/stat")),
        };
        if let Some(text) = v8::String::new(scope, &facts.to_string()) {
            rv.set(text.into());
        }
    }

    /// native __ttThreadCpuUsage(): [user, system] of this thread, in microseconds
    pub fn native_thread_cpu(
        scope: &mut v8::PinScope,
        _args: v8::FunctionCallbackArguments,
        mut rv: v8::ReturnValue,
    ) {
        // SAFETY: rusage is plain numbers, filled by the call.
        let usage = unsafe {
            let mut usage: libc::rusage = std::mem::zeroed();
            libc::getrusage(libc::RUSAGE_THREAD, &mut usage);
            usage
        };
        set_pair(
            scope,
            &mut rv,
            [micros(usage.ru_utime), micros(usage.ru_stime)],
        );
    }

    /// A `Name:   123 kB` line of /proc/meminfo, in bytes.
    pub fn meminfo(text: &str, name: &str) -> f64 {
        let line = text.lines().find_map(|line| line.strip_prefix(name));
        let kilobytes = line.and_then(|rest| rest.split_whitespace().nth(1)?.parse::<f64>().ok());
        kilobytes.unwrap_or(0.0) * 1024.0
    }

    /// The number in a file of this process's cgroup (version 2); `max` is no limit.
    fn cgroup(name: &str) -> Option<f64> {
        let groups = std::fs::read_to_string("/proc/self/cgroup").ok()?;
        let group = groups.lines().find_map(|line| line.strip_prefix("0::"))?;
        let text = std::fs::read_to_string(format!("/sys/fs/cgroup{group}/{name}")).ok()?;
        match text.trim() {
            "max" => Some(u64::MAX as f64),
            number => number.parse().ok(),
        }
    }

    /// As libuv: the limit is the lower of memory.max and memory.high, 0 when it is not known,
    /// and what is available is the rest of a limit that is lower than the machine's memory.
    pub fn available(limit: f64, used: f64, total: f64, free: f64) -> f64 {
        if limit == 0.0 || limit > total {
            return free;
        }
        (limit - used).max(0.0)
    }

    /// native __ttMemory(): [available, constrained] in bytes
    pub fn native_memory(
        scope: &mut v8::PinScope,
        _args: v8::FunctionCallbackArguments,
        mut rv: v8::ReturnValue,
    ) {
        let text = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
        let limits = [cgroup("memory.max"), cgroup("memory.high")];
        let limit = limits.into_iter().flatten().reduce(f64::min).unwrap_or(0.0);
        let used = cgroup("memory.current").unwrap_or(0.0);
        let [total, free] = ["MemTotal", "MemAvailable"].map(|name| meminfo(&text, name));
        set_pair(scope, &mut rv, [available(limit, used, total, free), limit]);
    }
}

pub fn install(scope: &mut v8::PinScope, global: v8::Local<v8::Object>) {
    crate::runner::bind_fn(scope, global, "__ttPriority", native_priority);
    #[cfg(target_os = "linux")]
    {
        crate::runner::bind_fn(
            scope,
            global,
            "__ttThreadCpuUsage",
            linux::native_thread_cpu,
        );
        crate::runner::bind_fn(scope, global, "__ttMemory", linux::native_memory);
        crate::runner::bind_fn(scope, global, "__ttOsFacts", linux::native_os_facts);
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::linux::{available, cpus, meminfo};

    #[test]
    fn a_limit_below_the_machines_memory_leaves_its_unused_part() {
        assert_eq!(available(0.0, 5.0, 100.0, 40.0), 40.0);
        assert_eq!(available(200.0, 5.0, 100.0, 40.0), 40.0);
        assert_eq!(available(50.0, 20.0, 100.0, 40.0), 30.0);
        assert_eq!(available(50.0, 60.0, 100.0, 40.0), 0.0);
    }

    #[test]
    fn each_processor_line_of_proc_is_one_cpu() {
        let info = "processor\t: 0\nmodel name\t: Some CPU\ncpu MHz\t\t: 2400.7\n";
        let stat = "cpu  9 9 9 9 9 9\ncpu0 1 2 3 4 5 6 7\ncpu1 1 1 1 1\nintr 5\n";
        let cpus = cpus(info, stat);
        assert_eq!(cpus.as_array().unwrap().len(), 2);
        let times = serde_json::json!({"user":10,"nice":20,"sys":30,"idle":40,"irq":60});
        assert_eq!(cpus[0]["model"], "Some CPU");
        assert_eq!(cpus[0]["speed"], 2400);
        assert_eq!(cpus[0]["times"], times);
        assert_eq!(cpus[1]["model"], "unknown");
        assert_eq!(cpus[1]["times"]["irq"], 0);
    }

    #[test]
    fn meminfo_lines_are_read_in_bytes() {
        let text = "MemTotal:       2 kB\nMemFree:  1 kB\n";
        assert_eq!(meminfo(text, "MemTotal"), 2048.0);
        assert_eq!(meminfo(text, "Missing"), 0.0);
    }
}
