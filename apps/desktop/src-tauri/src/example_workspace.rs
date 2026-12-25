use std::fs;
use std::path::{Path, PathBuf};

const README: &str = "# Zoder 3 分钟示例\n\n这是 Zoder 随应用生成的示例工作区，用 3 分钟完成第一次「发送消息 → 审批工具 → 查看 diff」。\n\n## 试试看\n\n在对话输入框发送：\n\n> 阅读 README.md 和 src/greeting.js，把 greeting 的文案改成中文，并运行 `node test.js` 验证。\n\n预期：\n\n1. 助手读取文件，并请求写入 `src/greeting.js`；审批后看到 diff 卡片。\n2. 助手运行 `node test.js`；shell 命令需要审批。\n3. 看到 `example test passed`。\n";

const PACKAGE: &str =
    "{\n  \"name\": \"zoder-hello-3min\",\n  \"private\": true,\n  \"type\": \"module\"\n}\n";

const GREETING: &str = "export function greeting(name) {\n  return `Hello, ${name}!`;\n}\n";

const TEST: &str = "import { greeting } from \"./src/greeting.js\";\n\nif (greeting(\"Zoder\") !== \"你好，Zoder！\") {\n  console.error(\"greeting test failed:\", greeting(\"Zoder\"));\n  process.exit(1);\n}\nconsole.log(\"example test passed\");\n";

fn write_if_missing(path: &Path, content: &str) -> Result<(), String> {
    if path.exists() {
        return Ok(());
    }
    fs::write(path, content).map_err(|error| format!("无法写入示例文件：{error}"))
}

/// Writes the bundled 3-minute example workspace (FR-007) on first use. Existing
/// files are never overwritten, so user edits to the example survive.
pub(crate) fn prepare_at(root: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(root.join("src")).map_err(|error| format!("无法创建示例目录：{error}"))?;
    write_if_missing(&root.join("README.md"), README)?;
    write_if_missing(&root.join("package.json"), PACKAGE)?;
    write_if_missing(&root.join("src").join("greeting.js"), GREETING)?;
    write_if_missing(&root.join("test.js"), TEST)?;
    Ok(root.canonicalize().unwrap_or_else(|_| root.to_path_buf()))
}

#[tauri::command]
pub fn prepare_example_workspace(
    state: tauri::State<'_, crate::goose::BackendState>,
) -> Result<String, String> {
    crate::workspace_scope::require_local_scope(&state)?;
    let root = crate::data_root()?.join("examples").join("hello-3min");
    let path = prepare_at(&root)?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(label: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-example-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn writes_the_example_files_once_and_keeps_user_edits() {
        let root = temp_root("files");
        let path = prepare_at(&root).unwrap();
        assert!(path.join("README.md").is_file());
        assert!(path.join("src").join("greeting.js").is_file());
        assert!(path.join("test.js").is_file());
        assert!(fs::read_to_string(root.join("README.md"))
            .unwrap()
            .contains("node test.js"));

        fs::write(root.join("src").join("greeting.js"), "custom").unwrap();
        prepare_at(&root).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("src").join("greeting.js")).unwrap(),
            "custom"
        );
        fs::remove_dir_all(root).ok();
    }
}
