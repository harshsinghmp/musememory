use crate::registry::{resolve_registry_path, RawProjectEntry, RawRegistry};
use std::env;
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};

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

/// Atomically register a project directory in `~/.config/musememory/projects.json`
/// without requiring the legacy `musememory projects add` CLI command.
pub fn run_projects_add_at(registry_path: &Path, folder_path: &Path) -> Result<String, String> {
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
    let path_str = folder_path
        .to_str()
        .ok_or_else(|| "Project path contains invalid UTF-8".to_string())?;
    let mem_dir = folder_path.join(".memory");
    let mem_str = mem_dir
        .to_str()
        .ok_or_else(|| "Memory directory path contains invalid UTF-8".to_string())?;
    let name = folder_path
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("project")
        .to_string();

    let mut reg = match fs::read_to_string(registry_path) {
        Ok(raw) => serde_json::from_str::<RawRegistry>(&raw).unwrap_or_default(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => RawRegistry {
            version: Some(1),
            projects: Some(Vec::new()),
        },
        Err(e) => {
            return Err(format!(
                "Failed to read registry {}: {e}",
                registry_path.display()
            ));
        }
    };
    if reg.version.is_none() {
        reg.version = Some(1);
    }
    let projects = reg.projects.get_or_insert_with(Vec::new);
    if !projects
        .iter()
        .any(|p| p.memory_dir.as_deref() == Some(mem_str))
    {
        projects.push(RawProjectEntry {
            name: Some(name.clone()),
            path: Some(path_str.to_string()),
            memory_dir: Some(mem_str.to_string()),
            scope: Some("project".to_string()),
        });
    }

    if let Some(parent) = registry_path.parent() {
        fs::create_dir_all(parent).map_err(|e| {
            format!(
                "Failed to create registry dir {}: {e}",
                parent.display()
            )
        })?;
    }
    let json = serde_json::to_string_pretty(&reg)
        .map_err(|e| format!("Failed to serialize projects registry: {e}"))?;
    let tmp = registry_path.with_extension(format!("json.tmp.{}", std::process::id()));
    fs::write(&tmp, format!("{json}\n"))
        .map_err(|e| format!("Failed to write temp registry {}: {e}", tmp.display()))?;
    fs::rename(&tmp, registry_path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!(
            "Failed to replace registry {}: {e}",
            registry_path.display()
        )
    })?;
    Ok(format!("Registered project {name} ({path_str})"))
}

pub fn run_projects_add(folder_path: &Path) -> Result<String, String> {
    let reg_path = resolve_registry_path();
    run_projects_add_at(&reg_path, folder_path)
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

    #[test]
    fn registers_and_deduplicates_project_in_registry_json() {
        let tmp = make_temp_dir("reg-add");
        let reg = tmp.join("cfg").join("projects.json");
        let proj = tmp.join("my-app");
        fs::create_dir_all(&proj).unwrap();

        run_projects_add_at(&reg, &proj).unwrap();
        run_projects_add_at(&reg, &proj).unwrap();

        let raw = fs::read_to_string(&reg).unwrap();
        let items = crate::registry::parse_registry_json(&raw);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].name, "my-app");
        assert_eq!(items[0].path, proj.to_string_lossy());

        let _ = fs::remove_dir_all(&tmp);
    }
}
