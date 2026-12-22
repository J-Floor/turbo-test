use super::*;

fn eager(source: &str) -> Vec<String> {
    eager_imports(Path::new("case.test.ts"), source)
        .into_iter()
        .map(|i| format!("{} {} {:?}", i.local, i.spec, i.name))
        .collect()
}

#[test]
fn only_names_a_factory_reads_as_it_runs_are_loaded() {
    let source = r#"
import def, { a, b as c, late } from './x'
import * as space from './y'
import type { T } from './t'
import { vi } from 'vitest'
import { m } from './mocked'
import { below } from './z'
vi.mock('./mocked', () => ({ def, c, space, below, kept: () => late, f: function () { return a } }))
vitest.doMock('./other', async (original) => ({ ...(await original()), a }))
"#;
    assert_eq!(
        eager(source),
        [
            "def ./x Some(\"default\")",
            "a ./x Some(\"a\")",
            "c ./x Some(\"b\")",
            "space ./y None",
        ]
    );
    assert!(eager("import { a } from './a'\njest.mock('./b', () => a)").is_empty());
    assert!(eager("import { a } from './a'\nvi.mock('./b')").is_empty());
}

#[test]
fn the_scripts_bind_each_name_to_its_module() {
    let imports = eager_imports(
        Path::new("case.test.js"),
        "import * as s from './s'\nimport { vi as v, q } from './q'\nvi.mock('./m', () => [s, q])",
    );
    assert_eq!(
        declarations(&imports),
        "const s = globalThis.__ttFactoryImports[0];\nconst q = globalThis.__ttFactoryImports[1]?.[\"q\"];\n"
    );
    assert_eq!(
        import_lines(&imports),
        "import * as s from \"./s\";\nimport { \"q\" as q } from \"./q\";\n"
    );
    assert!(preload_script(&imports).contains("out.push(await import(\"./s\"));"));
}
