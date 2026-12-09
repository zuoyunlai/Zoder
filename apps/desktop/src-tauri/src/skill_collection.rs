use std::net::IpAddr;
use std::time::Duration;

use url::Url;

const MAX_COLLECTION_BYTES: usize = 1024 * 1024;
const TIMEOUT_SECONDS: u64 = 20;
const MAX_REDIRECTS: usize = 3;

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
    host.parse::<IpAddr>().map(is_blocked_ip).unwrap_or(false)
}

fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let octets = ip.octets();
            ip.is_loopback()
                || ip.is_private()
                || ip.is_link_local()
                || ip.is_unspecified()
                || ip.is_broadcast()
                || ip.is_documentation()
                || (octets[0] == 100 && (64..=127).contains(&octets[1]))
        }
        IpAddr::V6(ip) => {
            if let Some(mapped) = ip.to_ipv4_mapped() {
                return is_blocked_ip(IpAddr::V4(mapped));
            }
            ip.is_loopback()
                || ip.is_unspecified()
                || ip.is_unique_local()
                || ip.is_unicast_link_local()
        }
    }
}

/// DNS may resolve a public-looking name to a loopback or private address.
async fn ensure_public_host(url: &Url) -> Result<(), String> {
    let host = url
        .host_str()
        .ok_or_else(|| "地址缺少主机名".to_string())?
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    if host.parse::<IpAddr>().is_ok() {
        return Ok(());
    }
    let port = url.port_or_known_default().unwrap_or(80);
    let addrs = tauri::async_runtime::spawn_blocking(move || {
        use std::net::ToSocketAddrs;
        (host.as_str(), port)
            .to_socket_addrs()
            .map(|items| items.map(|addr| addr.ip()).collect::<Vec<_>>())
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| format!("无法解析主机名：{error}"))?;
    if addrs.is_empty() {
        return Err("无法解析主机名".to_string());
    }
    if addrs.iter().any(|ip| is_blocked_ip(*ip)) {
        return Err("不允许从本机或内网地址导入".to_string());
    }
    Ok(())
}

fn redirect_target(current: &Url, location: &str) -> Result<Url, String> {
    let next = current
        .join(location)
        .map_err(|error| format!("重定向地址无效：{error}"))?;
    validate_collection_url(next.as_str())
}

async fn fetch_text(raw: &str) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(TIMEOUT_SECONDS))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| format!("无法创建请求：{error}"))?;
    let mut url = validate_collection_url(raw)?;
    for _ in 0..=MAX_REDIRECTS {
        ensure_public_host(&url).await?;
        let mut response = client
            .get(url.clone())
            .send()
            .await
            .map_err(|error| format!("下载失败：{error}"))?;
        if response.status().is_redirection() {
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or_else(|| "重定向缺少地址".to_string())?;
            url = redirect_target(response.url(), location)?;
            continue;
        }
        if !response.status().is_success() {
            return Err(format!("下载失败：HTTP {}", response.status()));
        }
        if response
            .content_length()
            .is_some_and(|length| length > MAX_COLLECTION_BYTES as u64)
        {
            return Err("远程文件超过 1 MB".to_string());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|error| format!("读取失败：{error}"))?
        {
            if bytes.len() + chunk.len() > MAX_COLLECTION_BYTES {
                return Err("远程文件超过 1 MB".to_string());
            }
            bytes.extend_from_slice(&chunk);
        }
        return String::from_utf8(bytes).map_err(|_| "远程文件不是 UTF-8 文本".to_string());
    }
    Err("重定向次数过多".to_string())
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
            "http://[fc00::1]/skills.json",
            "http://[fe80::1]/skills.json",
            "http://[::ffff:127.0.0.1]/skills.json",
            "http://203.0.113.9/skills.json",
            "http://100.64.1.2/skills.json",
        ] {
            assert!(
                validate_collection_url(url).is_err(),
                "{url} must be blocked"
            );
        }
    }

    #[test]
    fn validates_each_redirect_hop() {
        let current = Url::parse("https://example.com/skills.json").unwrap();
        assert_eq!(
            redirect_target(&current, "/next.json").unwrap().as_str(),
            "https://example.com/next.json"
        );
        assert!(redirect_target(&current, "http://127.0.0.1/x").is_err());
        assert!(redirect_target(&current, "file:///c:/x").is_err());
    }
}
