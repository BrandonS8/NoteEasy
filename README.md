# NoteEasy

A small Windows notepad with tabs and text highlighting. Built with [Tauri 2](https://v2.tauri.app/), React, and [TipTap](https://tiptap.dev/), so it uses WebView2 instead of shipping a whole browser.

I just wanted highlighting in the regular notepad app. So I made my own notepad app quickly. I did use AI to do a lot of the tedious coding and figure out how Tauri actually works because their docs are...lacking. But it's actually quite performant.

## Features

- Multiple tabs with session restore (tabs and formatting come back when you reopen the app)
- Highlight colors (yellow, blue, pink, or pick your own)
- Bold, italic, strikethrough, font color, lists, and paragraph styles
- Find and replace
- Links (Ctrl+K), tables and checklists from the list button; right-click a table to add or delete rows and columns
- Recent files and export to PDF or web page, in the menu next to Save
- Outline of headings to jump around long notes (Ctrl+Shift+O)
- Spell check with suggestions on right-click (F7 turns it on or off)
- Drag files onto the window to open them
- Files changed by another app reload by themselves, or ask first if you have unsaved edits
- Dark mode (remembered between sessions)
- Toolbar that packs into an overflow menu when the window is narrow
- Save as `.nte` (keeps formatting) or plain `.txt`

Session data (open tabs, formatting, window size, dark mode) is stored in:

`%APPDATA%\com.noteeasy.app\session.json`

On most PCs that’s `C:\Users\<you>\AppData\Roaming\com.noteeasy.app\session.json`. Delete that file to reset the session.

Notes with formatting default to `.nte` when you save. The MSI / NSIS installers register `.nte` with NoteEasy so Windows can open those files with the app (Open with / double-click). The portable `.exe` does not add that association by itself.

## Screenshots

Light mode:

![NoteEasy light mode](docs/screenshot-light.png)

Dark mode:

![NoteEasy dark mode](docs/screenshot-dark.png)

Compact mode (narrow window):

![NoteEasy compact mode](docs/screenshot-compact.png)

## Download

Latest Windows builds are on the [Releases](https://github.com/BrandonS8/NoteEasy/releases) page:

| File | Notes |
| --- | --- |
| `.msi` | Installer (easiest option) |
| NSIS `.exe` | Alternate installer |
| Portable `.exe` | No install, just run it |

Needs Windows 10/11 and [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) (already on most PCs).

Windows may show an “Unknown publisher” / SmartScreen warning. The builds are not code-signed. If you downloaded them from this repo’s Releases page, choose More info → Run anyway.

## Markdown and rich text

Open `.md` files and they show formatted: headings, bold/italic/strike, `==highlight==`, code, quotes, lists, checklists, tables, links and images. Saving writes markdown back in the file's own style (bullet character, `*` or `_`, line endings, front matter kept). Click **Markdown** in the status bar (or Ctrl+Shift+M) to see and edit the raw text.

Markdown shortcuts work while typing in formatted notes: `# ` heading, `**bold**`, `` `code` ``, `> ` quote, `- [ ] ` checklist, ```` ``` ```` code block, `---` line. Pasting markdown text (from ChatGPT, GitHub, etc.) formats it. Copying from a `.md` file gives markdown to plain-text apps. Ctrl+click opens a link. Pictures stored next to the file show in the note.

`.rtf` files (WordPad, Word, TextEdit) open and save with bold, italic, underline, strike, sizes, colors, highlights and links.

The installer adds **Open in NoteEasy** to the right-click menu for files (on Windows 11, look under **Show more options**). Files open as tabs in the window you already have.

## Dictation

Click the microphone in the toolbar and talk. It keeps listening while you use other apps. Say "new line" to start a new line.

Speech is transcribed on your PC with [Whisper](https://github.com/ggerganov/whisper.cpp) (English), so audio is never sent online. The first use downloads a 148 MB speech model. Needs a CPU with AVX2.

## Updates

NoteEasy checks this repo's Releases when it starts, or when you click **Check for updates** in the status bar. Versions before 0.1.2 don't have the updater, so install 0.1.2 or later by hand once.

## Develop

You need Node.js 18+, Rust ([rustup](https://rustup.rs/)), and WebView2. Dictation also needs the Visual Studio C++ build tools, [CMake](https://cmake.org/), and [LLVM/Clang](https://releases.llvm.org/) (set `LIBCLANG_PATH` to its `bin` folder if it isn't found).

Settings for just your PC can go in `.cargo/config.toml` in the project root, which git ignores.

```bash
npm install
npm run tauri dev
```

Optional: put Cargo build output on another drive if C: is full.

```powershell
$env:CARGO_TARGET_DIR = "D:\cargo-target\NoteEasy"
$env:CARGO_HOME = "D:\cargo-home"
```

## Build

```bash
npm run tauri build
```

Installers show up under `release/bundle/` in your Cargo target directory (`src-tauri/target` by default, or whatever you set in `CARGO_TARGET_DIR`).

## License

MIT
