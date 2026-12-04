use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModelEntry {
    pub name: String,
    #[serde(default)]
    pub context_limit: Option<u64>,
}

const PROVIDER_FILES: &[(&str, &str)] = &[
    ("deepseek", "deepseek.json"),
    ("qwen", "qwen.json"),
    ("glm", "glm.json"),
    ("kimi", "kimi.json"),
    ("doubao", "doubao.json"),
    ("minimax", "minimax.json"),
];

fn config_dir() -> Result<PathBuf, String> {
    dirs::data_local_dir()
        .map(|root| {
            root.join("RustCode")
                .join("goose-home")
                .join("Block")
                .join("goose")
                .join("config")
        })
        .ok_or_else(|| "无法获取本地数据目录".to_string())
}

fn provider_path(provider: &str) -> Result<PathBuf, String> {
    let file = PROVIDER_FILES
        .iter()
        .find(|(name, _)| *name == provider)
        .map(|(_, file)| *file)
        .ok_or_else(|| format!("不支持的 provider：{provider}"))?;
    Ok(config_dir()?.join("custom_providers").join(file))
}

fn read_models(path: &Path) -> Result<Vec<ModelEntry>, String> {
    let text = std::fs::read_to_string(path).map_err(|error| error.to_string())?;
    let value: serde_json::Value =
        serde_json::from_str(&text).map_err(|error| error.to_string())?;
    let models = value
        .get("models")
        .and_then(|models| models.as_array())
        .ok_or_else(|| "provider 配置缺少 models".to_string())?;

    models
        .iter()
        .map(|model| {
            let name = model
                .get("name")
                .and_then(|name| name.as_str())
                .ok_or_else(|| "模型缺少 name".to_string())?;
            Ok(ModelEntry {
                name: name.to_string(),
                context_limit: model.get("context_limit").and_then(|limit| limit.as_u64()),
            })
        })
        .collect()
}

fn write_models(path: &Path, models: &[ModelEntry]) -> Result<(), String> {
    if models.is_empty() {
        return Err("至少保留一个模型".into());
    }
    let mut seen = std::collections::HashSet::new();
    for model in models {
        let name = model.name.trim();
        if name.is_empty() {
            return Err("模型名称不能为空".into());
        }
        if !seen.insert(name.to_string()) {
            return Err(format!("模型名称重复：{name}"));
        }
    }

    let text = std::fs::read_to_string(path).map_err(|error| error.to_string())?;
    let mut value: serde_json::Value =
        serde_json::from_str(&text).map_err(|error| error.to_string())?;
    value["models"] = serde_json::to_value(models).map_err(|error| error.to_string())?;
    let output = serde_json::to_string_pretty(&value).map_err(|error| error.to_string())?;
    std::fs::write(path, format!("{output}\n")).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn list_provider_models(provider: String) -> Result<Vec<ModelEntry>, String> {
    let path = provider_path(&provider)?;
    read_models(&path)
}

#[tauri::command]
pub fn save_provider_models(
    provider: String,
    models: Vec<ModelEntry>,
) -> Result<(), String> {
    let path = provider_path(&provider)?;
    write_models(&path, &models)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_provider() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "rustcode-provider-models-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("demo.json");
        fs::write(
            &path,
            r#"{
  "name": "rustcode-demo",
  "base_url": "https://example.com",
  "models": [
    { "name": "demo-1", "context_limit": 1024 }
  ]
}
"#,
        )
        .unwrap();
        path
    }

    #[test]
    fn reads_and_writes_models_preserving_other_fields() {
        let path = temp_provider();
        let models = read_models(&path).unwrap();
        assert_eq!(
            models,
            vec![ModelEntry {
                name: "demo-1".into(),
                context_limit: Some(1024),
            }]
        );

        write_models(
            &path,
            &[
                ModelEntry {
                    name: "demo-1".into(),
                    context_limit: Some(2048),
                },
                ModelEntry {
                    name: "demo-2".into(),
                    context_limit: None,
                },
            ],
        )
        .unwrap();

        let value: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(value["base_url"], "https://example.com");
        assert_eq!(value["models"].as_array().unwrap().len(), 2);
        assert_eq!(value["models"][1]["name"], "demo-2");

        fs::remove_dir_all(path.parent().unwrap()).ok();
    }

    #[test]
    fn rejects_duplicate_and_empty_models() {
        let path = temp_provider();
        let duplicate = [
            ModelEntry {
                name: "a".into(),
                context_limit: None,
            },
            ModelEntry {
                name: "a".into(),
                context_limit: None,
            },
        ];
        assert!(write_models(&path, &duplicate).is_err());
        assert!(write_models(&path, &[]).is_err());
        fs::remove_dir_all(path.parent().unwrap()).ok();
    }
}
