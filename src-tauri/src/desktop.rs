//! Things the webview can't do by itself: file change stamps, PDF export,
//! spelling suggestions, and the real paths of files dropped on the window.

/// "modified:size" for a file, or None if it can't be read. Runs off the main
/// thread so a slow network drive can't freeze the window.
#[tauri::command(async)]
pub fn file_stamp(path: String) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_millis();
    Some(format!("{modified}:{}", meta.len()))
}

#[cfg(windows)]
mod win {
    use tauri::{Emitter, Manager, WebviewWindow};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2, ICoreWebView2_7,
    };
    use webview2_com::{take_pwstr, PrintToPdfCompletedHandler, WebMessageReceivedEventHandler};
    use windows::core::{Interface, HSTRING, PWSTR};
    use windows::Win32::Globalization::{
        GetUserDefaultLocaleName, ISpellChecker, ISpellCheckerFactory, SpellCheckerFactory,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER};

    /// The page posts dropped File objects to us (App.jsx); only the host side
    /// can see where they are on disk. They open like files from Explorer.
    pub fn accept_file_drops(window: &WebviewWindow) {
        let app = window.app_handle().clone();
        let _ = window.with_webview(move |webview| unsafe {
            let Ok(core) = webview.controller().CoreWebView2() else {
                return;
            };
            let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                // Every other message has no attached objects
                let Ok(objects) = args
                    .cast::<ICoreWebView2WebMessageReceivedEventArgs2>()
                    .and_then(|a| a.AdditionalObjects())
                else {
                    return Ok(());
                };
                let mut count = 0;
                objects.Count(&mut count)?;
                let mut files = Vec::new();
                for i in 0..count {
                    let Ok(file) = objects
                        .GetValueAtIndex(i)
                        .and_then(|o| o.cast::<ICoreWebView2File>())
                    else {
                        continue;
                    };
                    let mut path = PWSTR::null();
                    file.Path(&mut path)?;
                    let path = take_pwstr(path);
                    if std::path::Path::new(&path).is_file() {
                        files.push(path);
                    }
                }
                if !files.is_empty() {
                    app.state::<crate::StartupFiles>()
                        .0
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .extend(files);
                    let _ = app.emit("open-files", ());
                }
                Ok(())
            }));
            let mut token = 0;
            let _ = core.add_WebMessageReceived(&handler, &mut token);
        });
    }

    pub async fn export_pdf(window: WebviewWindow, path: String) -> Result<(), String> {
        let (tx, mut rx) = tauri::async_runtime::channel::<Result<(), String>>(1);
        window
            .with_webview(move |webview| unsafe {
                let done = tx.clone();
                let handler = PrintToPdfCompletedHandler::create(Box::new(move |result, ok| {
                    let _ = done.try_send(match result {
                        Ok(()) if ok => Ok(()),
                        Ok(()) => Err(
                            "The file couldn't be written. If it's open in another app, close it and try again."
                                .into(),
                        ),
                        Err(e) => Err(e.message()),
                    });
                    Ok(())
                }));
                let started = webview
                    .controller()
                    .CoreWebView2()
                    .and_then(|core| core.cast::<ICoreWebView2_7>())
                    .and_then(|core| core.PrintToPdf(&HSTRING::from(path), None, &handler));
                if let Err(e) = started {
                    let _ = tx.try_send(Err(e.message()));
                }
            })
            .map_err(|e| e.to_string())?;
        rx.recv().await.unwrap_or_else(|| Err("PDF export stopped.".into()))
    }

    unsafe fn checker() -> windows::core::Result<ISpellChecker> {
        let factory: ISpellCheckerFactory =
            CoCreateInstance(&SpellCheckerFactory, None, CLSCTX_INPROC_SERVER)?;
        let mut name = [0u16; 85];
        let len = GetUserDefaultLocaleName(&mut name).max(1) as usize - 1;
        let locale = HSTRING::from_wide(&name[..len]);
        if factory.IsSupported(&locale)?.as_bool() {
            factory.CreateSpellChecker(&locale)
        } else {
            factory.CreateSpellChecker(&HSTRING::from("en-US"))
        }
    }

    pub fn spell_suggest(word: &str) -> Option<Vec<String>> {
        unsafe {
            let checker = checker().ok()?;
            let word = HSTRING::from(word);
            let mut error = None;
            // S_FALSE / no error object means the word is spelled correctly
            let _ = checker.Check(&word).ok()?.Next(&mut error);
            error?;
            let list = checker.Suggest(&word).ok()?;
            let mut out = Vec::new();
            while out.len() < 5 {
                let mut item = [PWSTR::null()];
                let _ = list.Next(&mut item, None);
                if item[0].is_null() {
                    break;
                }
                out.push(item[0].to_string().unwrap_or_default());
                CoTaskMemFree(Some(item[0].0 as _));
            }
            Some(out)
        }
    }
}

#[cfg(windows)]
pub use win::accept_file_drops;

/// Print the page (App shows only the export copy while printing) to a PDF.
#[tauri::command]
pub async fn export_pdf(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    #[cfg(windows)]
    return win::export_pdf(window, path).await;
    #[cfg(not(windows))]
    {
        let _ = (window, path);
        Err("PDF export only works on Windows.".into())
    }
}

/// None when the word is spelled correctly, otherwise up to 5 suggestions.
/// Not async: the main thread already has COM set up.
#[tauri::command]
pub fn spell_suggest(word: String) -> Option<Vec<String>> {
    #[cfg(windows)]
    return win::spell_suggest(&word);
    #[cfg(not(windows))]
    {
        let _ = word;
        None
    }
}
