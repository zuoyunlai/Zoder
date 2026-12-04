use std::io;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

pub const GOOSE_PROVIDER: &str = "rustcode-deepseek";
pub const GOOSE_MODEL: &str = "deepseek-chat";

pub struct GooseState {
    pub port: u16,
    pub token: String,
    pub cwd: String,
    pub child: Mutex<Option<Child>>,
}

pub fn allocate_port() -> io::Result<u16> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    Ok(listener.local_addr()?.port())
}

pub fn generate_token() -> String {
    let bytes: [u8; 32] = rand::random();
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn prepare_goose_home(root: &Path) -> io::Result<PathBuf> {
    let home = root.join("goose-home");
    let config_dir = home.join("Block").join("goose").join("config");
    let providers_dir = config_dir.join("custom_providers");
    std::fs::create_dir_all(&providers_dir)?;

    let config_path = config_dir.join("config.yaml");
    if !config_path.exists() {
        std::fs::write(&config_path, CONFIG_YAML)?;
    }

    let capabilities_path = config_dir.join("capabilities.json");
    if !capabilities_path.exists() {
        std::fs::write(&capabilities_path, CAPABILITIES_JSON)?;
    }

    for (file, contents) in PROVIDER_PRESETS {
        let path = providers_dir.join(file);
        if !path.exists() {
            std::fs::write(&path, contents)?;
        }
    }

    Ok(home)
}

fn resolve_goose_binary() -> PathBuf {
    if let Ok(path) = std::env::var("RUSTCODE_GOOSE_BIN") {
        return PathBuf::from(path);
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for name in ["goose-x86_64-pc-windows-msvc.exe", "goose.exe"] {
                let candidate = dir.join(name);
                if candidate.exists() {
                    return candidate;
                }
            }
        }
    }

    PathBuf::from("goose")
}

pub fn spawn_goose(
    home: &Path,
    port: u16,
    token: &str,
    keys: &[(&str, String)],
) -> io::Result<Child> {
    let mut command = Command::new(resolve_goose_binary());
    command
        .args(["serve", "--host", "127.0.0.1", "--port", &port.to_string()])
        .env("APPDATA", home)
        .env("GOOSE_DISABLE_TELEMETRY", "1")
        .env("GOOSE_SERVER__SECRET_KEY", token)
        .env("GOOSE_PROVIDER", GOOSE_PROVIDER)
        .env("GOOSE_MODEL", GOOSE_MODEL)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    if std::env::var_os("GOOSE_SHELL").is_none() {
        command.env("GOOSE_SHELL", "powershell");
    }

    for (env_var, key) in keys {
        command.env(env_var, key);
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }

    command.spawn()
}

const CONFIG_YAML: &str =
    "GOOSE_PROVIDER: rustcode-deepseek\nGOOSE_MODEL: deepseek-chat\nGOOSE_MODE: auto\n";

const DEEPSEEK_PROVIDER_JSON: &str = r#"{
  "name": "rustcode-deepseek",
  "engine": "openai",
  "display_name": "DeepSeek",
  "description": "DeepSeek OpenAI-compatible endpoint",
  "api_key_env": "DEEPSEEK_API_KEY",
  "base_url": "https://api.deepseek.com/v1/chat/completions",
  "models": [
    { "name": "deepseek-chat", "context_limit": 131072 }
  ],
  "supports_streaming": true,
  "requires_auth": true
}
"#;

const QWEN_PROVIDER_JSON: &str = r#"{
  "name": "rustcode-qwen",
  "engine": "openai",
  "display_name": "通义千问",
  "description": "DashScope OpenAI-compatible endpoint",
  "api_key_env": "DASHSCOPE_API_KEY",
  "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
  "models": [
    { "name": "qwen-max", "context_limit": 32768 },
    { "name": "qwen-plus", "context_limit": 131072 }
  ],
  "supports_streaming": true,
  "requires_auth": true
}
"#;

const GLM_PROVIDER_JSON: &str = r#"{
  "name": "rustcode-glm",
  "engine": "openai",
  "display_name": "智谱 GLM",
  "description": "Zhipu OpenAI-compatible endpoint",
  "api_key_env": "ZHIPU_API_KEY",
  "base_url": "https://open.bigmodel.cn/api/paas/v4/chat/completions",
  "models": [
    { "name": "glm-4.5", "context_limit": 131072 },
    { "name": "glm-4-plus", "context_limit": 131072 }
  ],
  "supports_streaming": true,
  "requires_auth": true
}
"#;

const KIMI_PROVIDER_JSON: &str = r#"{
  "name": "rustcode-kimi",
  "engine": "openai",
  "display_name": "Kimi",
  "description": "Moonshot OpenAI-compatible endpoint",
  "api_key_env": "MOONSHOT_API_KEY",
  "base_url": "https://api.moonshot.cn/v1/chat/completions",
  "models": [
    { "name": "kimi-k2-0711-preview", "context_limit": 131072 },
    { "name": "moonshot-v1-128k", "context_limit": 131072 }
  ],
  "supports_streaming": true,
  "requires_auth": true
}
"#;

const DOUBAO_PROVIDER_JSON: &str = r#"{
  "name": "rustcode-doubao",
  "engine": "openai",
  "display_name": "豆包（火山方舟）",
  "description": "Volcengine Ark endpoint; model must be an inference endpoint id",
  "api_key_env": "ARK_API_KEY",
  "base_url": "https://ark.cn-beijing.volces.com/api/v3/chat/completions",
  "models": [
    { "name": "ep-xxxxxxxx", "context_limit": 131072 }
  ],
  "supports_streaming": true,
  "requires_auth": true
}
"#;

const PROVIDER_PRESETS: &[(&str, &str)] = &[
    ("deepseek.json", DEEPSEEK_PROVIDER_JSON),
    ("qwen.json", QWEN_PROVIDER_JSON),
    ("glm.json", GLM_PROVIDER_JSON),
    ("kimi.json", KIMI_PROVIDER_JSON),
    ("doubao.json", DOUBAO_PROVIDER_JSON),
];

const CAPABILITIES_JSON: &str = r#"{
  "models": {
    "deepseek-chat": { "strict_arguments": true, "one_tool_per_turn": false, "plain_text_fallback": true },
    "deepseek-reasoner": { "strict_arguments": true, "one_tool_per_turn": false, "plain_text_fallback": true },
    "qwen-max": { "strict_arguments": true, "one_tool_per_turn": true, "plain_text_fallback": true },
    "qwen-plus": { "strict_arguments": true, "one_tool_per_turn": true, "plain_text_fallback": true },
    "glm-4.5": { "strict_arguments": true, "one_tool_per_turn": true, "plain_text_fallback": true },
    "glm-4-plus": { "strict_arguments": true, "one_tool_per_turn": true, "plain_text_fallback": true },
    "kimi-k2-0711-preview": { "strict_arguments": true, "one_tool_per_turn": true, "plain_text_fallback": true },
    "moonshot-v1-128k": { "strict_arguments": true, "one_tool_per_turn": true, "plain_text_fallback": true },
    "ep-xxxxxxxx": { "strict_arguments": true, "one_tool_per_turn": true, "plain_text_fallback": true }
  }
}
"#;

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("rustcode-goose-test-{}", generate_token()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn writes_default_provider_and_config_once() {
        let root = temp_root();
        let home = prepare_goose_home(&root).unwrap();
        let config_dir = home.join("Block").join("goose").join("config");

        let config = fs::read_to_string(config_dir.join("config.yaml")).unwrap();
        assert!(config.contains("GOOSE_PROVIDER: rustcode-deepseek"));
        assert!(config.contains("GOOSE_MODEL: deepseek-chat"));
        assert!(config.contains("GOOSE_MODE: auto"));

        let capabilities: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(config_dir.join("capabilities.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(capabilities["models"]["qwen-max"]["strict_arguments"], true);
        assert_eq!(capabilities["models"]["qwen-max"]["one_tool_per_turn"], true);
        assert_eq!(
            capabilities["models"]["deepseek-chat"]["strict_arguments"],
            true
        );
        assert!(capabilities["models"]["glm-4.5"].is_object());
        assert!(capabilities["models"]["kimi-k2-0711-preview"].is_object());

        let provider: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(config_dir.join("custom_providers/deepseek.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(provider["name"], "rustcode-deepseek");
        assert_eq!(provider["api_key_env"], "DEEPSEEK_API_KEY");
        assert_eq!(
            provider["base_url"],
            "https://api.deepseek.com/v1/chat/completions"
        );

        for (file, name, env_var) in [
            ("qwen.json", "rustcode-qwen", "DASHSCOPE_API_KEY"),
            ("glm.json", "rustcode-glm", "ZHIPU_API_KEY"),
            ("kimi.json", "rustcode-kimi", "MOONSHOT_API_KEY"),
            ("doubao.json", "rustcode-doubao", "ARK_API_KEY"),
        ] {
            let value: serde_json::Value = serde_json::from_str(
                &fs::read_to_string(config_dir.join("custom_providers").join(file)).unwrap(),
            )
            .unwrap();
            assert_eq!(value["name"], name);
            assert_eq!(value["api_key_env"], env_var);
            assert!(value["base_url"].as_str().unwrap().starts_with("https://"));
        }

        fs::write(
            config_dir.join("custom_providers/qwen.json"),
            "{\"custom\":true}\n",
        )
        .unwrap();

        fs::write(config_dir.join("config.yaml"), "CUSTOM: yes\n").unwrap();
        prepare_goose_home(&root).unwrap();
        assert_eq!(
            fs::read_to_string(config_dir.join("config.yaml")).unwrap(),
            "CUSTOM: yes\n"
        );
        assert_eq!(
            fs::read_to_string(config_dir.join("custom_providers/qwen.json")).unwrap(),
            "{\"custom\":true}\n"
        );

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn token_is_64_hex_and_unique() {
        let first = generate_token();
        let second = generate_token();

        assert_eq!(first.len(), 64);
        assert!(first.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(first, second);
    }

    #[test]
    fn allocate_port_returns_nonzero() {
        assert_ne!(allocate_port().unwrap(), 0);
    }
}
