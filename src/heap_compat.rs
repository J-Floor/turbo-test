//! `node:v8`'s heap numbers and the collection that `--expose-gc` gives a program.

/// `__ttHeapStatistics()`: the values in the order of [`NAMES`] in runtime_backend.js.
pub(crate) fn native_heap_statistics(
    scope: &mut v8::PinScope,
    _: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let heap = scope.get_heap_statistics();
    let values = [
        heap.total_heap_size(),
        heap.total_heap_size_executable(),
        heap.total_physical_size(),
        heap.total_available_size(),
        heap.used_heap_size(),
        heap.heap_size_limit(),
        heap.malloced_memory(),
        heap.peak_malloced_memory(),
        usize::from(heap.does_zap_garbage()),
        heap.number_of_native_contexts(),
        heap.number_of_detached_contexts(),
        heap.total_global_handles_size(),
        heap.used_global_handles_size(),
        heap.external_memory(),
    ];
    let values: Vec<v8::Local<v8::Value>> = values
        .iter()
        .map(|&value| v8::Number::new(scope, value as f64).into())
        .collect();
    rv.set(v8::Array::new_with_elements(scope, &values).into());
}

/// `__ttCollectGarbage()`: a full collection, as V8's own `gc()` does.
pub(crate) fn native_collect_garbage(
    scope: &mut v8::PinScope,
    _: v8::FunctionCallbackArguments,
    _: v8::ReturnValue,
) {
    scope.low_memory_notification();
}

/// `__ttHeapFacts(name, value)`: the size of the compiled code, the spaces of the heap as JSON, the version of the code cache,
/// whether a string has one byte per character, or a snapshot of the heap.
pub(crate) fn native_heap_facts(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    match args.get(0).to_rust_string_lossy(scope).as_str() {
        "code" => rv.set(code_sizes(scope).into()),
        "spaces" => {
            let spaces = heap_spaces(scope).to_string();
            rv.set(v8::String::new(scope, &spaces).unwrap().into());
        }
        "version" => rv.set_uint32(v8::script_compiler::cached_data_version_tag()),
        "one byte" => {
            let text = v8::Local::<v8::String>::try_from(args.get(1));
            rv.set_bool(text.is_ok_and(|text| text.is_onebyte()));
        }
        "write snapshot" => {
            let path = args.get(1).to_rust_string_lossy(scope);
            if let Err(error) = write_snapshot(scope, &path) {
                crate::node_compat::throw_error(scope, &error.to_string());
            }
        }
        _ => {
            let mut data = Vec::new();
            snapshot(scope, |chunk| {
                data.extend_from_slice(chunk);
                true
            });
            crate::node_compat::return_bytes(scope, &mut rv, data);
        }
    }
}

fn heap_spaces(scope: &mut v8::PinScope) -> serde_json::Value {
    let count = scope.number_of_heap_spaces();
    let spaces = (0..count).filter_map(|index| scope.get_heap_space_statistics(index));
    let spaces = spaces.map(|space| {
        serde_json::json!({
            "space_name": space.space_name().to_string_lossy(),
            "space_size": space.space_size(),
            "space_used_size": space.space_used_size(),
            "space_available_size": space.space_available_size(),
            "physical_space_size": space.physical_space_size(),
        })
    });
    spaces.collect::<Vec<_>>().into()
}

fn code_sizes<'s>(scope: &mut v8::PinScope<'s, '_>) -> v8::Local<'s, v8::Array> {
    let sizes = scope.get_heap_code_and_metadata_statistics();
    let sizes = sizes.map_or([0; 4], |code| {
        [
            code.code_and_metadata_size(),
            code.bytecode_and_metadata_size(),
            code.external_script_source_size(),
            code.cpu_profiler_metadata_size(),
        ]
    });
    let sizes = sizes.map(|size| v8::Number::new(scope, size as f64).into());
    v8::Array::new_with_elements(scope, &sizes)
}

fn snapshot(scope: &mut v8::PinScope, take: impl FnMut(&[u8]) -> bool) {
    scope.take_heap_snapshot(take);
}

fn write_snapshot(scope: &mut v8::PinScope, path: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut file = std::io::BufWriter::new(std::fs::File::create(path)?);
    let mut result = Ok(());
    snapshot(scope, |chunk| {
        result = file.write_all(chunk);
        result.is_ok()
    });
    result.and_then(|()| file.flush())
}
