use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager};

pub fn recent_file_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|d| d.join("recent-documents.json"))
}

pub fn read_recents(app: &AppHandle) -> Vec<String> {
    let Some(path) = recent_file_path(app) else {
        return Vec::new();
    };
    let Ok(raw) = fs::read_to_string(&path) else {
        return Vec::new();
    };
    let Ok(list) = serde_json::from_str::<Vec<String>>(&raw) else {
        return Vec::new();
    };
    list.into_iter()
        .filter(|p| Path::new(p).is_file())
        .take(12)
        .collect()
}

pub fn remember_recent(app: &AppHandle, file_path: &str) {
    let Some(path) = recent_file_path(app) else {
        return;
    };
    let mut list: Vec<String> = read_recents(app)
        .into_iter()
        .filter(|p| p != file_path)
        .collect();
    list.insert(0, file_path.to_string());
    list.truncate(12);
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(&list) {
        let _ = fs::write(&path, json);
    }
}

pub fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| "저장 경로의 상위 폴더를 확인할 수 없습니다.".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("폴더 생성 실패: {e}"))?;

    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("document");
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = parent.join(format!(".{file_name}.{}.{ts}.tmp", std::process::id()));

    fs::write(&tmp, bytes).map_err(|e| format!("임시 파일 쓰기 실패: {e}"))?;

    if let Err(err) = fs::rename(&tmp, target) {
        // On Windows, renaming over an existing/read-only file may fail with PermissionDenied / AlreadyExists.
        #[cfg(target_os = "windows")]
        {
            let _ = fs::remove_file(target);
            if let Err(err2) = fs::rename(&tmp, target) {
                let _ = fs::remove_file(&tmp);
                return Err(format!("파일 저장 실패: {err2}"));
            }
            return Ok(());
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = fs::remove_file(&tmp);
            return Err(format!("파일 저장 실패: {err}"));
        }
    }
    Ok(())
}

pub fn drag_cache_dir() -> PathBuf {
    std::env::temp_dir().join("toosee-drag")
}

pub fn prune_temp_caches() {
    let cutoff = SystemTime::now()
        .checked_sub(Duration::from_secs(24 * 60 * 60))
        .unwrap_or(UNIX_EPOCH);

    let drag_dir = drag_cache_dir();
    if let Ok(entries) = fs::read_dir(&drag_dir) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                if let Ok(modified) = meta.modified() {
                    if modified < cutoff {
                        let _ = fs::remove_dir_all(entry.path());
                    }
                }
            }
        }
    }

    if let Ok(entries) = fs::read_dir(std::env::temp_dir()) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            if let Some(s) = name.to_str() {
                if s.starts_with("toosee-print-") {
                    if let Ok(meta) = entry.metadata() {
                        if let Ok(modified) = meta.modified() {
                            if modified < cutoff {
                                let _ = fs::remove_dir_all(entry.path());
                            }
                        }
                    }
                }
            }
        }
    }
}

pub fn show_in_folder(file_path: &str) -> Result<(), String> {
    let path = Path::new(file_path);
    if !path.exists() {
        return Err("파일이 존재하지 않습니다.".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Finder 열기 실패: {e}"))?;
        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(format!("/select,{}", path.display()))
            .spawn()
            .map_err(|e| format!("탐색기 열기 실패: {e}"))?;
        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        let dir = path.parent().unwrap_or(path);
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("파일 관리자 열기 실패: {e}"))?;
        Ok(())
    }
}
