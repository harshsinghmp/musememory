use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRegistry {
    projects: Option<Vec<RawProjectEntry>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawProjectEntry {
    name: Option<String>,
    path: Option<String>,
    memory_dir: Option<String>,
    scope: Option<String>,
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

/// Read-only store inspection matching `inspectProjectStore`:
/// - Never creates `.memory/` or opens SQLite.
/// - Never follows symlinks when checking the store directory or counting `.yaml`/`.yml` files.
pub fn inspect_project_store(memory_dir: &Path) -> (ProjectStatus, usize) {
    let Ok(mem_meta) = fs::symlink_metadata(memory_dir) else {
        return (ProjectStatus::Missing, 0);
    };
    if !mem_meta.file_type().is_dir() {
        return (ProjectStatus::Missing, 0);
    }

    let memories_dir = memory_dir.join("memories");
    let Ok(memories_meta) = fs::symlink_metadata(&memories_dir) else {
        return (ProjectStatus::Ready, 0);
    };
    if !memories_meta.file_type().is_dir() {
        return (ProjectStatus::Ready, 0);
    }

    let Ok(entries) = fs::read_dir(&memories_dir) else {
        return (ProjectStatus::Ready, 0);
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

    (ProjectStatus::Ready, count)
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
