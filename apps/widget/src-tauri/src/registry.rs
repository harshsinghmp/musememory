use crate::cli::resolve_cli_bin;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProjectStatus {
    Ready,
    Missing,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectItem {
    pub name: String,
    pub path: String,
    pub memory_dir: String,
    pub scope: String,
    pub status: ProjectStatus,
    pub memory_count: usize,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RawRegistry {
    #[serde(default)]
    pub(crate) version: Option<u32>,
    #[serde(default)]
    pub(crate) projects: Option<Vec<RawProjectEntry>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RawProjectEntry {
    pub(crate) name: Option<String>,
    pub(crate) path: Option<String>,
    pub(crate) memory_dir: Option<String>,
    pub(crate) scope: Option<String>,
}

/// Resolve registry path matching `src/projects/registry.ts`:
/// `MUSE_PROJECTS_REGISTRY` -> `XDG_CONFIG_HOME/musememory/projects.json` -> `HOME/.config/musememory/projects.json`.
pub fn resolve_registry_path_with(
    muse_registry: Option<&str>,
    xdg_config: Option<&str>,
    home: Option<&str>,
) -> PathBuf {
    if let Some(custom) = muse_registry.map(str::trim).filter(|s| !s.is_empty()) {
        return PathBuf::from(custom);
    }
    let config_root = xdg_config
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let home_dir = home
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/"));
            home_dir.join(".config")
        });
    config_root.join("musememory").join("projects.json")
}

pub fn resolve_registry_path() -> PathBuf {
    let muse_registry = env::var("MUSE_PROJECTS_REGISTRY").ok();
    let xdg_config = env::var("XDG_CONFIG_HOME").ok();
    let home = env::var("HOME")
        .or_else(|_| env::var("USERPROFILE"))
        .ok();
    resolve_registry_path_with(
        muse_registry.as_deref(),
        xdg_config.as_deref(),
        home.as_deref(),
    )
}

/// Parse `memoryCount` from `musememory doctor <memory_dir> --json` output.
pub fn parse_doctor_memory_count(raw_json: &str) -> Option<usize> {
    let val: serde_json::Value = serde_json::from_str(raw_json).ok()?;
    let n = val.get("memoryCount")?.as_u64()?;
    usize::try_from(n).ok()
}

fn query_db_memory_count_readonly(memory_dir: &Path) -> Option<usize> {
    let bin = resolve_cli_bin().ok()?;
    let dir_str = memory_dir.to_str()?;
    let output = Command::new(bin)
        .args(["doctor", dir_str, "--json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_doctor_memory_count(&stdout)
}

fn count_legacy_yaml_files(memory_dir: &Path) -> usize {
    let memories_dir = memory_dir.join("memories");
    let Ok(memories_meta) = fs::symlink_metadata(&memories_dir) else {
        return 0;
    };
    if !memories_meta.file_type().is_dir() {
        return 0;
    }
    let Ok(entries) = fs::read_dir(&memories_dir) else {
        return 0;
    };
    let mut count = 0usize;
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        // `DirEntry::file_type()` never follows symlinks; skip symlinks and subdirectories.
        if !ft.is_file() {
            continue;
        }
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if name_str.ends_with(".yaml") || name_str.ends_with(".yml") {
            count += 1;
        }
    }
    count
}

/// Read-only store inspection:
/// - Never creates `.memory/` or mutates SQLite / POSIX ACL masks.
/// - Never follows symlinks when checking store directories or DB/YAML files.
/// - Reads `memoryCount` via `musememory doctor <memory_dir> --json` for Blood-native
///   `memory.blood.db` or legacy `memory.db`, falling back to `.yaml`/`.yml` counts.
pub fn inspect_project_store(memory_dir: &Path) -> (ProjectStatus, usize) {
    let Ok(mem_meta) = fs::symlink_metadata(memory_dir) else {
        return (ProjectStatus::Missing, 0);
    };
    if !mem_meta.file_type().is_dir() {
        return (ProjectStatus::Missing, 0);
    }

    let has_db = ["memory.blood.db", "memory.db"].iter().any(|name| {
        fs::symlink_metadata(memory_dir.join(name))
            .map(|m| m.file_type().is_file())
            .unwrap_or(false)
    });
    if has_db {
        if let Some(count) = query_db_memory_count_readonly(memory_dir) {
            return (ProjectStatus::Ready, count);
        }
    }

    (ProjectStatus::Ready, count_legacy_yaml_files(memory_dir))
}

/// Parse `~/.config/musememory/projects.json`, treating malformed JSON as empty,
/// validating that project paths are absolute and exist on disk, and inspecting stores read-only.
pub fn parse_registry_json(raw: &str) -> Vec<ProjectItem> {
    let Ok(parsed) = serde_json::from_str::<RawRegistry>(raw) else {
        return Vec::new();
    };
    let Some(entries) = parsed.projects else {
        return Vec::new();
    };

    let mut seen = HashSet::new();
    let mut items = Vec::new();

    for entry in entries {
        let (Some(name), Some(path_str), Some(mem_str)) =
            (entry.name, entry.path, entry.memory_dir)
        else {
            continue;
        };
        let name = name.trim().to_string();
        if name.is_empty() {
            continue;
        }
        let path = Path::new(&path_str);
        let mem_dir = Path::new(&mem_str);
        if !path.is_absolute() || !mem_dir.is_absolute() || !path.is_dir() {
            continue;
        }
        if !seen.insert(mem_str.clone()) {
            continue;
        }

        let scope = match entry.scope.as_deref() {
            Some("global") => "global".to_string(),
            _ => "project".to_string(),
        };
        let (status, memory_count) = inspect_project_store(mem_dir);

        items.push(ProjectItem {
            name,
            path: path_str,
            memory_dir: mem_str,
            scope,
            status,
            memory_count,
        });
    }

    items.sort_by(|a, b| a.name.cmp(&b.name));
    items
}

pub fn list_projects_from_path(registry_path: &Path) -> Vec<ProjectItem> {
    let Ok(raw) = fs::read_to_string(registry_path) else {
        return Vec::new();
    };
    parse_registry_json(&raw)
}

pub fn list_projects() -> (PathBuf, Vec<ProjectItem>) {
    let reg_path = resolve_registry_path();
    let items = list_projects_from_path(&reg_path);
    (reg_path, items)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = env::temp_dir().join(format!(
            "muse-widget-reg-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn malformed_json_returns_empty() {
        assert!(parse_registry_json("{not valid json").is_empty());
        assert!(parse_registry_json("{\"version\":1}").is_empty());
        assert!(parse_registry_json("[]").is_empty());
    }

    #[test]
    fn parses_blood_doctor_memory_count() {
        assert_eq!(
            parse_doctor_memory_count(r#"{"healthy":true,"schemaVersion":1001,"memoryCount":42}"#),
            Some(42)
        );
        assert_eq!(parse_doctor_memory_count(r#"{"healthy":true}"#), None);
        assert_eq!(parse_doctor_memory_count("not-json"), None);
    }

    #[test]
    fn detects_blood_native_db_store_as_ready() {
        let tmp = make_temp_dir("blood-db");
        let mem_dir = tmp.join(".memory");
        fs::create_dir_all(&mem_dir).unwrap();
        File::create(mem_dir.join("memory.blood.db")).unwrap();

        let (status, _count) = inspect_project_store(&mem_dir);
        assert_eq!(status, ProjectStatus::Ready);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn parses_ready_missing_and_validates_paths() {
        let tmp = make_temp_dir("parse");
        let ready_proj = tmp.join("alpha");
        let missing_proj = tmp.join("beta");
        let ghost_proj = tmp.join("does-not-exist");

        fs::create_dir_all(ready_proj.join(".memory").join("memories")).unwrap();
        fs::create_dir_all(&missing_proj).unwrap();

        File::create(ready_proj.join(".memory").join("memories").join("m_1.yaml")).unwrap();
        File::create(ready_proj.join(".memory").join("memories").join("m_2.yml")).unwrap();
        File::create(ready_proj.join(".memory").join("memories").join("ignore.txt")).unwrap();

        let payload = serde_json::json!({
            "version": 1,
            "projects": [
                {
                    "name": "beta",
                    "path": missing_proj,
                    "memoryDir": missing_proj.join(".memory"),
                    "scope": "project"
                },
                {
                    "name": "alpha",
                    "path": ready_proj,
                    "memoryDir": ready_proj.join(".memory"),
                    "scope": "project"
                },
                {
                    "name": "relative",
                    "path": "relative/path",
                    "memoryDir": "relative/path/.memory",
                    "scope": "project"
                },
                {
                    "name": "ghost",
                    "path": ghost_proj,
                    "memoryDir": ghost_proj.join(".memory"),
                    "scope": "project"
                }
            ]
        });

        let items = parse_registry_json(&payload.to_string());
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].name, "alpha");
        assert_eq!(items[0].status, ProjectStatus::Ready);
        assert_eq!(items[0].memory_count, 2);
        assert_eq!(items[1].name, "beta");
        assert_eq!(items[1].status, ProjectStatus::Missing);
        assert_eq!(items[1].memory_count, 0);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn inspect_never_follows_symlinks_for_counting() {
        use std::os::unix::fs::symlink;

        let tmp = make_temp_dir("symlink");
        let mem_dir = tmp.join("proj").join(".memory");
        let memories_dir = mem_dir.join("memories");
        let outside = tmp.join("outside");
        fs::create_dir_all(&memories_dir).unwrap();
        fs::create_dir_all(&outside).unwrap();

        let real_yaml = memories_dir.join("real.yaml");
        let outside_yaml = outside.join("secret.yaml");
        File::create(&real_yaml).unwrap();
        File::create(&outside_yaml).unwrap();
        symlink(&outside_yaml, memories_dir.join("linked.yaml")).unwrap();

        let (status, count) = inspect_project_store(&mem_dir);
        assert_eq!(status, ProjectStatus::Ready);
        assert_eq!(count, 1);

        let symlinked_mem = tmp.join("sym-mem");
        symlink(&mem_dir, &symlinked_mem).unwrap();
        let (sym_status, sym_count) = inspect_project_store(&symlinked_mem);
        assert_eq!(sym_status, ProjectStatus::Missing);
        assert_eq!(sym_count, 0);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn resolves_registry_path_precedence() {
        assert_eq!(
            resolve_registry_path_with(
                Some("/tmp/custom.json"),
                Some("/tmp/xdg"),
                Some("/home/u")
            ),
            PathBuf::from("/tmp/custom.json")
        );
        assert_eq!(
            resolve_registry_path_with(None, Some("/tmp/xdg"), Some("/home/u")),
            PathBuf::from("/tmp/xdg/musememory/projects.json")
        );
        assert_eq!(
            resolve_registry_path_with(None, None, Some("/home/u")),
            PathBuf::from("/home/u/.config/musememory/projects.json")
        );
    }
}
