use tauri::AppHandle;

#[cfg(desktop)]
mod desktop {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    use tauri::{App, AppHandle, Emitter, Manager, Runtime, Window, WindowEvent};
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

    pub const DEFAULT_SHORTCUT: &str = "Ctrl+Space";

    pub fn show_main(app: &AppHandle) {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
    }

    /// The bring-to-front key: brings the app to the front, or, when it is in front already, minimises it.
    pub fn toggle_main(app: &AppHandle) {
        if let Some(w) = app.get_webview_window("main") {
            let in_front = w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) && w.is_focused().unwrap_or(false);
            if in_front {
                let _ = w.minimize();
                return;
            }
        }
        show_main(app);
    }

    /// Shows the quick add bar, or hides it if it is already open.
    pub fn toggle_quick_add(app: &AppHandle) {
        let Some(w) = app.get_webview_window("quickadd") else {
            return;
        };
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
        } else {
            let _ = w.center();
            let _ = w.show();
            let _ = w.set_focus();
            let _ = w.emit("quickadd:shown", ());
        }
    }

    /// What each global shortcut does.
    #[derive(Clone, Copy, PartialEq)]
    pub enum Action {
        QuickAdd,
        ShowApp,
    }

    /// The registered shortcuts: quick add, and the one that brings the app to the front.
    #[derive(Default)]
    pub struct Registered(pub std::sync::Mutex<(Option<Shortcut>, Option<Shortcut>)>);

    /// Replaces one action's global shortcut (an empty one: none), leaving the other as it is.
    pub fn register_shortcut(app: &AppHandle, action: Action, shortcut: &str) -> Result<(), String> {
        let parsed: Option<Shortcut> = if shortcut.trim().is_empty() {
            None
        } else {
            Some(
                shortcut
                    .parse()
                    .map_err(|e| format!("not a valid shortcut: {e}"))?,
            )
        };
        let state = app.state::<Registered>();
        let mut regs = state.0.lock().map_err(|e| e.to_string())?;
        let (mine, other) = match action {
            Action::QuickAdd => (regs.0, regs.1),
            Action::ShowApp => (regs.1, regs.0),
        };
        if parsed.is_some() && parsed == other {
            return Err("the other shortcut already uses it".into());
        }
        let manager = app.global_shortcut();
        let set = |s: Option<Shortcut>, regs: &mut (Option<Shortcut>, Option<Shortcut>)| match action {
            Action::QuickAdd => regs.0 = s,
            Action::ShowApp => regs.1 = s,
        };
        // The same again: it stays as it is.
        if parsed.is_some() && parsed == mine {
            return Ok(());
        }
        // The new one first: if it is taken, the old one keeps working.
        if let Some(next) = parsed {
            manager
                .on_shortcut(next, move |app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        match action {
                            Action::QuickAdd => toggle_quick_add(app),
                            Action::ShowApp => toggle_main(app),
                        }
                    }
                })
                .map_err(|e| e.to_string())?;
        }
        if let Some(old) = mine {
            let _ = manager.unregister(old);
        }
        set(parsed, &mut regs);
        Ok(())
    }

    pub fn setup(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
        let handle = app.handle().clone();
        // The main window registers the saved shortcut once it has loaded;
        // this default keeps quick add working even before that.
        if let Err(e) = register_shortcut(&handle, Action::QuickAdd, DEFAULT_SHORTCUT) {
            eprintln!("could not register {DEFAULT_SHORTCUT}: {e}");
        }

        let open = MenuItem::with_id(app, "open", "Open Vitro Tasks", true, None::<&str>)?;
        let add = MenuItem::with_id(app, "quickadd", "Quick add", true, None::<&str>)?;
        let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
        let menu = Menu::with_items(app, &[&open, &add, &quit])?;
        let mut tray = TrayIconBuilder::with_id("main")
            .tooltip("Vitro Tasks")
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, event| match event.id.as_ref() {
                "open" => show_main(app),
                "quickadd" => toggle_quick_add(app),
                "quit" => app.exit(0),
                _ => {}
            })
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    show_main(tray.app_handle());
                }
            });
        if let Some(icon) = app.default_window_icon() {
            tray = tray.icon(icon.clone());
        }
        tray.build(app)?;
        Ok(())
    }

    pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
        match event {
            // Closing the main window keeps the app in the tray so the
            // global shortcut stays available. Quit from the tray menu.
            // Detached view windows ("view-…") close for real.
            WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                api.prevent_close();
                let _ = window.hide();
            }
            WindowEvent::Focused(false) if window.label() == "quickadd" => {
                let _ = window.hide();
            }
            _ => {}
        }
    }
}

/// Native adjustments to the iOS web view.
#[cfg(target_os = "ios")]
mod ios {
    use objc2::msg_send;
    use objc2::runtime::{AnyObject, Bool};

    /// The page draws under the status bar and home indicator itself
    /// (viewport-fit=cover), so the scroll view must not inset it, bounce or
    /// pan as a whole; scrolling happens inside the page. (The keyboard is
    /// handled in plugins/native-ui.)
    pub unsafe fn setup(wk: *mut AnyObject) {
        if wk.is_null() {
            return;
        }
        let scroll: *mut AnyObject = msg_send![wk, scrollView];
        if !scroll.is_null() {
            // UIScrollViewContentInsetAdjustmentNever = 2
            let _: () = msg_send![scroll, setContentInsetAdjustmentBehavior: 2isize];
            let _: () = msg_send![scroll, setBounces: Bool::NO];
            let _: () = msg_send![scroll, setScrollEnabled: Bool::NO];
        }
    }
}

#[cfg(target_os = "ios")]
fn ios_setup(app: &tauri::App) {
    use tauri::Manager;
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.with_webview(|webview| unsafe { ios::setup(webview.inner() as *mut objc2::runtime::AnyObject) });
    }
}

/// Replaces the global quick add shortcut. Fails if another program owns it.
#[tauri::command]
fn set_quick_add_shortcut(app: AppHandle, shortcut: String) -> Result<(), String> {
    #[cfg(desktop)]
    return desktop::register_shortcut(&app, desktop::Action::QuickAdd, &shortcut);
    #[cfg(mobile)]
    {
        let _ = (app, shortcut);
        Ok(())
    }
}

/// Replaces the global shortcut that brings the app to the front (empty: none).
#[tauri::command]
fn set_show_shortcut(app: AppHandle, shortcut: String) -> Result<(), String> {
    #[cfg(desktop)]
    return desktop::register_shortcut(&app, desktop::Action::ShowApp, &shortcut);
    #[cfg(mobile)]
    {
        let _ = (app, shortcut);
        Ok(())
    }
}

/// Writes an export to the path the user picked in the save dialog.
#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    std::fs::write(&path, contents).map_err(|e| format!("could not write {path}: {e}"))
}

/// Links opened from outside (a home screen widget's vitrotasks:// taps on
/// iOS), kept until the page takes them: a link that starts the app arrives
/// before the page listens.
#[derive(Default)]
struct OpenedUrls(std::sync::Mutex<Vec<String>>);

#[tauri::command]
fn take_opened_urls(state: tauri::State<'_, OpenedUrls>) -> Vec<String> {
    state.0.lock().map(|mut urls| std::mem::take(&mut *urls)).unwrap_or_default()
}

/// Calendar files (.ics) the app was opened with (Windows: "Open with", or the
/// app as the default for .ics), kept until the page takes them, as {name, text}.
#[derive(Default)]
struct OpenedFiles(std::sync::Mutex<Vec<serde_json::Value>>);

#[tauri::command]
fn take_opened_files(state: tauri::State<'_, OpenedFiles>) -> Vec<serde_json::Value> {
    state.0.lock().map(|mut files| std::mem::take(&mut *files)).unwrap_or_default()
}

/// The calendar files among a launch's arguments (the first is the program itself), read.
#[cfg(desktop)]
fn calendar_files(args: &[String], cwd: &std::path::Path) -> Vec<serde_json::Value> {
    let mut out = Vec::new();
    for arg in args.iter().skip(1) {
        let path = std::path::Path::new(arg);
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
        if !matches!(ext.as_str(), "ics" | "ical" | "icalendar" | "ifb") {
            continue;
        }
        let path = if path.is_absolute() { path.to_path_buf() } else { cwd.join(path) };
        // A calendar file is text; anything this big is not one.
        let Ok(meta) = std::fs::metadata(&path) else { continue };
        if meta.len() > 20 * 1024 * 1024 {
            continue;
        }
        if let Ok(bytes) = std::fs::read(&path) {
            let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            out.push(serde_json::json!({ "name": name, "text": String::from_utf8_lossy(&bytes) }));
        }
    }
    out
}

#[tauri::command]
fn show_main_window(app: AppHandle) {
    #[cfg(desktop)]
    desktop::show_main(&app);
    #[cfg(mobile)]
    let _ = app;
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Must be the first plugin: a second launch only focuses the running app.
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            desktop::show_main(app);
            // Opened again with a calendar file: the running app takes it.
            let files = calendar_files(&args, std::path::Path::new(&cwd));
            if !files.is_empty() {
                use tauri::{Emitter, Manager};
                if let Ok(mut pending) = app.state::<OpenedFiles>().0.lock() {
                    pending.extend(files);
                }
                let _ = app.emit("vitro:files", ());
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(desktop::Registered::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());
    #[cfg(target_os = "ios")]
    let builder = builder
        .plugin(tauri_plugin_haptics::init())
        .plugin(tauri_plugin_native_ui::init());
    let builder = builder
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(OpenedUrls::default())
        .manage(OpenedFiles::default())
        .invoke_handler(tauri::generate_handler![
            set_quick_add_shortcut,
            set_show_shortcut,
            show_main_window,
            take_opened_urls,
            take_opened_files,
            write_text_file
        ])
        .setup(|app| {
            #[cfg(desktop)]
            desktop::setup(app)?;
            // Started with a calendar file: it waits for the page.
            #[cfg(desktop)]
            {
                use tauri::Manager;
                let args: Vec<String> = std::env::args().collect();
                let cwd = std::env::current_dir().unwrap_or_default();
                let files = calendar_files(&args, &cwd);
                if let Ok(mut pending) = app.state::<OpenedFiles>().0.lock() {
                    pending.extend(files);
                }
            }
            #[cfg(target_os = "ios")]
            ios_setup(app);
            let _ = app;
            Ok(())
        });
    #[cfg(desktop)]
    let builder = builder.on_window_event(|window, event| desktop::on_window_event(window, event));
    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building Vitro Tasks");
    app.run(|app, event| {
        #[cfg(target_os = "ios")]
        if let tauri::RunEvent::Opened { urls } = &event {
            use tauri::{Emitter, Manager};
            let urls: Vec<String> = urls.iter().map(|u| u.to_string()).collect();
            if let Ok(mut pending) = app.state::<OpenedUrls>().0.lock() {
                pending.extend(urls);
            }
            let _ = app.emit("vitro:opened", ());
        }
        let _ = (app, event);
    });
}
