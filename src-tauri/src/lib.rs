mod media;
mod menu;
mod storage;

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;

struct PrintJob {
    dir: PathBuf,
    count: usize,
}

#[derive(Default)]
struct AppState {
    dirty_windows: Mutex<HashSet<String>>,
    pending_files: Mutex<HashMap<String, String>>,
    cold_open_files: Mutex<Vec<String>>,
    blobs: Mutex<HashMap<String, Vec<u8>>>,
    print_jobs: Mutex<HashMap<String, PrintJob>>,
    window_counter: AtomicU64,
    blob_counter: AtomicU64,
}

impl AppState {
    fn put_blob(&self, bytes: Vec<u8>) -> String {
        let id = self.blob_counter.fetch_add(1, Ordering::Relaxed) + 1;
        let key = format!("b{id}");
        if let Ok(mut map) = self.blobs.lock() {
            // Keep memory bounded if an abandoned token somehow remains.
            if map.len() > 32 {
                map.clear();
            }
            map.insert(key.clone(), bytes);
        }
        key
    }

    fn take_blob(&self, token: &str) -> Option<Vec<u8>> {
        self.blobs.lock().ok().and_then(|mut map| map.remove(token))
    }
}

#[derive(Serialize)]
struct LoadedFileMeta {
    path: String,
    name: String,
    kind: String,
    size: u64,
    mtime: u64,
    mime: Option<String>,
    #[serde(rename = "blobToken")]
    blob_token: String,
}

#[derive(Serialize)]
struct FetchedImageMeta {
    name: String,
    mime: String,
    size: usize,
    #[serde(rename = "blobToken")]
    blob_token: String,
}

#[derive(Serialize)]
struct SaveResult {
    canceled: bool,
    path: Option<String>,
    bytes: usize,
}

#[derive(Serialize)]
struct PrintStartResult {
    #[serde(rename = "jobId")]
    job_id: String,
}

#[derive(Serialize)]
struct PrintFinishResult {
    success: bool,
    #[serde(rename = "failureReason")]
    failure_reason: String,
}

fn parse_file_argv(args: &[String]) -> Option<String> {
    for arg in args.iter().skip(1) {
        if arg.is_empty() || arg.starts_with('-') {
            continue;
        }
        let path = Path::new(arg);
        if path.is_file() {
            if let Ok(abs) = fs::canonicalize(path) {
                return Some(abs.to_string_lossy().to_string());
            }
            return Some(arg.clone());
        }
    }
    None
}

pub fn create_app_window(app: &AppHandle, file_path: Option<String>) -> tauri::Result<tauri::WebviewWindow> {
    let state = app.state::<AppState>();
    let num = state.window_counter.fetch_add(1, Ordering::Relaxed) + 1;
    let label = format!("win-{num}");

    if let Some(fp) = file_path {
        if let Ok(mut map) = state.pending_files.lock() {
            map.insert(label.clone(), fp);
        }
    }

    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("TooSee")
        .inner_size(1240.0, 840.0)
        .min_inner_size(760.0, 520.0)
        .visible(false);

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }

    let win = builder.build()?;
    Ok(win)
}

pub fn open_file_dialog_for_focused(app: &AppHandle) {
    let mut all_exts: Vec<&str> = Vec::with_capacity(media::PDF_EXTS.len() + media::IMAGE_EXTS.len());
    all_exts.extend_from_slice(media::PDF_EXTS);
    all_exts.extend_from_slice(media::IMAGE_EXTS);

    let chosen = app
        .dialog()
        .file()
        .set_title("열기")
        .add_filter("PDF 및 이미지", &all_exts)
        .add_filter("PDF 문서", media::PDF_EXTS)
        .add_filter("이미지", media::IMAGE_EXTS)
        .blocking_pick_file();

    if let Some(file_path) = chosen.and_then(|fp| fp.into_path().ok()) {
        let path_str = file_path.to_string_lossy().to_string();
        if let Some(win) = menu::focused_webview_window(app) {
            let _ = win.emit("open-path", path_str);
            let _ = win.set_focus();
        } else {
            let _ = create_app_window(app, Some(path_str));
        }
    }
}

/* ------------------------------------------------------------------ */
/* Tauri Commands                                                      */
/* ------------------------------------------------------------------ */

#[tauri::command]
fn renderer_ready(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Option<String> {
    let _ = window.show();
    let _ = window.set_focus();

    let label = window.label().to_string();
    let mut file_path = state
        .pending_files
        .lock()
        .ok()
        .and_then(|mut map| map.remove(&label));

    if file_path.is_none() {
        if let Ok(mut queue) = state.cold_open_files.lock() {
            if !queue.is_empty() {
                file_path = Some(queue.remove(0));
            }
        }
    }

    if let Some(ref fp) = file_path {
        storage::remember_recent(&app, fp);
        menu::refresh_menu(&app);
    }

    file_path
}

#[tauri::command]
async fn open_dialog(app: AppHandle) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut all_exts: Vec<&str> = Vec::with_capacity(media::PDF_EXTS.len() + media::IMAGE_EXTS.len());
        all_exts.extend_from_slice(media::PDF_EXTS);
        all_exts.extend_from_slice(media::IMAGE_EXTS);

        app.dialog()
            .file()
            .set_title("열기")
            .add_filter("PDF 및 이미지", &all_exts)
            .add_filter("PDF 문서", media::PDF_EXTS)
            .add_filter("이미지", media::IMAGE_EXTS)
            .blocking_pick_file()
            .and_then(|fp| fp.into_path().ok())
            .map(|p| p.to_string_lossy().to_string())
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
async fn open_image_dialog(app: AppHandle) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("페이지로 삽입할 이미지 선택")
            .add_filter("이미지", media::IMAGE_EXTS)
            .blocking_pick_files()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|fp| fp.into_path().ok())
            .map(|p| p.to_string_lossy().to_string())
            .collect()
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn load_file_meta(
    app: AppHandle,
    state: State<'_, AppState>,
    file_path: String,
    remember: Option<bool>,
) -> Result<LoadedFileMeta, String> {
    let (meta, bytes) = tauri::async_runtime::spawn_blocking(move || {
        let path = PathBuf::from(&file_path);
        let resolved = fs::canonicalize(&path).unwrap_or(path);
        let kind = media::kind_of_path(&resolved)
            .ok_or_else(|| "지원하지 않는 파일 형식입니다.".to_string())?;
        let stat = fs::metadata(&resolved)
            .map_err(|e| format!("파일 정보를 읽을 수 없습니다: {e}"))?;
        if !stat.is_file() {
            return Err("파일이 아닙니다.".to_string());
        }
        if stat.len() > media::MAX_FILE_BYTES {
            return Err("파일이 너무 큽니다 (최대 512MB).".to_string());
        }

        let ext = media::ext_of(&resolved);
        let raw_bytes = fs::read(&resolved).map_err(|e| format!("파일을 읽을 수 없습니다: {e}"))?;
        let (final_bytes, mime) = if kind == "image" {
            let (b, m) = media::normalize_image_bytes(&ext, Some(&resolved), raw_bytes)?;
            (b, Some(m))
        } else {
            (raw_bytes, None)
        };

        let mtime = stat
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        let name = resolved
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("문서")
            .to_string();

        let resolved_str = resolved.to_string_lossy().to_string();
        Ok::<_, String>((
            (resolved_str, name, kind.to_string(), stat.len(), mtime, mime),
            final_bytes,
        ))
    })
    .await
    .map_err(|e| format!("파일 로드 작업 오류: {e}"))??;

    let (resolved_str, name, kind, size, mtime, mime) = meta;
    if remember.unwrap_or(true) {
        storage::remember_recent(&app, &resolved_str);
        menu::refresh_menu(&app);
    }
    let blob_token = state.put_blob(bytes);

    Ok(LoadedFileMeta {
        path: resolved_str,
        name,
        kind,
        size,
        mtime,
        mime,
        blob_token,
    })
}

#[tauri::command]
async fn fetch_image_url(
    state: State<'_, AppState>,
    url: String,
) -> Result<FetchedImageMeta, String> {
    let fetched = tauri::async_runtime::spawn_blocking(move || media::fetch_image_from_url(&url))
        .await
        .map_err(|e| format!("이미지 다운로드 작업 오류: {e}"))??;

    let size = fetched.bytes.len();
    let blob_token = state.put_blob(fetched.bytes);
    Ok(FetchedImageMeta {
        name: fetched.name,
        mime: fetched.mime,
        size,
        blob_token,
    })
}

#[tauri::command]
fn take_blob(state: State<'_, AppState>, token: String) -> Result<Response, String> {
    let bytes = state
        .take_blob(&token)
        .ok_or_else(|| "임시 파일 버퍼가 만료되었습니다.".to_string())?;
    Ok(Response::new(bytes))
}

fn header_decoded(req: &Request<'_>, name: &str) -> Option<String> {
    let raw = req.headers().get(name)?.to_str().ok()?;
    let decoded = url::form_urlencoded::parse(format!("v={raw}").as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| raw.to_string());
    if decoded.is_empty() {
        None
    } else {
        Some(decoded)
    }
}

#[tauri::command]
async fn save_bytes(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    request: Request<'_>,
) -> Result<SaveResult, String> {
    let bytes = match request.body() {
        InvokeBody::Raw(data) => data.clone(),
        InvokeBody::Json(_) => return Err("바이너리 본문이 필요합니다.".to_string()),
    };

    let target_path = header_decoded(&request, "x-target-path");
    let default_name = header_decoded(&request, "x-default-name").unwrap_or_else(|| "문서.pdf".to_string());
    let kind = header_decoded(&request, "x-kind").unwrap_or_else(|| "pdf".to_string());
    let format = header_decoded(&request, "x-format").unwrap_or_else(|| "png".to_string());

    let app_clone = app.clone();
    let resolved_target: Option<PathBuf> = if let Some(tp) = target_path {
        Some(PathBuf::from(tp))
    } else {
        let kind_c = kind.clone();
        let fmt_c = format.clone();
        let def_c = default_name.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let mut dialog = app_clone.dialog().file().set_file_name(&def_c);
            if kind_c == "pdf" {
                dialog = dialog
                    .set_title("PDF로 저장")
                    .add_filter("PDF 문서", &["pdf"]);
                if let Ok(dir) = app_clone.path().document_dir() {
                    dialog = dialog.set_directory(dir);
                }
            } else {
                let (label, exts): (&str, &[&str]) = if fmt_c == "jpeg" {
                    ("JPEG 이미지", &["jpg", "jpeg"])
                } else {
                    ("PNG 이미지", &["png"])
                };
                dialog = dialog.set_title("이미지로 내보내기").add_filter(label, exts);
                if let Ok(dir) = app_clone.path().picture_dir() {
                    dialog = dialog.set_directory(dir);
                }
            }
            dialog.blocking_save_file().and_then(|fp| fp.into_path().ok())
        })
        .await
        .map_err(|e| format!("저장 대화상자 오류: {e}"))?
    };

    let Some(target) = resolved_target else {
        return Ok(SaveResult {
            canceled: true,
            path: None,
            bytes: 0,
        });
    };

    let byte_len = bytes.len();
    let target_clone = target.clone();
    tauri::async_runtime::spawn_blocking(move || storage::write_atomic(&target_clone, &bytes))
        .await
        .map_err(|e| format!("저장 작업 오류: {e}"))??;

    let path_str = target.to_string_lossy().to_string();
    storage::remember_recent(&app, &path_str);
    menu::refresh_menu(&app);

    if let Ok(mut dirty) = state.dirty_windows.lock() {
        dirty.remove(window.label());
    }

    Ok(SaveResult {
        canceled: false,
        path: Some(path_str),
        bytes: byte_len,
    })
}

#[tauri::command]
fn list_recents(app: AppHandle) -> Vec<String> {
    storage::read_recents(&app)
}

#[tauri::command]
fn set_window_title(window: tauri::WebviewWindow, title: String) {
    let _ = window.set_title(if title.is_empty() { "TooSee" } else { &title });
}

#[tauri::command]
fn set_window_dirty(window: tauri::WebviewWindow, state: State<'_, AppState>, dirty: bool) {
    if let Ok(mut set) = state.dirty_windows.lock() {
        if dirty {
            set.insert(window.label().to_string());
        } else {
            set.remove(window.label());
        }
    }
}

#[tauri::command]
fn close_forced(window: tauri::WebviewWindow, state: State<'_, AppState>) {
    if let Ok(mut set) = state.dirty_windows.lock() {
        set.remove(window.label());
    }
    let _ = window.destroy();
}

#[tauri::command]
fn show_in_folder(file_path: String) -> Result<(), String> {
    storage::show_in_folder(&file_path)
}

#[tauri::command]
fn print_start(state: State<'_, AppState>) -> Result<PrintStartResult, String> {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let job_id = format!("p{ts}");
    let dir = std::env::temp_dir().join(format!("toosee-print-{}-{ts}", std::process::id()));
    fs::create_dir_all(&dir).map_err(|e| format!("인쇄 임시 폴더 생성 실패: {e}"))?;

    if let Ok(mut jobs) = state.print_jobs.lock() {
        jobs.insert(job_id.clone(), PrintJob { dir, count: 0 });
    }
    Ok(PrintStartResult { job_id })
}

#[tauri::command]
fn print_add_page(state: State<'_, AppState>, request: Request<'_>) -> Result<bool, String> {
    let bytes = match request.body() {
        InvokeBody::Raw(data) => data,
        InvokeBody::Json(_) => return Ok(false),
    };
    let Some(job_id) = header_decoded(&request, "x-job-id") else {
        return Ok(false);
    };
    let index: usize = header_decoded(&request, "x-page-index")
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);

    let mut jobs = state
        .print_jobs
        .lock()
        .map_err(|_| "인쇄 상태 잠금 오류".to_string())?;
    let Some(job) = jobs.get_mut(&job_id) else {
        return Ok(false);
    };

    let filename = format!("{:05}.jpg", index + 1);
    fs::write(job.dir.join(filename), bytes).map_err(|e| format!("인쇄 페이지 쓰기 실패: {e}"))?;
    job.count = job.count.max(index + 1);
    Ok(true)
}

#[tauri::command]
async fn print_finish(
    app: AppHandle,
    state: State<'_, AppState>,
    job_id: String,
) -> Result<PrintFinishResult, String> {
    let job = state
        .print_jobs
        .lock()
        .ok()
        .and_then(|mut jobs| jobs.remove(&job_id));

    let Some(job) = job else {
        return Ok(PrintFinishResult {
            success: false,
            failure_reason: "job-not-found".to_string(),
        });
    };

    let mut figures = String::new();
    for i in 1..=job.count {
        let p = job.dir.join(format!("{i:05}.jpg"));
        if p.is_file() {
            if let Ok(raw) = fs::read(&p) {
                let b64 = base64_encode(&raw);
                figures.push_str(&format!(
                    "<figure class=\"sheet\"><img src=\"data:image/jpeg;base64,{b64}\" alt=\"\"></figure>"
                ));
            }
        }
    }

    let html = format!(
        "<!doctype html><html lang=\"ko\"><head><meta charset=\"utf-8\"><title>TooSee Print</title>\
         <style>\
         @page {{ size: A4; margin: 0; }}\
         html, body {{ margin: 0; padding: 0; background: #fff; }}\
         .sheet {{ margin: 0; width: 100%; height: 100vh; display: flex; align-items: center; justify-content: center; overflow: hidden; break-after: page; page-break-after: always; }}\
         .sheet:last-child {{ break-after: auto; page-break-after: auto; }}\
         .sheet img {{ display: block; max-width: 100%; max-height: 100%; width: auto; height: auto; object-fit: contain; }}\
         </style></head><body>{figures}</body></html>"
    );

    let html_path = job.dir.join("print.html");
    let _ = fs::write(&html_path, html);

    // Trigger OS print dialog via a hidden print WebviewWindow
    let print_label = format!("print-{}", job_id);
    let url = url::Url::from_file_path(&html_path)
        .map_err(|_| "인쇄 파일 URL 생성 실패".to_string())?;

    let print_win = WebviewWindowBuilder::new(&app, &print_label, WebviewUrl::External(url))
        .title("TooSee Print")
        .inner_size(900.0, 1200.0)
        .visible(false)
        .build()
        .map_err(|e| format!("인쇄 창 생성 실패: {e}"))?;

    // Give the WebView a moment to decode data-URI images before invoking native print dialog
    std::thread::sleep(std::time::Duration::from_millis(350));
    let print_res = print_win.print();

    let dir_cleanup = job.dir.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(90));
        let _ = print_win.destroy();
        let _ = fs::remove_dir_all(&dir_cleanup);
    });

    match print_res {
        Ok(()) => Ok(PrintFinishResult {
            success: true,
            failure_reason: String::new(),
        }),
        Err(err) => Ok(PrintFinishResult {
            success: false,
            failure_reason: err.to_string(),
        }),
    }
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

/* ------------------------------------------------------------------ */
/* App Runner                                                          */
/* ------------------------------------------------------------------ */

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        .manage(AppState::default())
        .plugin(tauri_plugin_dialog::init());

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(fp) = parse_file_argv(&argv) {
                let _ = create_app_window(app, Some(fp));
            } else if let Some(win) = menu::focused_webview_window(app) {
                let _ = win.unminimize();
                let _ = win.set_focus();
            } else {
                let _ = create_app_window(app, None);
            }
        }));
    }

    let app = builder
        .setup(|app| {
            let handle = app.handle().clone();
            let app_menu = menu::build_app_menu(&handle)?;
            app.set_menu(app_menu)?;
            app.on_menu_event(|app_handle, event| {
                menu::handle_menu_event(app_handle, event);
            });

            // Prune stale drag/print temp files in background
            std::thread::spawn(storage::prune_temp_caches);

            // Capture startup CLI file argument for the main window
            let args: Vec<String> = std::env::args().collect();
            if let Some(startup_file) = parse_file_argv(&args) {
                let state = app.state::<AppState>();
                if let Ok(mut map) = state.pending_files.lock() {
                    map.insert("main".to_string(), startup_file);
                };
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                let is_dirty = state
                    .dirty_windows
                    .lock()
                    .map(|set| set.contains(window.label()))
                    .unwrap_or(false);
                if is_dirty {
                    api.prevent_close();
                    let _ = window.emit("confirm-close", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            renderer_ready,
            open_dialog,
            open_image_dialog,
            load_file_meta,
            fetch_image_url,
            take_blob,
            save_bytes,
            list_recents,
            set_window_title,
            set_window_dirty,
            close_forced,
            show_in_folder,
            print_start,
            print_add_page,
            print_finish,
        ])
        .build(tauri::generate_context!())
        .expect("error while building TooSee application");

    app.run(|app_handle, event| {
        #[cfg(target_os = "macos")]
        match event {
            RunEvent::Opened { urls } => {
                let paths: Vec<String> = urls
                    .into_iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.to_string_lossy().to_string())
                    .collect();

                if paths.is_empty() {
                    return;
                }

                let main_ready = app_handle
                    .get_webview_window("main")
                    .map(|w| w.is_visible().unwrap_or(false))
                    .unwrap_or(false);

                if !main_ready {
                    let state = app_handle.state::<AppState>();
                    if let Ok(mut queue) = state.cold_open_files.lock() {
                        queue.extend(paths);
                    };
                } else {
                    for p in paths {
                        let _ = create_app_window(app_handle, Some(p));
                    }
                }
            }
            RunEvent::Reopen {
                has_visible_windows,
                ..
            } => {
                if !has_visible_windows {
                    let _ = create_app_window(app_handle, None);
                }
            }
            _ => {}
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app_handle, event);
    });
}
