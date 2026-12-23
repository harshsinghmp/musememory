use crate::cli::resolve_cli_bin;
use serde::Serialize;
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioInfo {
    pub project_path: String,
    pub url: String,
    pub pid: u32,
}

struct ActiveStudio {
    project_path: PathBuf,
    url: String,
    child: Child,
}

pub struct StudioManager {
    active: Mutex<Option<ActiveStudio>>,
}

impl Default for StudioManager {
    fn default() -> Self {
        Self::new()
    }
}

impl StudioManager {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(None),
        }
    }

    pub fn current(&self) -> Option<StudioInfo> {
        let mut guard = self.active.lock().ok()?;
        let active = guard.as_mut()?;
        match active.child.try_wait() {
            Ok(None) => Some(StudioInfo {
                project_path: active.project_path.to_string_lossy().to_string(),
                url: active.url.clone(),
                pid: active.child.id(),
            }),
            _ => {
                *guard = None;
                None
            }
        }
    }

    pub fn open_studio(
        &self,
        project_path: &Path,
        memory_dir: &Path,
        scope: &str,
        open_browser: bool,
    ) -> Result<StudioInfo, String> {
        if !project_path.is_absolute() {
            return Err(format!(
                "Project path must be absolute: {}",
                project_path.display()
            ));
        }
        if !project_path.is_dir() {
            return Err(format!(
                "Project directory does not exist: {}",
                project_path.display()
            ));
        }

        // Reuse if already running for the same project; otherwise shut down cleanly first.
        {
            let mut guard = self
                .active
                .lock()
                .map_err(|_| "Studio state lock poisoned".to_string())?;
            if let Some(mut prev) = guard.take() {
                let still_running = matches!(prev.child.try_wait(), Ok(None));
                if still_running && prev.project_path == project_path {
                    let info = StudioInfo {
                        project_path: prev.project_path.to_string_lossy().to_string(),
                        url: prev.url.clone(),
                        pid: prev.child.id(),
                    };
                    *guard = Some(prev);
                    if open_browser {
                        if let Err(err) = open_url_in_browser(&info.url) {
                            eprintln!("{err}");
                        }
                    }
                    return Ok(info);
                }
                if still_running {
                    terminate_child(&mut prev.child);
                } else {
                    let _ = prev.child.wait();
                }
            }
        }

        let bin = resolve_cli_bin()?;
        let dir_arg = if scope == "global" {
            memory_dir
        } else {
            project_path
        };
        let dir_str = dir_arg
            .to_str()
            .ok_or_else(|| "Directory path contains invalid UTF-8".to_string())?;

        let mut args = vec!["studio", "--dir", dir_str, "--port", "0"];
        if scope == "global" {
            args.push("--global");
        }

        let mut child = Command::new(&bin)
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to spawn {}: {e}", bin.display()))?;

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Failed to capture Studio stdout".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "Failed to capture Studio stderr".to_string())?;

        let stderr_tail = Arc::new(Mutex::new(VecDeque::<String>::with_capacity(16)));
        let stderr_tail_bg = Arc::clone(&stderr_tail);
        thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                let clean = strip_ansi(&line);
                if let Ok(mut buf) = stderr_tail_bg.lock() {
                    if buf.len() >= 16 {
                        buf.pop_front();
                    }
                    buf.push_back(clean);
                }
            }
        });

        let (tx, rx) = mpsc::channel::<Result<String, String>>();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            let mut sent = false;
            for line in reader.lines().map_while(Result::ok) {
                if !sent {
                    if let Some(url) = extract_studio_url(&line) {
                        let _ = tx.send(Ok(url));
                        sent = true;
                    }
                }
            }
            if !sent {
                let _ = tx.send(Err("Studio exited before printing a localhost URL".to_string()));
            }
        });

        let url = match rx.recv_timeout(Duration::from_secs(15)) {
            Ok(Ok(url)) => url,
            Ok(Err(msg)) => {
                terminate_child(&mut child);
                let detail = format_stderr_tail(&stderr_tail);
                return Err(if detail.is_empty() {
                    msg
                } else {
                    format!("{msg}: {detail}")
                });
            }
            Err(_) => {
                terminate_child(&mut child);
                let detail = format_stderr_tail(&stderr_tail);
                return Err(if detail.is_empty() {
                    "Timed out waiting for Studio to print its localhost URL".to_string()
                } else {
                    format!("Timed out waiting for Studio: {detail}")
                });
            }
        };

        let pid = child.id();
        {
            let mut guard = self
                .active
                .lock()
                .map_err(|_| "Studio state lock poisoned".to_string())?;
            *guard = Some(ActiveStudio {
                project_path: project_path.to_path_buf(),
                url: url.clone(),
                child,
            });
        }

        // Studio is already running at this point; a missing browser launcher
        // (e.g. headless box without `xdg-open`) is a warning, not a failure.
        if open_browser {
            if let Err(err) = open_url_in_browser(&url) {
                eprintln!("{err}");
            }
        }

        Ok(StudioInfo {
            project_path: project_path.to_string_lossy().to_string(),
            url,
            pid,
        })
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.active.lock() {
            if let Some(mut active) = guard.take() {
                terminate_child(&mut active.child);
            }
        }
    }
}

impl Drop for StudioManager {
    fn drop(&mut self) {
        self.stop();
    }
}

fn format_stderr_tail(tail: &Mutex<VecDeque<String>>) -> String {
    tail.lock()
        .map(|buf| buf.iter().cloned().collect::<Vec<_>>().join(" | "))
        .unwrap_or_default()
}

fn terminate_child(child: &mut Child) {
    if matches!(child.try_wait(), Ok(Some(_))) {
        return;
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Strip ANSI CSI escape sequences (e.g. `\x1b[36m`, `\x1b[0m`).
pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if matches!(chars.peek(), Some('[')) {
                chars.next();
                for esc in chars.by_ref() {
                    if ('@'..='~').contains(&esc) {
                        break;
                    }
                }
                continue;
            }
        }
        out.push(c);
    }
    out
}

/// Extract a loopback Studio URL (`http://localhost:<port>` or `http://127.0.0.1:<port>`)
/// from ANSI-colored CLI stdout. Rejects port 0, out-of-range ports, and non-loopback hosts.
pub fn extract_studio_url(line: &str) -> Option<String> {
    let clean = strip_ansi(line);
    for prefix in ["http://localhost:", "http://127.0.0.1:"] {
        let Some(idx) = clean.find(prefix) else {
            continue;
        };
        let rest = &clean[idx + prefix.len()..];
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if digits.is_empty() {
            continue;
        }
        // Reject host/port spoofing like `http://localhost:3000.evil.com` or `@evil.com`.
        if let Some(next) = rest[digits.len()..].chars().next() {
            if !matches!(next, '/' | ' ' | '\t' | '\r' | '\n' | ')' | ']' | '"' | '\'') {
                continue;
            }
        }
        let Ok(port) = digits.parse::<u16>() else {
            continue;
        };
        if port == 0 {
            continue;
        }
        return Some(format!("{prefix}{port}"));
    }
    None
}

fn validate_loopback_url(url: &str) -> Result<u16, String> {
    let port_str = url
        .strip_prefix("http://localhost:")
        .or_else(|| url.strip_prefix("http://127.0.0.1:"))
        .ok_or_else(|| format!("Refusing non-loopback URL: {url}"))?;
    let port: u16 = port_str
        .parse()
        .map_err(|_| format!("Invalid Studio URL port: {url}"))?;
    if port == 0 {
        return Err(format!("Invalid Studio URL port 0: {url}"));
    }
    Ok(port)
}

pub fn open_url_in_browser(url: &str) -> Result<(), String> {
    validate_loopback_url(url)?;

    #[cfg(target_os = "linux")]
    let mut cmd = {
        let mut c = Command::new("xdg-open");
        c.arg(url);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("open");
        c.arg(url);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("cmd");
        c.args(["/C", "start", "", url]);
        c
    };

    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Failed to open browser for {url}: {e}"))?;
    Ok(())
}

/// Loopback-only HTTP GET `/` check using `std::net::TcpStream` for `--self-test`.
pub fn http_get_status(url: &str) -> Result<u16, String> {
    let port = validate_loopback_url(url)?;
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    let deadline = Instant::now() + Duration::from_secs(5);

    let mut stream = loop {
        match TcpStream::connect_timeout(&addr, Duration::from_millis(500)) {
            Ok(s) => break s,
            Err(e) if Instant::now() < deadline => {
                let _ = e;
                thread::sleep(Duration::from_millis(40));
            }
            Err(e) => return Err(format!("Failed to connect to {addr}: {e}")),
        }
    };

    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

    let req = format!(
        "GET / HTTP/1.1\r\nHost: localhost:{port}\r\nConnection: close\r\n\r\n"
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("Failed to write HTTP request: {e}"))?;

    let mut buf = [0u8; 512];
    let n = stream
        .read(&mut buf)
        .map_err(|e| format!("Failed to read HTTP response: {e}"))?;
    let head = String::from_utf8_lossy(&buf[..n]);
    let status_line = head
        .lines()
        .next()
        .ok_or_else(|| "Empty HTTP response".to_string())?;
    let code_str = status_line
        .split_whitespace()
        .nth(1)
        .ok_or_else(|| format!("Malformed HTTP status line: {status_line}"))?;
    code_str
        .parse::<u16>()
        .map_err(|_| format!("Invalid HTTP status code in: {status_line}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_url_from_ansi_studio_banner() {
        let line = "\x1b[36m[Studio] musememory Web Observability Studio running at: http://localhost:41987\x1b[0m";
        assert_eq!(
            extract_studio_url(line),
            Some("http://localhost:41987".to_string())
        );
    }

    #[test]
    fn extracts_127_loopback_and_rejects_non_loopback_or_invalid_ports() {
        assert_eq!(
            extract_studio_url("Listening on http://127.0.0.1:2222/"),
            Some("http://127.0.0.1:2222".to_string())
        );
        assert_eq!(extract_studio_url("http://localhost:0"), None);
        assert_eq!(extract_studio_url("http://localhost:70000"), None);
        assert_eq!(extract_studio_url("http://localhost:3000.evil.example"), None);
        assert_eq!(extract_studio_url("http://example.com:3000"), None);
    }

    #[test]
    fn browser_opener_refuses_non_loopback_or_invalid_urls() {
        assert!(open_url_in_browser("http://example.com:8080").is_err());
        assert!(open_url_in_browser("https://localhost:8080").is_err());
        assert!(open_url_in_browser("http://localhost:0").is_err());
    }
}
