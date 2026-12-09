use std::path::Path;

use tauri::menu::{Menu, MenuBuilder, MenuEvent, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

use crate::{create_app_window, open_file_dialog_for_focused, storage};

pub fn build_app_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let recents = storage::read_recents(app);
    let mut recent_sub = SubmenuBuilder::new(app, "최근 사용 열기");
    if recents.is_empty() {
        let empty = MenuItemBuilder::with_id("recent:empty", "최근 문서 없음")
            .enabled(false)
            .build(app)?;
        recent_sub = recent_sub.item(&empty);
    } else {
        for (idx, file_path) in recents.iter().enumerate() {
            let label = Path::new(file_path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(file_path);
            let item = MenuItemBuilder::with_id(format!("recent:{idx}"), label).build(app)?;
            recent_sub = recent_sub.item(&item);
        }
    }
    let recent_menu = recent_sub.build()?;

    let file_menu = SubmenuBuilder::new(app, "파일")
        .item(&MenuItemBuilder::with_id("file:new", "새 윈도우").accelerator("CmdOrCtrl+N").build(app)?)
        .item(&MenuItemBuilder::with_id("file:open", "열기…").accelerator("CmdOrCtrl+O").build(app)?)
        .item(&recent_menu)
        .separator()
        .item(&MenuItemBuilder::with_id("action:save", "저장").accelerator("CmdOrCtrl+S").build(app)?)
        .item(&MenuItemBuilder::with_id("action:save-as", "다른 이름으로 저장…").accelerator("CmdOrCtrl+Shift+S").build(app)?)
        .item(&MenuItemBuilder::with_id("action:export-pdf", "PDF로 내보내기…").build(app)?)
        .item(&MenuItemBuilder::with_id("action:export-image", "이미지로 내보내기…").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("action:print", "프린트…").accelerator("CmdOrCtrl+P").build(app)?)
        .item(&MenuItemBuilder::with_id("action:print-selected", "선택한 페이지 프린트…").accelerator("CmdOrCtrl+Shift+P").build(app)?)
        .separator()
        .item(&PredefinedMenuItem::close_window(app, Some("닫기"))?)
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, "편집")
        .item(&MenuItemBuilder::with_id("action:undo", "실행 취소").accelerator("CmdOrCtrl+Z").build(app)?)
        .item(&MenuItemBuilder::with_id("action:redo", "재실행").accelerator("CmdOrCtrl+Shift+Z").build(app)?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, Some("오려두기"))?)
        .item(&PredefinedMenuItem::copy(app, Some("복사"))?)
        .item(&PredefinedMenuItem::paste(app, Some("붙여넣기"))?)
        .item(&PredefinedMenuItem::select_all(app, Some("전체 선택"))?)
        .separator()
        .item(&MenuItemBuilder::with_id("action:delete-annotation", "주석 삭제").build(app)?)
        .item(&MenuItemBuilder::with_id("action:clear-annotations", "모든 주석 지우기").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("action:search", "찾기…").accelerator("CmdOrCtrl+F").build(app)?)
        .build()?;

    let view_menu = SubmenuBuilder::new(app, "보기")
        .item(&MenuItemBuilder::with_id("action:toggle-sidebar", "썸네일 보기").accelerator("CmdOrCtrl+Alt+1").build(app)?)
        .item(&MenuItemBuilder::with_id("action:toggle-markup", "마크업 도구 막대").accelerator("CmdOrCtrl+Shift+M").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("action:zoom-in", "확대").accelerator("CmdOrCtrl+Plus").build(app)?)
        .item(&MenuItemBuilder::with_id("action:zoom-out", "축소").accelerator("CmdOrCtrl+-").build(app)?)
        .item(&MenuItemBuilder::with_id("action:actual-size", "실제 크기").accelerator("CmdOrCtrl+0").build(app)?)
        .item(&MenuItemBuilder::with_id("action:fit", "크기에 맞게").accelerator("CmdOrCtrl+9").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("action:rotate-left", "왼쪽으로 회전").accelerator("CmdOrCtrl+L").build(app)?)
        .item(&MenuItemBuilder::with_id("action:rotate-right", "오른쪽으로 회전").accelerator("CmdOrCtrl+R").build(app)?)
        .separator()
        .item(&PredefinedMenuItem::fullscreen(app, Some("전체 화면"))?)
        .build()?;

    let tools_menu = SubmenuBuilder::new(app, "도구")
        .item(&MenuItemBuilder::with_id("action:tool:select", "선택").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("action:tool:highlight", "하이라이트").build(app)?)
        .item(&MenuItemBuilder::with_id("action:tool:rect", "사각형").build(app)?)
        .item(&MenuItemBuilder::with_id("action:tool:ellipse", "타원").build(app)?)
        .item(&MenuItemBuilder::with_id("action:tool:line", "선").build(app)?)
        .item(&MenuItemBuilder::with_id("action:tool:arrow", "화살표").build(app)?)
        .item(&MenuItemBuilder::with_id("action:tool:freehand", "자유 그리기").build(app)?)
        .item(&MenuItemBuilder::with_id("action:tool:text", "텍스트").build(app)?)
        .item(&MenuItemBuilder::with_id("action:tool:signature", "서명").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("action:toggle-annotations", "주석 사이드바").build(app)?)
        .build()?;

    let page_menu = SubmenuBuilder::new(app, "페이지")
        .item(&MenuItemBuilder::with_id("action:prev-page", "이전 페이지").accelerator("PageUp").build(app)?)
        .item(&MenuItemBuilder::with_id("action:next-page", "다음 페이지").accelerator("PageDown").build(app)?)
        .item(&MenuItemBuilder::with_id("action:goto-page", "페이지로 이동…").accelerator("CmdOrCtrl+G").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("action:insert-image-file", "이미지 파일 삽입…").accelerator("CmdOrCtrl+Shift+I").build(app)?)
        .item(&MenuItemBuilder::with_id("action:insert-image-url", "인터넷 이미지 URL 삽입…").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("action:delete-page", "선택한 페이지 삭제").build(app)?)
        .build()?;

    let window_menu = SubmenuBuilder::new(app, "윈도우")
        .item(&PredefinedMenuItem::minimize(app, Some("최소화"))?)
        .item(&PredefinedMenuItem::maximize(app, Some("확대/축소"))?)
        .build()?;

    let help_menu = SubmenuBuilder::new(app, "도움말")
        .item(&MenuItemBuilder::with_id("help:about", "TooSee에 관하여").build(app)?)
        .build()?;

    let mut builder = MenuBuilder::new(app);
    #[cfg(target_os = "macos")]
    {
        let app_sub = SubmenuBuilder::new(app, "TooSee")
            .item(&MenuItemBuilder::with_id("help:about", "TooSee에 관하여").build(app)?)
            .separator()
            .item(&PredefinedMenuItem::hide(app, Some("TooSee 가리기"))?)
            .item(&PredefinedMenuItem::hide_others(app, Some("기타 가리기"))?)
            .item(&PredefinedMenuItem::show_all(app, Some("모두 보기"))?)
            .separator()
            .item(&PredefinedMenuItem::quit(app, Some("TooSee 종료"))?)
            .build()?;
        builder = builder.item(&app_sub);
    }

    builder
        .item(&file_menu)
        .item(&edit_menu)
        .item(&view_menu)
        .item(&tools_menu)
        .item(&page_menu)
        .item(&window_menu)
        .item(&help_menu)
        .build()
}

pub fn refresh_menu(app: &AppHandle) {
    if let Ok(menu) = build_app_menu(app) {
        let _ = app.set_menu(menu);
    }
}

pub fn focused_webview_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let windows = app.webview_windows();
    windows
        .values()
        .find(|w| w.is_focused().unwrap_or(false))
        .or_else(|| windows.get("main"))
        .or_else(|| windows.values().next())
        .cloned()
}

pub fn handle_menu_event(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();

    if let Some(action) = id.strip_prefix("action:") {
        if let Some(win) = focused_webview_window(app) {
            let _ = win.emit("menu-action", action.to_string());
        }
        return;
    }

    if let Some(idx_str) = id.strip_prefix("recent:") {
        if let Ok(idx) = idx_str.parse::<usize>() {
            let recents = storage::read_recents(app);
            if let Some(path) = recents.get(idx) {
                if let Some(win) = focused_webview_window(app) {
                    let _ = win.emit("open-path", path.clone());
                    let _ = win.set_focus();
                } else {
                    let _ = create_app_window(app, Some(path.clone()));
                }
            }
        }
        return;
    }

    match id {
        "file:new" => {
            let _ = create_app_window(app, None);
        }
        "file:open" => {
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                open_file_dialog_for_focused(&handle);
            });
        }
        "help:about" => {
            app.dialog()
                .message(
                    "TooSee 2.0.2\n\n\
                     Mac 스타일 PDF·이미지 뷰어 및 주석 편집기.\n\
                     PDF 주석(하이라이트·도형·텍스트·서명), 페이지 회전·뒤집기·삭제·이미지 삽입, 검색, 인쇄를 지원합니다.\n\n\
                     Built with Rust · Tauri v2 · PDF.js · pdf-lib.",
                )
                .title("TooSee에 관하여")
                .kind(MessageDialogKind::Info)
                .show(|_| {});
        }
        _ => {}
    }
}
