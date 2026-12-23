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
