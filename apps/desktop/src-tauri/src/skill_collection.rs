use std::net::IpAddr;
use std::time::Duration;

use url::Url;

const MAX_COLLECTION_BYTES: usize = 1024 * 1024;
const TIMEOUT_SECONDS: u64 = 20;

fn validate_collection_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|error| format!("无效的地址：{error}"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("只支持 http/https 地址".to_string());
    }
    let host = url
        .host_str()
        .ok_or_else(|| "地址缺少主机名".to_string())?
        .trim_start_matches('[')
        .trim_end_matches(']');
    if !url.username().is_empty() || url.password().is_some() {
        return Err("地址不能包含用户名或密码".to_string());
    }
    if is_blocked_host(host) {
        return Err("不允许从本机或内网地址导入".to_string());
    }
    Ok(url)
}

fn is_blocked_host(host: &str) -> bool {
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => {
            ip.is_loopback() || ip.is_private() || ip.is_link_local() || ip.is_unspecified()
        }
        Ok(IpAddr::V6(ip)) => ip.is_loopback() || ip.is_unspecified(),
        Err(_) => false,
    }
}

async fn fetch_text(url: &str) -> Result<String, String> {
    let url = validate_collection_url(url)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(TIMEOUT_SECONDS))
        .redirect(reqwest::redirect::Policy::limited(3))
        .build()
        .map_err(|error| format!("无法创建请求：{error}"))?;
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|error| format!("下载失败：{error}"))?;
    if !response.status().is_success() {
        return Err(format!("下载失败：HTTP {}", response.status()));
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_COLLECTION_BYTES as u64)
    {
        return Err("远程文件超过 1 MB".to_string());
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("读取失败：{error}"))?;
    if bytes.len() > MAX_COLLECTION_BYTES {
        return Err("远程文件超过 1 MB".to_string());
    }
    String::from_utf8(bytes.to_vec()).map_err(|_| "远程文件不是 UTF-8 文本".to_string())
}

#[tauri::command]
pub async fn fetch_skill_collection(url: String) -> Result<String, String> {
    fetch_text(&url).await
}

#[tauri::command]
pub async fn fetch_remote_text(url: String) -> Result<String, String> {
    fetch_text(&url).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_public_https_urls() {
        assert!(validate_collection_url("https://example.com/skills.json").is_ok());
        assert!(validate_collection_url("http://example.com/skills.json").is_ok());
    }

    #[test]
    fn rejects_non_http_and_credentials() {
        assert!(validate_collection_url("file:///etc/passwd").is_err());
        assert!(validate_collection_url("https://user:pass@example.com/x").is_err());
        assert!(validate_collection_url("not a url").is_err());
    }

    #[test]
    fn rejects_local_and_private_hosts() {
        for url in [
            "http://localhost:8080/skills.json",
            "http://127.0.0.1/skills.json",
            "http://10.0.0.5/skills.json",
            "http://192.168.1.2/skills.json",
            "http://169.254.169.254/latest/meta-data",
            "http://[::1]/skills.json",
        ] {
            assert!(
                validate_collection_url(url).is_err(),
                "{url} must be blocked"
            );
        }
    }
}
