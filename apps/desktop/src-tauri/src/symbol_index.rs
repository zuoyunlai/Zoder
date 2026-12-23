use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tree_sitter::{Node, Parser};

const MAX_INDEX_FILES: usize = 5000;
const MAX_INDEX_FILE_BYTES: u64 = 512 * 1024;
const MAX_INDEX_CACHE_BYTES: usize = 32 * 1024 * 1024;
const MAX_SIGNATURE_CHARS: usize = 200;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Symbol {
    pub name: String,
    pub kind: String,
    pub file: String,
    pub line: u32,
    pub signature: String,
}

#[derive(Default)]
pub struct SymbolIndexState {
    indexes: Mutex<HashMap<String, Vec<Symbol>>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SourceLanguage {
    Rust,
    TypeScript,
    Tsx,
    JavaScript,
    Python,
    Go,
}

pub fn language_for_path(path: &str) -> Option<SourceLanguage> {
    let extension = Path::new(path).extension()?.to_str()?.to_ascii_lowercase();
    match extension.as_str() {
        "rs" => Some(SourceLanguage::Rust),
        "ts" | "mts" | "cts" => Some(SourceLanguage::TypeScript),
        "tsx" => Some(SourceLanguage::Tsx),
        "js" | "jsx" | "mjs" | "cjs" => Some(SourceLanguage::JavaScript),
        "py" | "pyi" => Some(SourceLanguage::Python),
        "go" => Some(SourceLanguage::Go),
        _ => None,
    }
}

fn tree_sitter_language(language: SourceLanguage) -> tree_sitter::Language {
    match language {
        SourceLanguage::Rust => tree_sitter_rust::LANGUAGE.into(),
        SourceLanguage::TypeScript => tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
        SourceLanguage::Tsx => tree_sitter_typescript::LANGUAGE_TSX.into(),
        SourceLanguage::JavaScript => tree_sitter_javascript::LANGUAGE.into(),
        SourceLanguage::Python => tree_sitter_python::LANGUAGE.into(),
        SourceLanguage::Go => tree_sitter_go::LANGUAGE.into(),
    }
}

pub fn symbols_from_source(language: SourceLanguage, path: &str, source: &str) -> Vec<Symbol> {
    let mut parser = Parser::new();
    if parser
        .set_language(&tree_sitter_language(language))
        .is_err()
    {
        return Vec::new();
    }
    let Some(tree) = parser.parse(source, None) else {
        return Vec::new();
    };
    let mut symbols = Vec::new();
    walk(
        tree.root_node(),
        source,
        path,
        language,
        None,
        None,
        &mut symbols,
    );
    symbols.sort_by(|left, right| {
        left.line
            .cmp(&right.line)
            .then_with(|| left.name.cmp(&right.name))
    });
    symbols.dedup_by(|left, right| {
        left.name == right.name && left.kind == right.kind && left.line == right.line
    });
    symbols
}

fn walk(
    node: Node<'_>,
    source: &str,
    path: &str,
    language: SourceLanguage,
    parent: Option<&str>,
    grandparent: Option<&str>,
    out: &mut Vec<Symbol>,
) {
    let kind = node.kind();
    match language {
        SourceLanguage::Rust => collect_rust(node, source, path, parent, grandparent, out),
        SourceLanguage::TypeScript | SourceLanguage::Tsx | SourceLanguage::JavaScript => {
            collect_typescript(node, source, path, parent, out)
        }
        SourceLanguage::Python => collect_python(node, source, path, parent, grandparent, out),
        SourceLanguage::Go => collect_go(node, source, path, parent, out),
    }

    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        walk(child, source, path, language, Some(kind), parent, out);
    }
}

fn collect_rust(
    node: Node<'_>,
    source: &str,
    path: &str,
    parent: Option<&str>,
    grandparent: Option<&str>,
    out: &mut Vec<Symbol>,
) {
    let symbol_kind = match node.kind() {
        "function_item" | "function_signature_item" => {
            let in_type = matches!(parent, Some("impl_item") | Some("trait_item"))
                || matches!(grandparent, Some("impl_item") | Some("trait_item"));
            if in_type {
                "method"
            } else {
                "function"
            }
        }
        "struct_item" => "struct",
        "enum_item" => "enum",
        "trait_item" => "trait",
        "mod_item" => "module",
        "const_item" => "const",
        "static_item" => "static",
        "type_item" => "type",
        "macro_definition" => "macro",
        _ => return,
    };
    if let Some(name) = field_name(node, "name", source) {
        push_symbol(out, node, name, symbol_kind, source, path);
    }
}

fn collect_typescript(
    node: Node<'_>,
    source: &str,
    path: &str,
    parent: Option<&str>,
    out: &mut Vec<Symbol>,
) {
    match node.kind() {
        "function_declaration" | "generator_function_declaration" | "function_signature" => {
            if let Some(name) = field_name(node, "name", source) {
                push_symbol(out, node, name, "function", source, path);
            }
        }
        "class_declaration" | "abstract_class_declaration" => {
            if let Some(name) = field_name(node, "name", source) {
                push_symbol(out, node, name, "class", source, path);
            }
        }
        "method_definition" => {
            if let Some(name) = field_name(node, "name", source) {
                push_symbol(out, node, name, "method", source, path);
            }
        }
        "interface_declaration" => {
            if let Some(name) = field_name(node, "name", source) {
                push_symbol(out, node, name, "interface", source, path);
            }
        }
        "type_alias_declaration" => {
            if let Some(name) = field_name(node, "name", source) {
                push_symbol(out, node, name, "type", source, path);
            }
        }
        "enum_declaration" => {
            if let Some(name) = field_name(node, "name", source) {
                push_symbol(out, node, name, "enum", source, path);
            }
        }
        "lexical_declaration" | "variable_declaration" => {
            let top_level = matches!(parent, Some("program") | Some("export_statement") | None);
            if !top_level {
                return;
            }
            let default_kind = if node.kind() == "variable_declaration" {
                "var"
            } else {
                "const"
            };
            let mut cursor = node.walk();
            for child in node.children(&mut cursor) {
                if child.kind() != "variable_declarator" {
                    continue;
                }
                let Some(name) = field_name(child, "name", source) else {
                    continue;
                };
                let value_kind = child.child_by_field_name("value").map(|value| value.kind());
                let symbol_kind = if matches!(
                    value_kind,
                    Some("arrow_function") | Some("function_expression") | Some("function")
                ) {
                    "function"
                } else {
                    default_kind
                };
                push_symbol(out, child, name, symbol_kind, source, path);
            }
        }
        _ => {}
    }
}

fn collect_python(
    node: Node<'_>,
    source: &str,
    path: &str,
    parent: Option<&str>,
    grandparent: Option<&str>,
    out: &mut Vec<Symbol>,
) {
    match node.kind() {
        "function_definition" => {
            let symbol_kind = if parent == Some("class_definition")
                || (parent == Some("block") && grandparent == Some("class_definition"))
            {
                "method"
            } else {
                "function"
            };
            if let Some(name) = field_name(node, "name", source) {
                push_symbol(out, node, name, symbol_kind, source, path);
            }
        }
        "class_definition" => {
            if let Some(name) = field_name(node, "name", source) {
                push_symbol(out, node, name, "class", source, path);
            }
        }
        _ => {}
    }
}

fn collect_go(
    node: Node<'_>,
    source: &str,
    path: &str,
    parent: Option<&str>,
    out: &mut Vec<Symbol>,
) {
    match node.kind() {
        "function_declaration" => {
            if let Some(name) = field_name(node, "name", source) {
                push_symbol(out, node, name, "function", source, path);
            }
        }
        "method_declaration" => {
            if let Some(name) = field_name(node, "name", source) {
                push_symbol(out, node, name, "method", source, path);
            }
        }
        "type_declaration" => {
            if !matches!(parent, Some("source_file") | None) {
                return;
            }
            let mut cursor = node.walk();
            for child in node.children(&mut cursor) {
                if child.kind() != "type_spec" {
                    continue;
                }
                if let Some(name) = field_name(child, "name", source) {
                    push_symbol(out, child, name, "type", source, path);
                }
            }
        }
        "const_declaration" | "var_declaration" => {
            if !matches!(parent, Some("source_file") | None) {
                return;
            }
            let (spec_kind, symbol_kind) = if node.kind() == "const_declaration" {
                ("const_spec", "const")
            } else {
                ("var_spec", "var")
            };
            let mut cursor = node.walk();
            for child in node.children(&mut cursor) {
                if child.kind() != spec_kind {
                    continue;
                }
                if let Some(name) = field_name(child, "name", source) {
                    push_symbol(out, child, name, symbol_kind, source, path);
                }
            }
        }
        _ => {}
    }
}

fn field_name(node: Node<'_>, field: &str, source: &str) -> Option<String> {
    node.child_by_field_name(field)
        .and_then(|child| child.utf8_text(source.as_bytes()).ok())
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

fn push_symbol(
    out: &mut Vec<Symbol>,
    node: Node<'_>,
    name: String,
    kind: &str,
    source: &str,
    path: &str,
) {
    out.push(Symbol {
        name,
        kind: kind.to_string(),
        file: normalize_path(path),
        line: node.start_position().row as u32 + 1,
        signature: signature(node, source),
    });
}

fn signature(node: Node<'_>, source: &str) -> String {
    let start = node.start_byte();
    let rest = source.get(start..).unwrap_or("");
    let line = rest.lines().next().unwrap_or("").trim();
    let mut signature: String = line.chars().take(MAX_SIGNATURE_CHARS).collect();
    if line.chars().count() > MAX_SIGNATURE_CHARS {
        signature.push('…');
    }
    signature
}

fn normalize_path(path: &str) -> String {
    path.replace('\\', "/")
}

fn sort_symbols(symbols: &mut Vec<Symbol>) {
    symbols.sort_by(|left, right| {
        left.file
            .cmp(&right.file)
            .then_with(|| left.line.cmp(&right.line))
            .then_with(|| left.name.cmp(&right.name))
    });
    symbols.dedup_by(|left, right| {
        left.file == right.file
            && left.line == right.line
            && left.name == right.name
            && left.kind == right.kind
    });
}

#[cfg(test)]
pub fn build_index(root: &Path) -> io::Result<Vec<Symbol>> {
    Ok(build_index_until(root, || false)?.unwrap_or_default())
}

fn build_index_until(root: &Path, cancelled: impl Fn() -> bool) -> io::Result<Option<Vec<Symbol>>> {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let mut symbols = Vec::new();
    let mut files = 0usize;
    let builder = crate::workspace::workspace_walker(&root);
    for result in builder.build() {
        if cancelled() {
            return Ok(None);
        }
        let entry = match result {
            Ok(entry) => entry,
            Err(_) => continue,
        };
        if !entry
            .file_type()
            .is_some_and(|file_type| file_type.is_file())
        {
            continue;
        }
        let path = entry.path();
        let Some(language) = language_for_path(&path.to_string_lossy()) else {
            continue;
        };
        let Ok(file) = crate::platform::open_file_within(path, &root) else {
            continue;
        };
        let Ok(metadata) = file.metadata() else {
            continue;
        };
        if metadata.len() == 0 || metadata.len() > MAX_INDEX_FILE_BYTES {
            continue;
        }
        let Ok(crate::fsutil::CappedRead::Loaded(bytes)) =
            crate::fsutil::read_open_file_capped(file, MAX_INDEX_FILE_BYTES as usize)
        else {
            continue;
        };
        let Ok(source) = String::from_utf8(bytes) else {
            continue;
        };
        let relative = path
            .strip_prefix(&root)
            .unwrap_or(path)
            .to_string_lossy()
            .to_string();
        symbols.extend(symbols_from_source(language, &relative, &source));
        files += 1;
        if files >= MAX_INDEX_FILES {
            break;
        }
    }
    if cancelled() {
        return Ok(None);
    }
    sort_symbols(&mut symbols);
    Ok(Some(symbols))
}

pub fn update_file_symbols(
    symbols: &mut Vec<Symbol>,
    relative: &str,
    language: SourceLanguage,
    source: Option<&str>,
) {
    let file = normalize_path(relative);
    symbols.retain(|symbol| symbol.file != file);
    if let Some(source) = source {
        symbols.extend(symbols_from_source(language, relative, source));
    }
    sort_symbols(symbols);
}

pub fn workspace_key(root: &Path) -> String {
    let normalized = root
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in normalized.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

pub fn cache_path(root: &Path) -> Result<PathBuf, String> {
    let data = crate::data_root()?;
    Ok(data
        .join("index")
        .join(format!("{}.json", workspace_key(root))))
}

fn load_cached_from(path: &Path) -> Option<Vec<Symbol>> {
    let bytes = match crate::fsutil::read_capped(path, MAX_INDEX_CACHE_BYTES) {
        Ok(crate::fsutil::CappedRead::Loaded(bytes)) => bytes,
        _ => return None,
    };
    let data = String::from_utf8(bytes).ok()?;
    serde_json::from_str(&data).ok()
}

fn load_cached(root: &Path) -> Option<Vec<Symbol>> {
    let path = cache_path(root).ok()?;
    load_cached_from(&path)
}

fn save_cached(root: &Path, symbols: &[Symbol]) -> io::Result<()> {
    let path = cache_path(root).map_err(io::Error::other)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let data = serde_json::to_vec(symbols).map_err(io::Error::other)?;
    if data.len() > MAX_INDEX_CACHE_BYTES {
        return Err(io::Error::other("符号索引缓存过大"));
    }
    crate::fsutil::atomic_write(&path, &data)
}

fn apply_file_updates(symbols: &mut Vec<Symbol>, root: &Path, relatives: &[String]) -> bool {
    let mut changed = false;
    for relative in relatives {
        let Some(language) = language_for_path(relative) else {
            continue;
        };
        let source = crate::workspace::read_text_file(root, relative).ok();
        update_file_symbols(symbols, relative, language, source.as_deref());
        changed = true;
    }
    changed
}

fn remember_workspace(
    indexes: &mut HashMap<String, Vec<Symbol>>,
    workspace: String,
    symbols: Vec<Symbol>,
) {
    indexes.clear();
    indexes.insert(workspace, symbols);
}

static INDEX_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn epoch_is_current(epoch: u64) -> bool {
    INDEX_EPOCH.load(std::sync::atomic::Ordering::SeqCst) == epoch
}

#[tauri::command(async)]
pub async fn index_workspace(
    backend: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    state: tauri::State<'_, SymbolIndexState>,
) -> Result<(), String> {
    crate::workspace_scope::require_local_scope(&backend)?;
    let root = PathBuf::from(&workspace);
    if !root.is_dir() {
        return Err("工作区不是目录".to_string());
    }
    let epoch = INDEX_EPOCH.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let build_root = root.clone();
    let built = tauri::async_runtime::spawn_blocking(move || {
        build_index_until(&build_root, || !epoch_is_current(epoch))
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())?;
    let Some(symbols) = built else {
        return Ok(());
    };
    if !epoch_is_current(epoch) {
        return Ok(());
    }
    let _ = save_cached(&root, &symbols);
    if let Ok(mut guard) = state.indexes.lock() {
        remember_workspace(&mut guard, workspace, symbols);
    }
    Ok(())
}

#[tauri::command(async)]
pub fn search_symbols(
    backend: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    query: String,
    limit: Option<usize>,
    state: tauri::State<'_, SymbolIndexState>,
) -> Result<Vec<Symbol>, String> {
    crate::workspace_scope::require_local_scope(&backend)?;
    let root = PathBuf::from(&workspace);
    if !root.is_dir() {
        return Err("工作区不是目录".to_string());
    }
    if let Ok(guard) = state.indexes.lock() {
        if let Some(symbols) = guard.get(&workspace) {
            return Ok(rank_symbols(symbols, &query, limit.unwrap_or(50)));
        }
    }
    if let Some(symbols) = load_cached(&root) {
        let results = rank_symbols(&symbols, &query, limit.unwrap_or(50));
        if let Ok(mut guard) = state.indexes.lock() {
            remember_workspace(&mut guard, workspace, symbols);
        }
        return Ok(results);
    }
    // The UI indexes on workspace open; search stays cheap until then.
    Ok(Vec::new())
}

pub fn rank_symbols(symbols: &[Symbol], query: &str, limit: usize) -> Vec<Symbol> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Vec::new();
    }
    let mut ranked: Vec<(u8, &Symbol)> = symbols
        .iter()
        .filter_map(|symbol| {
            let name = symbol.name.to_lowercase();
            let file = symbol.file.to_lowercase();
            let score = if name == needle {
                0
            } else if name.starts_with(&needle) {
                1
            } else if name.contains(&needle) {
                2
            } else if file.contains(&needle) {
                3
            } else {
                return None;
            };
            Some((score, symbol))
        })
        .collect();
    ranked.sort_by(|(left_score, left), (right_score, right)| {
        left_score
            .cmp(right_score)
            .then_with(|| left.name.cmp(&right.name))
            .then_with(|| left.file.cmp(&right.file))
            .then_with(|| left.line.cmp(&right.line))
    });
    ranked
        .into_iter()
        .take(limit.clamp(1, 200))
        .map(|(_, symbol)| symbol.clone())
        .collect()
}

#[tauri::command(async)]
pub fn file_outline(
    backend: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    relative: String,
) -> Result<Vec<Symbol>, String> {
    crate::workspace_scope::require_local_scope(&backend)?;
    let root = PathBuf::from(&workspace);
    let language = language_for_path(&relative).ok_or_else(|| "不支持的文件类型".to_string())?;
    let source =
        crate::workspace::read_text_file(&root, &relative).map_err(|error| error.to_string())?;
    Ok(symbols_from_source(language, &relative, &source))
}

#[tauri::command(async)]
pub fn update_workspace_file(
    backend: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    relative: String,
    relatives: Option<Vec<String>>,
    state: tauri::State<'_, SymbolIndexState>,
) -> Result<(), String> {
    crate::workspace_scope::require_local_scope(&backend)?;
    let root = PathBuf::from(&workspace);
    let mut paths = vec![relative];
    if let Some(relatives) = relatives {
        paths.extend(relatives);
    }
    if !paths.iter().any(|path| language_for_path(path).is_some()) {
        return Ok(());
    }
    let mut guard = state
        .indexes
        .lock()
        .map_err(|_| "索引状态不可用".to_string())?;
    if !guard.contains_key(&workspace) {
        match load_cached(&root) {
            Some(symbols) => {
                guard.insert(workspace.clone(), symbols);
            }
            None => return Ok(()),
        }
    }
    let Some(symbols) = guard.get_mut(&workspace) else {
        return Ok(());
    };
    if apply_file_updates(symbols, &root, &paths) {
        let _ = save_cached(&root, symbols);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn has(symbols: &[Symbol], name: &str, kind: &str, line: u32) -> bool {
        symbols
            .iter()
            .any(|symbol| symbol.name == name && symbol.kind == kind && symbol.line == line)
    }

    #[test]
    fn maps_supported_extensions() {
        assert_eq!(language_for_path("src/main.rs"), Some(SourceLanguage::Rust));
        assert_eq!(
            language_for_path("src/app.ts"),
            Some(SourceLanguage::TypeScript)
        );
        assert_eq!(language_for_path("src/app.tsx"), Some(SourceLanguage::Tsx));
        assert_eq!(
            language_for_path("src/app.js"),
            Some(SourceLanguage::JavaScript)
        );
        assert_eq!(
            language_for_path("src/app.py"),
            Some(SourceLanguage::Python)
        );
        assert_eq!(language_for_path("src/app.go"), Some(SourceLanguage::Go));
        assert_eq!(language_for_path("README.md"), None);
    }

    #[test]
    fn extracts_rust_symbols() {
        let source = r#"pub struct User {
    pub name: String,
}

pub trait Greet {
    fn hello(&self);
}

impl Greet for User {
    fn hello(&self) {}
}

pub enum Role { Admin, User }

pub fn build_user() -> User {
    User { name: "x".into() }
}

pub const LIMIT: usize = 3;
"#;
        let symbols = symbols_from_source(SourceLanguage::Rust, "src/lib.rs", source);
        assert!(has(&symbols, "User", "struct", 1));
        assert!(has(&symbols, "Greet", "trait", 5));
        assert!(has(&symbols, "hello", "method", 6));
        assert!(has(&symbols, "hello", "method", 10));
        assert!(has(&symbols, "Role", "enum", 13));
        assert!(has(&symbols, "build_user", "function", 15));
        assert!(has(&symbols, "LIMIT", "const", 19));
    }

    #[test]
    fn extracts_typescript_symbols() {
        let source = r#"export function greet(name: string): string {
  return name;
}

export class User {
  name = "";
  hello() {}
}

interface Shape { area(): number; }
type Id = string;
const make = () => 1;
enum Color { Red, Blue }
"#;
        let symbols = symbols_from_source(SourceLanguage::TypeScript, "src/app.ts", source);
        assert!(has(&symbols, "greet", "function", 1));
        assert!(has(&symbols, "User", "class", 5));
        assert!(has(&symbols, "hello", "method", 7));
        assert!(has(&symbols, "Shape", "interface", 10));
        assert!(has(&symbols, "Id", "type", 11));
        assert!(has(&symbols, "make", "function", 12));
        assert!(has(&symbols, "Color", "enum", 13));
    }

    #[test]
    fn extracts_python_symbols() {
        let source = r#"@decorator
def greet(name):
    return name

class User:
    def hello(self):
        pass
"#;
        let symbols = symbols_from_source(SourceLanguage::Python, "src/app.py", source);
        assert!(has(&symbols, "greet", "function", 2));
        assert!(has(&symbols, "User", "class", 5));
        assert!(has(&symbols, "hello", "method", 6));
    }

    #[test]
    fn extracts_go_symbols() {
        let source = r#"package demo

type User struct {
    Name string
}

func (u User) Hello() string { return u.Name }

func Build() User { return User{} }

const Limit = 3
"#;
        let symbols = symbols_from_source(SourceLanguage::Go, "src/app.go", source);
        assert!(has(&symbols, "User", "type", 3));
        assert!(has(&symbols, "Hello", "method", 7));
        assert!(has(&symbols, "Build", "function", 9));
        assert!(has(&symbols, "Limit", "const", 11));
    }

    fn symbol(name: &str, file: &str, line: u32) -> Symbol {
        Symbol {
            name: name.to_string(),
            kind: "function".to_string(),
            file: file.to_string(),
            line,
            signature: String::new(),
        }
    }

    #[test]
    fn ranks_exact_prefix_contains_and_file_matches() {
        let symbols = vec![
            symbol("other", "src/user.rs", 9),
            symbol("build_user", "src/a.rs", 4),
            symbol("UserStore", "src/b.rs", 2),
            symbol("user", "src/c.rs", 7),
        ];

        let ranked = rank_symbols(&symbols, "USER", 10);
        let names: Vec<&str> = ranked.iter().map(|entry| entry.name.as_str()).collect();

        assert_eq!(names, vec!["user", "UserStore", "build_user", "other"]);
    }

    #[test]
    fn rank_symbols_respects_limit_and_empty_query() {
        let symbols = vec![
            symbol("user", "src/a.rs", 1),
            symbol("user_store", "src/b.rs", 2),
        ];

        assert!(rank_symbols(&symbols, "   ", 10).is_empty());
        assert_eq!(rank_symbols(&symbols, "user", 1).len(), 1);
    }

    #[test]
    fn update_file_symbols_replaces_only_the_changed_file() {
        let mut symbols = vec![symbol("old", "src/a.rs", 1), symbol("keep", "src/b.rs", 2)];

        update_file_symbols(
            &mut symbols,
            "src\\a.rs",
            SourceLanguage::Rust,
            Some("pub fn fresh() {}\n"),
        );

        assert!(symbols
            .iter()
            .any(|entry| entry.name == "fresh" && entry.file == "src/a.rs"));
        assert!(!symbols.iter().any(|entry| entry.name == "old"));
        assert!(symbols
            .iter()
            .any(|entry| entry.name == "keep" && entry.file == "src/b.rs"));
    }

    #[test]
    fn update_file_symbols_removes_symbols_for_missing_files() {
        let mut symbols = vec![symbol("gone", "src/a.rs", 1), symbol("keep", "src/b.rs", 2)];

        update_file_symbols(&mut symbols, "src/a.rs", SourceLanguage::Rust, None);

        assert!(!symbols.iter().any(|entry| entry.file == "src/a.rs"));
        assert!(symbols
            .iter()
            .any(|entry| entry.name == "keep" && entry.file == "src/b.rs"));
    }

    #[test]
    fn indexes_only_supported_non_ignored_files() {
        let root = std::env::temp_dir().join(format!(
            "zoder-symbol-index-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join("node_modules")).unwrap();
        std::fs::write(root.join("src/lib.rs"), "pub fn hello() {}\n").unwrap();
        std::fs::write(root.join("node_modules/ignored.rs"), "pub fn nope() {}\n").unwrap();
        std::fs::write(root.join("README.md"), "hello\n").unwrap();

        let symbols = build_index(&root).unwrap();

        assert!(symbols
            .iter()
            .any(|symbol| symbol.name == "hello" && symbol.file == "src/lib.rs"));
        assert!(!symbols.iter().any(|symbol| symbol.name == "nope"));
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn stops_indexing_when_the_epoch_is_superseded() {
        let root = unique_temp_root();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/lib.rs"), "pub fn hello() {}\n").unwrap();

        let stopped = build_index_until(&root, || true).unwrap();

        assert!(stopped.is_none());
        assert!(build_index(&root)
            .unwrap()
            .iter()
            .any(|symbol| symbol.name == "hello"));
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn workspace_keys_are_stable_and_distinct() {
        assert_eq!(
            workspace_key(Path::new("C:\\work\\one")),
            workspace_key(Path::new("C:\\work\\one"))
        );
        assert_ne!(
            workspace_key(Path::new("C:\\work\\one")),
            workspace_key(Path::new("C:\\work\\two"))
        );
    }

    fn unique_temp_root() -> PathBuf {
        std::env::temp_dir().join(format!(
            "zoder-symbol-index-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or(0)
        ))
    }

    #[test]
    fn skips_binary_and_oversized_files() {
        let root = unique_temp_root();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/ok.rs"), "pub fn ok() {}\n").unwrap();
        std::fs::write(root.join("src/binary.rs"), [0xff, 0xfe, 0x00, 0x81]).unwrap();
        let oversized = "pub fn big() {}\n".repeat(40_000);
        assert!(oversized.len() as u64 > MAX_INDEX_FILE_BYTES);
        std::fs::write(root.join("src/big.rs"), oversized).unwrap();

        let symbols = build_index(&root).unwrap();

        assert!(symbols.iter().any(|symbol| symbol.name == "ok"));
        assert!(!symbols.iter().any(|symbol| symbol.name == "big"));
        assert!(!symbols.iter().any(|symbol| symbol.file.contains("binary")));
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn ranks_large_symbol_sets_quickly() {
        let symbols: Vec<Symbol> = (0..10_000)
            .map(|index| Symbol {
                name: format!("symbol{index}"),
                kind: "function".to_string(),
                file: format!("src/file{}.rs", index % 500),
                line: index,
                signature: format!("fn symbol{index}()"),
            })
            .collect();

        let started = std::time::Instant::now();
        let results = rank_symbols(&symbols, "symbol999", 50);
        let elapsed = started.elapsed();

        assert!(!results.is_empty());
        assert!(
            elapsed < std::time::Duration::from_millis(50),
            "ranking 10k symbols took {elapsed:?}"
        );
    }

    #[test]
    fn updates_multiple_files_in_one_pass() {
        let root = unique_temp_root();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/a.rs"), "pub fn fresh_a() {}\n").unwrap();
        std::fs::write(root.join("src/b.rs"), "pub fn fresh_b() {}\n").unwrap();
        let mut symbols = vec![
            symbol("old_a", "src/a.rs", 1),
            symbol("old_b", "src/b.rs", 1),
        ];

        let changed = apply_file_updates(
            &mut symbols,
            &root,
            &["src/a.rs".to_string(), "src/b.rs".to_string()],
        );

        assert!(changed);
        assert!(symbols.iter().any(|entry| entry.name == "fresh_a"));
        assert!(symbols.iter().any(|entry| entry.name == "fresh_b"));
        assert!(!symbols.iter().any(|entry| entry.name == "old_a"));
        assert!(!symbols.iter().any(|entry| entry.name == "old_b"));
        assert!(!apply_file_updates(
            &mut symbols,
            &root,
            &["README.md".to_string()]
        ));
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn remembers_only_the_active_workspace_index() {
        let mut indexes = HashMap::new();
        remember_workspace(
            &mut indexes,
            "one".to_string(),
            vec![symbol("a", "a.rs", 1)],
        );
        remember_workspace(
            &mut indexes,
            "two".to_string(),
            vec![symbol("b", "b.rs", 1)],
        );

        assert!(!indexes.contains_key("one"));
        assert!(indexes.get("two").is_some_and(|entries| entries.len() == 1));
    }

    #[test]
    fn heavy_symbol_commands_run_off_the_main_thread() {
        let source = include_str!("symbol_index.rs").replace("\r\n", "\n");
        for command in ["search_symbols", "file_outline", "update_workspace_file"] {
            assert!(
                source.contains(&format!("#[tauri::command(async)]\npub fn {command}(")),
                "{command} must run off the main thread"
            );
        }
    }

    #[test]
    fn updates_one_file_quickly() {
        let mut symbols: Vec<Symbol> = (0..10_000)
            .map(|index| Symbol {
                name: format!("symbol{index}"),
                kind: "function".to_string(),
                file: format!("src/file{}.rs", index % 500),
                line: index,
                signature: format!("fn symbol{index}()"),
            })
            .collect();

        let started = std::time::Instant::now();
        update_file_symbols(
            &mut symbols,
            "src/file0.rs",
            SourceLanguage::Rust,
            Some("pub fn renamed() {}\n"),
        );
        let elapsed = started.elapsed();

        assert!(symbols.iter().any(|symbol| symbol.name == "renamed"));
        assert!(
            elapsed < std::time::Duration::from_millis(200),
            "updating one file took {elapsed:?}"
        );
    }

    #[test]
    #[ignore = "manual large-repo benchmark"]
    fn indexes_10k_files_quickly() {
        let root = unique_temp_root();
        std::fs::create_dir_all(root.join("src")).unwrap();
        for index in 0..10_000 {
            std::fs::write(
                root.join(format!("src/file{index}.rs")),
                format!("pub fn symbol{index}() {{}}\n"),
            )
            .unwrap();
        }

        let started = std::time::Instant::now();
        let symbols = build_index(&root).unwrap();
        let elapsed = started.elapsed();

        assert_eq!(symbols.len(), MAX_INDEX_FILES);
        eprintln!(
            "indexed {} symbols from 10k files in {elapsed:?}",
            symbols.len()
        );
        assert!(
            elapsed < std::time::Duration::from_secs(30),
            "indexing 10k files took {elapsed:?}"
        );
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn ignores_an_oversized_index_cache_file() {
        let root = unique_temp_root();
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("cache.json");
        std::fs::write(&path, vec![b' '; MAX_INDEX_CACHE_BYTES + 1]).unwrap();
        assert!(load_cached_from(&path).is_none());
        std::fs::remove_dir_all(root).ok();
    }
}
