use std::env;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        (meta.permissions().mode() & 0o111) != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn find_in_path(name: &str, path_env: Option<&OsStr>) -> Option<PathBuf> {
    let path_var = path_env?;
    for dir in env::split_paths(path_var) {
        let candidate = dir.join(name);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            for ext in ["exe", "cmd", "bat"] {
                let with_ext = dir.join(format!("{name}.{ext}"));
                if is_executable_file(&with_ext) {
                    return Some(with_ext);
                }
            }
        }
    }
    None
}

/// Resolve the musememory CLI executable:
/// 1. `MUSE_BIN` environment variable (explicit path or command name on PATH)
/// 2. `musememory` on `PATH`
/// 3. `memory` on `PATH`
pub fn resolve_cli_bin_with(
    muse_bin: Option<&str>,
    path_env: Option<&OsStr>,
) -> Result<PathBuf, String> {
    if let Some(raw) = muse_bin.map(str::trim).filter(|s| !s.is_empty()) {
        let candidate = Path::new(raw);
        if raw.contains('/') || raw.contains('\\') || candidate.is_absolute() {
            if is_executable_file(candidate) {
                return Ok(candidate.to_path_buf());
            }
            return Err(format!(
                "MUSE_BIN is set to \"{raw}\" but no executable file was found there."
            ));
        }
        if let Some(found) = find_in_path(raw, path_env) {
            return Ok(found);
        }
        return Err(format!(
            "MUSE_BIN is set to \"{raw}\" but it was not found on PATH."
        ));
    }

    for name in ["musememory", "memory"] {
        if let Some(found) = find_in_path(name, path_env) {
            return Ok(found);
        }
    }

    Err("musememory CLI not found on PATH (tried `musememory`, `memory`). Install musememory globally or set MUSE_BIN=/path/to/musememory.".to_string())
}

pub fn resolve_cli_bin() -> Result<PathBuf, String> {
    let muse_bin = env::var("MUSE_BIN").ok();
    let path_env = env::var_os("PATH");
    resolve_cli_bin_with(muse_bin.as_deref(), path_env.as_deref())
}

/// Spawn `musememory projects add <path>` using an argv array (never a shell)
/// so only the CLI mutates `~/.config/musememory/projects.json`.
pub fn run_projects_add(folder_path: &Path) -> Result<String, String> {
    if !folder_path.is_absolute() {
        return Err(format!(
            "Project path must be absolute: {}",
            folder_path.display()
        ));
    }
    if !folder_path.is_dir() {
        return Err(format!(
            "Project directory does not exist: {}",
            folder_path.display()
        ));
    }
    let bin = resolve_cli_bin()?;
    let path_str = folder_path
        .to_str()
        .ok_or_else(|| "Project path contains invalid UTF-8".to_string())?;

    let output = Command::new(&bin)
        .args(["projects", "add", path_str])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Failed to spawn {}: {e}", bin.display()))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(if detail.is_empty() {
            format!("`projects add` exited with status {}", output.status)
        } else {
            detail
        });
    }

    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, File};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = env::temp_dir().join(format!(
            "muse-widget-cli-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_exec(dir: &Path, name: &str) -> PathBuf {
        let p = dir.join(name);
        File::create(&p).unwrap();
        #[cfg(unix)]
        {
            let mut perms = fs::metadata(&p).unwrap().permissions();
            perms.set_mode(0o755);
            fs::set_permissions(&p, perms).unwrap();
        }
        p
    }

    #[test]
    fn prefers_muse_bin_over_path() {
        let tmp = make_temp_dir("muse-bin");
        let bin_dir = tmp.join("bin");
        fs::create_dir_all(&bin_dir).unwrap();
        let custom = write_exec(&tmp, "custom-muse");
        let _path_muse = write_exec(&bin_dir, "musememory");

        let resolved = resolve_cli_bin_with(
            Some(custom.to_str().unwrap()),
            Some(bin_dir.as_os_str()),
        )
        .unwrap();
        assert_eq!(resolved, custom);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn falls_back_from_musememory_to_memory_on_path() {
        let tmp = make_temp_dir("fallback");
        let bin_a = tmp.join("a");
        let bin_b = tmp.join("b");
        fs::create_dir_all(&bin_a).unwrap();
        fs::create_dir_all(&bin_b).unwrap();

        let mem = write_exec(&bin_b, "memory");
        let joined = env::join_paths([&bin_a, &bin_b]).unwrap();
        let resolved = resolve_cli_bin_with(None, Some(joined.as_os_str())).unwrap();
        assert_eq!(resolved, mem);

        let muse = write_exec(&bin_a, "musememory");
        let resolved2 = resolve_cli_bin_with(None, Some(joined.as_os_str())).unwrap();
        assert_eq!(resolved2, muse);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn errors_when_cli_absent_or_muse_bin_invalid() {
        let tmp = make_temp_dir("missing");
        let err = resolve_cli_bin_with(None, Some(tmp.as_os_str())).unwrap_err();
        assert!(err.contains("MUSE_BIN"));

        let bad = tmp.join("does-not-exist");
        let err2 = resolve_cli_bin_with(Some(bad.to_str().unwrap()), Some(tmp.as_os_str())).unwrap_err();
        assert!(err2.contains("MUSE_BIN"));

        let _ = fs::remove_dir_all(&tmp);
    }
}
