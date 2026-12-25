//! Physically separate shared startup code from backend-only JS implementations.
fn expand(source: &str, fragments: &[(&str, &str)]) -> String {
    let mut output = String::with_capacity(source.len());
    let mut rest = source;
    while let Some(start) = rest.find("/* __TT_") {
        output.push_str(&rest[..start]);
        rest = &rest[start..];
        let Some(end) = rest.find(" */") else {
            break;
        };
        let end = end + 3;
        let replacement = fragments.iter().find(|(marker, _)| *marker == &rest[..end]);
        output.push_str(replacement.map_or(&rest[..end], |(_, source)| *source));
        rest = &rest[end..];
    }
    output.push_str(rest);
    ascii(output)
}

/// One character beyond Latin-1 makes V8 keep a whole source in two bytes per character, in
/// every context. As an escape it means the same in every place where the sources have one:
/// texts, templates, regular expressions and comments.
fn ascii(source: String) -> String {
    if source.is_ascii() {
        return source;
    }
    let mut output = String::with_capacity(source.len());
    for letter in source.chars() {
        match letter.is_ascii() {
            true => output.push(letter),
            false => {
                let units = letter.encode_utf16(&mut [0; 2]).to_vec();
                output.extend(units.iter().map(|unit| format!("\\u{unit:04x}")));
            }
        }
    }
    output
}

pub(crate) fn shared_runtime_source() -> String {
    let buffer_limits = format!(
        "MAX_LENGTH: {}, MAX_STRING_LENGTH: {}",
        v8::Uint8Array::MAX_LENGTH,
        v8::String::MAX_LENGTH
    );
    expand(
        include_str!("runtime.js"),
        &[
            ("/* __TT_NODE_BUFFER_LIMITS__ */", &buffer_limits),
            (
                "/* __TT_PLUGIN_MOCKS__ */",
                include_str!("plugin_mocks_runtime.js"),
            ),
            (
                "/* __TT_PLUGIN_FRAMEWORK_CAPTURE__ */",
                include_str!("plugin_framework_capture.js"),
            ),
            (
                "/* __TT_PLUGIN_MATCHER_INSTALL__ */",
                include_str!("plugin_matcher_install.js"),
            ),
            (
                "/* __TT_PLUGIN_MATCHER_EXPECT__ */",
                include_str!("plugin_matcher_expect.js"),
            ),
            (
                "/* __TT_NODE_FETCH_HEADERS__ */",
                include_str!("node_fetch_headers.js"),
            ),
            (
                "/* __TT_NODE_FETCH_BODY__ */",
                include_str!("node_fetch_body.js"),
            ),
            ("/* __TT_NODE_FETCH__ */", include_str!("node_fetch.js")),
            (
                "/* __TT_NODE_FORMDATA__ */",
                include_str!("node_formdata.js"),
            ),
            ("/* __TT_NODE_JSON__ */", include_str!("node_json.js")),
            (
                "/* __TT_NODE_INSPECT_KINDS__ */",
                include_str!("node_inspect_kinds.js"),
            ),
            (
                "/* __TT_NODE_DEEP_EQUAL__ */",
                include_str!("node_deep_equal.js"),
            ),
            ("/* __TT_VITE_RUNNER__ */", include_str!("vite_runner.js")),
            (
                "/* __TT_ENV_PROFILES__ */",
                include_str!("runtime_env_profiles.js"),
            ),
            (
                "/* __TT_NODE_PARSE_ARGS__ */",
                include_str!("node_parse_args.js"),
            ),
            (
                "/* __TT_NODE_STYLE_TEXT__ */",
                include_str!("node_style_text.js"),
            ),
            ("/* __TT_VITEST_V5__ */", include_str!("vitest_v5.js")),
            (
                "/* __TT_PLUGIN_SNAPSHOT_SERIALIZERS__ */",
                include_str!("plugin_snapshot_serializers.js"),
            ),
            ("/* __TT_VITEST_BENCH__ */", include_str!("vitest_bench.js")),
            (
                "/* __TT_VITEST_FIXTURES__ */",
                include_str!("vitest_fixtures.js"),
            ),
            (
                "/* __TT_RUNTIME_SHARED_SLOTS__ */",
                include_str!("runtime_shared_slots.js"),
            ),
            (
                "/* __TT_NODE_BUFFER_BYTE_LENGTH__ */",
                include_str!("node_buffer_byte_length.js"),
            ),
            (
                "/* __TT_NODE_BUFFER_OPS__ */",
                include_str!("node_buffer_ops.js"),
            ),
            (
                "/* __TT_NODE_BUFFER_CLASS__ */",
                include_str!("node_buffer_class.js"),
            ),
            (
                "/* __TT_NODE_PORTS__ */",
                include_str!("node_message_ports.js"),
            ),
            (
                "/* __TT_NODE_WEBCRYPTO_KEYS__ */",
                include_str!("node_webcrypto_keys.js"),
            ),
            (
                "/* __TT_NODE_CRYPTO_HASHES__ */",
                include_str!("node_crypto_hashes.js"),
            ),
            ("/* __TT_NODE_RANDOM__ */", include_str!("node_random.js")),
            (
                "/* __TT_NODE_UNHANDLED__ */",
                include_str!("node_unhandled.js"),
            ),
            (
                "/* __TT_NODE_WARNINGS__ */",
                include_str!("node_warnings.js"),
            ),
            (
                "/* __TT_NODE_PROCESS_USAGE__ */",
                include_str!("node_process_usage.js"),
            ),
            (
                "/* __TT_NODE_PROCESS_IDS__ */",
                include_str!("node_process_ids.js"),
            ),
            ("/* __TT_NODE_FS_WALK__ */", include_str!("node_fs_walk.js")),
            (
                "/* __TT_NODE_FS_WATCH__ */",
                include_str!("node_fs_watch.js"),
            ),
            (
                "/* __TT_NODE_FS_HANDLES__ */",
                concat!(
                    include_str!("node_fs_waits.js"),
                    include_str!("node_fs_handles.js")
                ),
            ),
            ("/* __TT_NODE_FS_DIR__ */", include_str!("node_fs_dir.js")),
            ("/* __TT_NODE_FS_MORE__ */", include_str!("node_fs_more.js")),
            (
                "/* __TT_NODE_FS_ABORT__ */",
                include_str!("node_fs_abort.js"),
            ),
            (
                "/* __TT_NODE_FS_CALLBACKS__ */",
                include_str!("node_fs_callbacks.js"),
            ),
            ("/* __TT_NODE_STREAMS__ */", include_str!("node_streams.js")),
            (
                "/* __TT_NODE_URL_RESOLVE__ */",
                include_str!("node_url_resolve.js"),
            ),
            (
                "/* __TT_NODE_SURFACE__ */",
                concat!(
                    include_str!("node_lazy.js"),
                    include_str!("node_surface.js")
                ),
            ),
            (
                "/* __TT_NODE_MODULE_HOOKS__ */",
                include_str!("node_module_hooks.js"),
            ),
            (
                "/* __TT_NODE_SURFACE_MORE__ */",
                include_str!("node_surface_more.js"),
            ),
            (
                "/* __TT_NODE_CONSOLE_TABLE__ */",
                include_str!("node_console_table.js"),
            ),
            (
                "/* __TT_NODE_SMALL_NAMES__ */",
                concat!(
                    include_str!("node_os_facts.js"),
                    include_str!("node_stdio.js"),
                    include_str!("node_stream_operators.js"),
                    include_str!("node_fs_watch_file.js"),
                    include_str!("node_punycode.js"),
                    include_str!("node_perf_more.js"),
                    include_str!("node_small_names.js"),
                    include_str!("node_crypto_classes.js"),
                    include_str!("node_names.js"),
                ),
            ),
            ("/* __TT_NODE_CONSOLE__ */", include_str!("node_console.js")),
            (
                "/* __TT_NODE_WEB_STREAMS__ */",
                include_str!("node_web_streams.js"),
            ),
            (
                "/* __TT_WEB_STREAM_CORE__ */",
                include_str!("node_web_stream_core.js"),
            ),
            (
                "/* __TT_WEB_STREAM_READABLE__ */",
                include_str!("node_web_readable.js"),
            ),
            (
                "/* __TT_WEB_STREAM_READABLE_BYTES__ */",
                include_str!("node_web_readable_bytes.js"),
            ),
            (
                "/* __TT_WEB_STREAM_READABLE_OPS__ */",
                include_str!("node_web_readable_ops.js"),
            ),
            (
                "/* __TT_WEB_STREAM_WRITABLE__ */",
                include_str!("node_web_writable.js"),
            ),
            (
                "/* __TT_WEB_STREAM_TRANSFORM__ */",
                include_str!("node_web_transform.js"),
            ),
            (
                "/* __TT_WEB_STREAM_ADAPTERS__ */",
                include_str!("node_web_stream_adapters.js"),
            ),
            (
                "/* __TT_NODE_STREAM_PIPELINE__ */",
                include_str!("node_stream_pipeline.js"),
            ),
            (
                "/* __TT_NODE_CONSUMERS__ */",
                include_str!("node_stream_consumers.js"),
            ),
            (
                "/* __TT_NODE_FS_STREAMS__ */",
                include_str!("node_fs_streams.js"),
            ),
            (
                "/* __TT_NODE_WEBCRYPTO_PBKDF2__ */",
                include_str!("node_webcrypto_pbkdf2.js"),
            ),
            (
                "/* __TT_NODE_WEBCRYPTO_HKDF__ */",
                include_str!("node_webcrypto_hkdf.js"),
            ),
            (
                "/* __TT_NODE_DIAGNOSTICS_CHANNEL__ */",
                include_str!("node_diagnostics_channel.js"),
            ),
            (
                "/* __TT_NODE_EVENT_TARGET__ */",
                include_str!("node_event_target.js"),
            ),
            ("/* __TT_NODE_ABORT__ */", include_str!("node_abort.js")),
            (
                "/* __TT_NODE_MODULE_STRIP__ */",
                include_str!("node_module_strip.js"),
            ),
            (
                "/* __TT_NODE_PATH_GLOB__ */",
                include_str!("node_path_glob.js"),
            ),
            ("/* __TT_NODE_PERF__ */", include_str!("node_perf_hooks.js")),
        ],
    )
}

pub(crate) fn backend_runtime_source() -> String {
    expand(
        include_str!("runtime_backend.js"),
        &[
            ("/* __TT_NODE_KEYS__ */", include_str!("node_keys.js")),
            (
                "/* __TT_NODE_KEYS_OKP__ */",
                include_str!("node_keys_okp.js"),
            ),
            (
                "/* __TT_NODE_WEBCRYPTO_OKP__ */",
                include_str!("node_webcrypto_okp.js"),
            ),
            (
                "/* __TT_NODE_WEBCRYPTO_RSA_EC__ */",
                include_str!("node_webcrypto_rsa_ec.js"),
            ),
            ("/* __TT_NODE_KEYS_EC__ */", include_str!("node_keys_ec.js")),
            ("/* __TT_NODE_AES__ */", include_str!("node_aes.js")),
            (
                "/* __TT_NODE_X509_FACTS__ */",
                include_str!("node_x509_facts.js"),
            ),
            (
                "/* __TT_NODE_X509_CHECKS__ */",
                include_str!("node_x509_checks.js"),
            ),
            ("/* __TT_NODE_X509__ */", include_str!("node_x509.js")),
            (
                "/* __TT_NODE_CRYPTO_KDF__ */",
                include_str!("node_crypto_kdf.js"),
            ),
            (
                "/* __TT_NODE_HTTP_AGENT__ */",
                include_str!("node_http_agent.js"),
            ),
            (
                "/* __TT_NODE_HTTP__ */",
                concat!(
                    include_str!("node_http_parser.js"),
                    include_str!("node_http_message.js"),
                    include_str!("node_http_client.js"),
                    include_str!("node_http.js"),
                ),
            ),
            ("/* __TT_NODE_HTTPS__ */", include_str!("node_https.js")),
            (
                "/* __TT_NODE_WEBSOCKET__ */",
                include_str!("node_websocket.js"),
            ),
            (
                "/* __TT_NODE_BLOCKLIST__ */",
                include_str!("node_blocklist.js"),
            ),
            (
                "/* __TT_NODE_TCP__ */",
                concat!(
                    include_str!("node_tcp.js"),
                    include_str!("node_tcp_connect.js")
                ),
            ),
            ("/* __TT_NODE_DGRAM__ */", include_str!("node_dgram.js")),
            (
                "/* __TT_NODE_DNS__ */",
                concat!(
                    include_str!("node_dns.js"),
                    include_str!("node_dns_lookup.js")
                ),
            ),
            ("/* __TT_NODE_TLS_CA__ */", include_str!("node_tls_ca.js")),
            (
                "/* __TT_NODE_TLS_IDENTITY__ */",
                include_str!("node_tls_identity.js"),
            ),
            (
                "/* __TT_NODE_TLS_OPTIONS__ */",
                concat!(
                    include_str!("node_tls_options.js"),
                    include_str!("node_tls_secrets.js"),
                    include_str!("node_tls_over.js")
                ),
            ),
            ("/* __TT_NODE_TLS__ */", include_str!("node_tls.js")),
            ("/* __TT_NODE_ZLIB__ */", include_str!("node_zlib.js")),
            (
                "/* __TT_NODE_FETCH_ENCODING__ */",
                include_str!("node_fetch_encoding.js"),
            ),
            (
                "/* __TT_NODE_READLINE__ */",
                include_str!("node_readline.js"),
            ),
            ("/* __TT_NODE_TTY__ */", include_str!("node_tty.js")),
            (
                "/* __TT_NODE_ZLIB_CONSTANTS__ */",
                include_str!("node_zlib_constants.js"),
            ),
            (
                "/* __TT_NODE_COMPRESSION_STREAMS__ */",
                include_str!("node_compression_streams.js"),
            ),
            (
                "/* __TT_NODE_ASYNC_CONTEXT__ */",
                include_str!("node_async_context.js"),
            ),
            (
                "/* __TT_NODE_ASYNC_HOOKS__ */",
                include_str!("node_async_hooks.js"),
            ),
            ("/* __TT_NODE_VM__ */", include_str!("node_vm.js")),
            (
                "/* __TT_NODE_PROCESSES__ */",
                include_str!("node_processes.js"),
            ),
            ("/* __TT_NODE_IPC__ */", include_str!("node_ipc.js")),
            (
                "/* __TT_NODE_ASYNC_PROCESSES__ */",
                include_str!("node_async_processes.js"),
            ),
            (
                "/* __TT_NODE_WORKER_SHARED__ */",
                include_str!("node_worker_shared.js"),
            ),
            (
                "/* __TT_NODE_WORKER_CHILD__ */",
                include_str!("node_worker_child.js"),
            ),
            (
                "/* __TT_NODE_WORKER__ */",
                concat!(
                    include_str!("node_worker.js"),
                    include_str!("node_worker_thread.js"),
                ),
            ),
            ("/* __TT_NODE_SQLITE__ */", include_str!("node_sqlite.js")),
            (
                "/* __TT_NODE_SURFACE_BACKEND__ */",
                include_str!("node_surface_backend.js"),
            ),
            (
                "/* __TT_NODE_SURFACE_BACKEND_MORE__ */",
                include_str!("node_surface_backend_more.js"),
            ),
            (
                "/* __TT_NODE_SMALL_NAMES_BACKEND__ */",
                concat!(
                    include_str!("node_small_names_backend.js"),
                    include_str!("node_crypto_signers.js"),
                    include_str!("node_names_backend.js"),
                ),
            ),
        ],
    )
}

pub(crate) fn dom_runtime_source() -> &'static str {
    include_str!("runtime_dom.js")
}

#[cfg(test)]
#[path = "runtime_sources_tests.rs"]
mod tests;
