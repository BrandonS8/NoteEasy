import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import TabBar from "./components/TabBar.jsx";
import StatusBar, { countTextStats } from "./components/StatusBar.jsx";
import FindBar from "./components/FindBar.jsx";
import FontDialog from "./components/FontDialog.jsx";
import FormatToolbar, {
  openNativeColorPicker,
} from "./components/FormatToolbar.jsx";
import EditorContextMenu from "./components/EditorContextMenu.jsx";
import UpdateBanner from "./components/UpdateBanner.jsx";
import DictationBar from "./components/DictationBar.jsx";
import LinkBar from "./components/LinkBar.jsx";
import NoticeBar from "./components/NoticeBar.jsx";
import Outline from "./components/Outline.jsx";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { exportHtml, exportPdf } from "./utils/exportDoc.js";
import { listen } from "@tauri-apps/api/event";
import NotepadEditor from "./editor/NotepadEditor.jsx";
import { invoke } from "@tauri-apps/api/core";
import { createTab, titleFromPath, suggestedSaveName, htmlToPlainText, plainTextToHtml, htmlHasRichFormatting, isRichNotePath } from "./state/tabs.js";
import { defaultMdMeta, htmlToMarkdown, isMarkdownPath, markdownToHtml } from "./utils/markdown.js";
import { isRtfPath } from "./utils/rtf.js";
import { mergeDocStyles, STYLE_IDS } from "./state/docStyles.js";
import {
  captureWindowState,
  loadSession,
  restoreWindowState,
  ensureWindowVisible,
  saveSession,
} from "./state/session.js";
import {
  confirmDiscard,
  fileStamp,
  pickExportPath,
  pickOpenPath,
  pickSavePath,
  readDocument,
  showInfo,
  upgradeRestoredTab,
  writeDocument,
} from "./utils/files.js";
import { isTauri } from "./utils/tauri.js";

const MAX_RECENT = 10;
const samePath = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export default function App() {
  const initialTab = useRef(null);
  if (!initialTab.current) initialTab.current = createTab();
  const [tabs, setTabs] = useState(() => [initialTab.current]);
  const [activeId, setActiveId] = useState(() => initialTab.current.id);
  const [ready, setReady] = useState(false);
  const [wordWrap, setWordWrap] = useState(true);
  const [statusBar, setStatusBar] = useState(true);
  const [updateCheckToken, setUpdateCheckToken] = useState(0);
  const [dictating, setDictating] = useState(false);
  const [dictActivity, setDictActivity] = useState("listening");
  /** null, or { busy, progress } while the Whisper model needs downloading */
  const [dictDownload, setDictDownload] = useState(null);
  const [dictError, setDictError] = useState(null);
  /** True while the user wants dictation on (used to auto-restart after long silences). */
  const dictWantRef = useRef(false);
  const toggleDictationRef = useRef(null);
  const [darkMode, setDarkMode] = useState(false);
  const [fontFamily, setFontFamily] = useState("Consolas");
  const [fontSize, setFontSize] = useState(16);
  const [zoom, setZoom] = useState(100);
  const [line, setLine] = useState(1);
  const [column, setColumn] = useState(1);
  const [words, setWords] = useState(0);
  const [characters, setCharacters] = useState(0);
  const [findMode, setFindMode] = useState(null);
  const [findQuery, setFindQuery] = useState("");
  const [replaceWith, setReplaceWith] = useState("");
  const [findStatus, setFindStatus] = useState("");
  const [fontOpen, setFontOpen] = useState(false);
  const [activeFormats, setActiveFormats] = useState({});
  const [ctxMenu, setCtxMenu] = useState(null);
  const [lastCustomHighlight, setLastCustomHighlight] = useState("#c8e6c9");
  const [lastCustomTextColor, setLastCustomTextColor] = useState("#00897b");

  const [recentFiles, setRecentFiles] = useState([]);
  const [spellCheck, setSpellCheck] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [headings, setHeadings] = useState([]);
  /** null, or { href, error } while the link bar is open */
  const [linkEdit, setLinkEdit] = useState(null);
  /** null, or { text, actions } for the message bar */
  const [notice, setNotice] = useState(null);
  const [fileDrag, setFileDrag] = useState(false);
  /** Counts saves starting and ending, so disk checks ignore our own writes. */
  const saveSeqRef = useRef({ busy: 0, seq: 0 });
  const checkingDiskRef = useRef(false);

  const editorRef = useRef(null);
  const textColorInputRef = useRef(null);
  const highlightColorInputRef = useRef(null);
  /** Keeps toolbar highlight active state in sync on click (editor events can lag/overwrite). */
  const highlightUiLockRef = useRef(null);
  const tabsRef = useRef(tabs);
  const activeIdRef = useRef(activeId);
  const settingsRef = useRef({});

  tabsRef.current = tabs;
  activeIdRef.current = activeId;

  const lockHighlightUi = useCallback((highlight, highlightColor) => {
    highlightUiLockRef.current = {
      highlight,
      highlightColor,
      until: Date.now() + 600,
    };
    setActiveFormats((prev) => ({
      ...prev,
      highlight,
      highlightColor,
    }));
  }, []);

  const onActiveFormatsChange = useCallback((formats) => {
    const lock = highlightUiLockRef.current;
    if (lock && Date.now() < lock.until) {
      setActiveFormats({
        ...formats,
        highlight: lock.highlight,
        highlightColor: lock.highlightColor,
      });
      return;
    }
    highlightUiLockRef.current = null;
    setActiveFormats(formats);
  }, []);
  settingsRef.current = {
    wordWrap,
    statusBar,
    darkMode,
    fontFamily,
    fontSize,
    zoom,
    lastCustomHighlight,
    lastCustomTextColor,
    recentFiles,
    spellCheck,
    outlineOpen,
  };

  const activeTab = tabs.find((t) => t.id === activeId) ?? tabs[0];
  const displayFontSize = Math.max(8, Math.round((fontSize * zoom) / 100));

  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? "dark" : "light";
  }, [darkMode]);

  const updateTab = useCallback((id, patch) => {
    setTabs((prev) =>
      prev.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    );
  }, []);

  const persistSession = useCallback(async () => {
    const windowState = await captureWindowState();
    const s = settingsRef.current;
    // Keep last good window geometry if capture skips (minimized / insane)
    let window = windowState;
    if (!window) {
      try {
        const prev = await loadSession();
        window = prev?.window || undefined;
      } catch {
        window = undefined;
      }
    }
    await saveSession({
      tabs: tabsRef.current.map((t) => ({
        id: t.id,
        title: t.title,
        path: t.path,
        contentHtml: t.contentHtml,
        dirty: t.dirty,
        encoding: t.encoding,
        docStyles: t.docStyles,
        mdMeta: t.mdMeta,
        mdSource: t.mdSource,
        eol: t.eol,
        disk: t.disk,
      })),
      activeId: activeIdRef.current,
      wordWrap: s.wordWrap,
      statusBar: s.statusBar,
      darkMode: s.darkMode,
      fontFamily: s.fontFamily,
      fontSize: s.fontSize,
      zoom: s.zoom,
      lastCustomHighlight: s.lastCustomHighlight,
      lastCustomTextColor: s.lastCustomTextColor,
      recentFiles: s.recentFiles,
      spellCheck: s.spellCheck,
      outlineOpen: s.outlineOpen,
      window,
    });
  }, []);

  // Restore session once on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const session = await Promise.race([
          loadSession(),
          new Promise((resolve) => setTimeout(() => resolve(null), 2000)),
        ]);
        if (cancelled) return;
        if (session) {
          if (session.tabs?.length) {
            const restored = await Promise.all(session.tabs.map(upgradeRestoredTab));
            if (cancelled) return;
            setTabs(restored.map((t) => createTab(t)));
            setActiveId(session.activeId || session.tabs[0].id);
          }
          if (typeof session.wordWrap === "boolean")
            setWordWrap(session.wordWrap);
          if (typeof session.statusBar === "boolean")
            setStatusBar(session.statusBar);
          if (typeof session.darkMode === "boolean")
            setDarkMode(session.darkMode);
          if (session.fontFamily) setFontFamily(session.fontFamily);
          if (session.fontSize) setFontSize(session.fontSize);
          if (session.zoom) setZoom(session.zoom);
          if (session.lastCustomHighlight)
            setLastCustomHighlight(session.lastCustomHighlight);
          if (session.lastCustomTextColor)
            setLastCustomTextColor(session.lastCustomTextColor);
          if (Array.isArray(session.recentFiles))
            setRecentFiles(session.recentFiles);
          setSpellCheck(session.spellCheck === true);
          setOutlineOpen(session.outlineOpen === true);
          if (isTauri()) await restoreWindowState(session.window);
        }
        if (isTauri()) await ensureWindowVisible();
      } catch (err) {
        console.error("Session restore failed", err);
        if (isTauri()) await ensureWindowVisible();
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounced autosave
  useEffect(() => {
    if (!ready || !isTauri()) return;
    const timer = setTimeout(() => {
      persistSession();
    }, 400);
    return () => clearTimeout(timer);
  }, [
    tabs,
    activeId,
    wordWrap,
    statusBar,
    darkMode,
    fontFamily,
    fontSize,
    zoom,
    lastCustomHighlight,
    lastCustomTextColor,
    recentFiles,
    spellCheck,
    outlineOpen,
    ready,
    persistSession,
  ]);

  // ---- Dictation (offline Whisper; keeps listening while you use other apps)
  const startDictation = useCallback(async () => {
    if (!isTauri()) {
      setDictError("Dictation only works in the NoteEasy app.");
      return;
    }
    dictWantRef.current = true;
    setDictError(null);
    setDictActivity("starting");
    setDictating(true);
    try {
      await invoke("dictation_start");
    } catch (err) {
      dictWantRef.current = false;
      setDictating(false);
      const msg = String(err?.message || err);
      if (msg === "model-missing") setDictDownload({ busy: false, progress: 0 });
      else setDictError(msg);
    }
  }, []);

  const stopDictation = useCallback(async () => {
    dictWantRef.current = false;
    setDictating(false);
    try {
      await invoke("dictation_stop");
    } catch (err) {
      console.error("Stopping dictation failed", err);
    }
  }, []);

  const downloadDictationModel = useCallback(async () => {
    setDictDownload({ busy: true, progress: 0 });
    try {
      await invoke("dictation_download_model");
      setDictDownload(null);
      startDictation();
    } catch (err) {
      setDictDownload(null);
      setDictError(String(err?.message || err));
    }
  }, [startDictation]);

  toggleDictationRef.current = () => {
    if (dictWantRef.current) stopDictation();
    else startDictation();
  };

  useEffect(() => {
    if (!isTauri()) return;
    const offs = [];
    let disposed = false;
    const add = (p) =>
      p.then((off) => (disposed ? off() : offs.push(off))).catch(() => {});
    add(
      listen("dictation-activity", (e) =>
        setDictActivity(e.payload?.state || "listening"),
      ),
    );
    add(
      listen("dictation-result", (e) => {
        const text = e.payload?.text;
        if (text) editorRef.current?.insertDictation?.(text);
      }),
    );
    add(
      listen("dictation-download", (e) => {
        const { received = 0, total = 0 } = e.payload || {};
        setDictDownload({ busy: true, progress: total ? received / total : 0 });
      }),
    );
    add(
      listen("dictation-stopped", (e) => {
        const reason = e.payload?.reason || "user";
        const wanted = dictWantRef.current;
        dictWantRef.current = false;
        setDictating(false);
        if (reason !== "user" && wanted) setDictError(reason);
      }),
    );
    return () => {
      disposed = true;
      offs.forEach((off) => off());
      invoke("dictation_stop").catch(() => {});
    };
  }, []);

  // Save on close
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten = null;
    const win = getCurrentWindow();
    win
      .onCloseRequested(async (event) => {
        event.preventDefault();
        await persistSession();
        await win.destroy();
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch((err) => console.error(err));
    return () => {
      unlisten?.();
    };
  }, [persistSession]);

  // Window title
  useEffect(() => {
    if (!activeTab || !isTauri()) return;
    const title = `${activeTab.dirty ? "*" : ""}${activeTab.title} - NoteEasy`;
    getCurrentWindow().setTitle(title).catch(() => {});
  }, [activeTab]);

  const newTab = useCallback(() => {
    const tab = createTab();
    setTabs((prev) => [...prev, tab]);
    setActiveId(tab.id);
  }, []);

  const flushActiveHtml = useCallback(() => {
    const html = editorRef.current?.getHTML?.();
    if (html != null && activeIdRef.current) {
      updateTab(activeIdRef.current, { contentHtml: html });
      return html;
    }
    return tabsRef.current.find((t) => t.id === activeIdRef.current)
      ?.contentHtml;
  }, [updateTab]);

  const addRecent = useCallback((filePath) => {
    setRecentFiles((prev) =>
      [filePath, ...prev.filter((p) => !samePath(p, filePath))].slice(0, MAX_RECENT),
    );
  }, []);

  const saveTab = useCallback(
    async (tabId, { saveAs = false } = {}) => {
      flushActiveHtml();
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab) return false;

      const html =
        tabId === activeIdRef.current
          ? editorRef.current?.getHTML?.() ?? tab.contentHtml
          : tab.contentHtml;

      let filePath = tab.path;
      if (saveAs || !filePath) {
        const plain =
          tabId === activeIdRef.current
            ? editorRef.current?.getText?.() ??
              htmlToPlainText(html)
            : htmlToPlainText(html);
        const rich = htmlHasRichFormatting(html);
        const prefer = isMarkdownPath(tab.path)
          ? "markdown"
          : isRtfPath(tab.path)
            ? "rtf"
            : rich
              ? "rich"
              : "plain";
        let defaultName = suggestedSaveName(tab, plain, { rich });
        if (!tab.path && prefer !== "rich" && prefer !== "plain") {
          defaultName = defaultName.replace(/\.\w+$/, prefer === "rtf" ? ".rtf" : ".md");
        }
        filePath = await pickSavePath(defaultName, { prefer });
        if (!filePath) return false;
      }

      // Source view only makes sense for markdown; leaving it on another format
      // would save the raw markdown lines.
      let saveHtml = html;
      let mdSource = tab.mdSource && isMarkdownPath(filePath);
      if (tab.mdSource && !mdSource) {
        saveHtml = markdownToHtml(htmlToPlainText(html)).html;
      }
      // Unformatted text saved as .md for the first time is already markdown as
      // typed: write it untouched, then show it formatted.
      const becomesMarkdown = isMarkdownPath(filePath) && !tab.mdMeta;
      const rawText = becomesMarkdown && !htmlHasRichFormatting(saveHtml);
      const saves = saveSeqRef.current;
      saves.busy++;
      saves.seq++;
      let disk = null;
      try {
        await writeDocument(filePath, saveHtml, tab.docStyles, {
          mdMeta: tab.mdMeta,
          mdSource: mdSource || rawText,
          fontFamily,
          fontSize,
          eol: tab.eol,
        });
        disk = await fileStamp(filePath);
      } catch (err) {
        await showInfo(`Couldn't save ${titleFromPath(filePath)}.\n\n${err?.message || err}`);
        return false;
      } finally {
        saves.busy--;
        saves.seq++;
      }
      addRecent(filePath);
      // Anything typed while the file was being written stays, still unsaved
      const live =
        tabId === activeIdRef.current
          ? editorRef.current?.getHTML?.()
          : tabsRef.current.find((t) => t.id === tabId)?.contentHtml;
      const typedMeanwhile = saveHtml === html && live != null && live !== html;
      let mdMeta = isMarkdownPath(filePath) ? tab.mdMeta : null;
      if (rawText) {
        const parsed = markdownToHtml(htmlToPlainText(saveHtml));
        saveHtml = parsed.html;
        mdMeta = parsed.meta;
      } else if (becomesMarkdown) {
        mdMeta = defaultMdMeta();
      }
      updateTab(tabId, {
        path: filePath,
        title: titleFromPath(filePath),
        contentHtml: typedMeanwhile ? live : saveHtml,
        mdSource,
        mdMeta,
        encoding: isRtfPath(filePath) ? "RTF" : "UTF-8",
        dirty: typedMeanwhile,
        disk,
        diskConflict: null,
      });
      return true;
    },
    [flushActiveHtml, updateTab, addRecent, fontFamily, fontSize],
  );

  /** Switch a markdown tab between formatted view and raw markdown text. */
  const toggleMarkdownSource = useCallback(() => {
    const html = flushActiveHtml();
    const tab = tabsRef.current.find((t) => t.id === activeIdRef.current);
    if (!tab || !isMarkdownPath(tab.path)) return;
    if (tab.mdSource) {
      const { html: rich, meta } = markdownToHtml(htmlToPlainText(html ?? tab.contentHtml));
      updateTab(tab.id, { contentHtml: rich,
        // The editor only holds \n lines; keep what the file on disk uses.
        mdMeta: {
          ...meta,
          eol: tab.mdMeta?.eol ?? meta.eol,
          trailingNewline: tab.mdMeta?.trailingNewline ?? true,
        },
        mdSource: false,
      });
    } else {
      const md = htmlToMarkdown(html ?? tab.contentHtml, tab.mdMeta).replace(/\r\n/g, "\n").replace(/\n$/, "");
      updateTab(tab.id, { contentHtml: plainTextToHtml(md), mdSource: true });
    }
  }, [flushActiveHtml, updateTab]);

  const closeTab = useCallback(
    async (tabId) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab) return;

      if (tab.dirty) {
        const shouldSave = await confirmDiscard(tab.title);
        // ask() returns true for OK (Save), false for cancel (Don't Save)
        // But we also need a Cancel that aborts — plugin ask is binary.
        // Treat true = Save, false = Don't Save. Use a third path via message if needed.
        if (shouldSave) {
          const ok = await saveTab(tabId);
          if (!ok) return;
        }
      }

      setTabs((prev) => {
        const next = prev.filter((t) => t.id !== tabId);
        if (next.length === 0) {
          const fresh = createTab();
          setActiveId(fresh.id);
          return [fresh];
        }
        if (activeIdRef.current === tabId) {
          const idx = prev.findIndex((t) => t.id === tabId);
          const fallback = next[Math.max(0, idx - 1)] ?? next[0];
          setActiveId(fallback.id);
        }
        return next;
      });
    },
    [saveTab],
  );

  const closeTabsWhere = useCallback(
    async (predicate) => {
      const ids = tabsRef.current.filter(predicate).map((t) => t.id);
      for (const id of ids) {
        await closeTab(id);
      }
    },
    [closeTab],
  );

  const closeTabsLeft = useCallback(
    (tabId) => {
      const idx = tabsRef.current.findIndex((t) => t.id === tabId);
      if (idx <= 0) return;
      return closeTabsWhere((_, i) => i < idx);
    },
    [closeTabsWhere],
  );

  const closeTabsRight = useCallback(
    (tabId) => {
      const idx = tabsRef.current.findIndex((t) => t.id === tabId);
      if (idx < 0) return;
      return closeTabsWhere((_, i) => i > idx);
    },
    [closeTabsWhere],
  );

  const closeOtherTabs = useCallback(
    (tabId) => closeTabsWhere((t) => t.id !== tabId),
    [closeTabsWhere],
  );

  const closeAllTabs = useCallback(async () => {
    flushActiveHtml();
    const snapshot = [...tabsRef.current];
    for (const tab of snapshot) {
      if (!tab.dirty) continue;
      const shouldSave = await confirmDiscard(tab.title);
      if (shouldSave) {
        const ok = await saveTab(tab.id);
        if (!ok) return;
      }
    }
    const fresh = createTab();
    setTabs([fresh]);
    setActiveId(fresh.id);
    setCtxMenu(null);
    setFindMode(null);
  }, [flushActiveHtml, saveTab]);

  const openPath = useCallback(async (filePath) => {
    if (!filePath) return false;
    const existing = tabsRef.current.find((t) => samePath(t.path, filePath));
    if (existing) {
      if (existing.id !== activeIdRef.current) flushActiveHtml();
      setActiveId(existing.id);
      addRecent(existing.path);
      return true;
    }
    let doc;
    try {
      doc = await readDocument(filePath);
    } catch (err) {
      await showInfo(`Couldn't open ${titleFromPath(filePath)}.\n\n${err?.message || err}`);
      return false;
    }
    addRecent(filePath);
    const tab = createTab({
      title: titleFromPath(filePath),
      path: filePath,
      contentHtml: doc.contentHtml,
      dirty: false,
      encoding: doc.encoding,
      docStyles: doc.docStyles || undefined,
      mdMeta: doc.mdMeta || null,
      eol: doc.eol,
      disk: doc.disk,
    });
    setTabs((prev) => {
      // Replace a single empty Untitled tab so double-click open feels clean
      if (
        prev.length === 1 &&
        !prev[0].path &&
        !prev[0].dirty &&
        htmlToPlainText(prev[0].contentHtml).trim() === ""
      ) {
        return [tab];
      }
      return [...prev, tab];
    });
    setActiveId(tab.id);
    return true;
  }, [addRecent, flushActiveHtml]);

  // ---- Files changed by another app: clean tabs reload, edited tabs ask
  const reloadTab = useCallback(
    async (id, { force = false } = {}) => {
      const tab = tabsRef.current.find((t) => t.id === id);
      if (!tab?.path) return;
      const { seq } = saveSeqRef.current;
      let doc;
      try {
        doc = await readDocument(tab.path, { source: tab.mdSource });
      } catch (err) {
        if (force) {
          await showInfo(`Couldn't reload ${tab.title}.\n\n${err?.message || err}`);
        }
        return;
      }
      // Still being written: the next check picks up the finished file
      if (!force && (await fileStamp(tab.path)) !== doc.disk) return;
      const now = tabsRef.current.find((t) => t.id === id);
      if (
        !now ||
        now.path !== tab.path ||
        now.mdSource !== tab.mdSource ||
        saveSeqRef.current.seq !== seq ||
        (now.dirty && !force)
      ) {
        return;
      }
      updateTab(id, {
        contentHtml: doc.contentHtml,
        mdMeta: doc.mdMeta || null,
        encoding: doc.encoding,
        eol: doc.eol ?? now.eol,
        ...(doc.docStyles ? { docStyles: mergeDocStyles(doc.docStyles) } : {}),
        dirty: false,
        disk: doc.disk,
        diskConflict: null,
      });
    },
    [updateTab],
  );

  const checkDisk = useCallback(
    async ({ all = false } = {}) => {
      if (checkingDiskRef.current || saveSeqRef.current.busy) return;
      checkingDiskRef.current = true;
      try {
        const list = tabsRef.current.filter(
          (t) => t.path && (all || t.id === activeIdRef.current),
        );
        for (const { id, path } of list) {
          const { seq } = saveSeqRef.current;
          const stamp = await fileStamp(path);
          const tab = tabsRef.current.find((t) => t.id === id);
          // null: deleted, renamed or offline. Keep the tab as it is.
          if (!stamp || !tab || tab.path !== path || saveSeqRef.current.seq !== seq) continue;
          if (!tab.disk) updateTab(id, { disk: stamp });
          else if (stamp === tab.disk || stamp === tab.diskConflict) continue;
          else if (tab.dirty) updateTab(id, { diskConflict: stamp });
          else await reloadTab(id);
        }
      } finally {
        checkingDiskRef.current = false;
      }
    },
    [reloadTab, updateTab],
  );

  // Checked on a timer because change events don't work on network drives
  useEffect(() => {
    if (!ready || !isTauri()) return;
    const checkAll = () => checkDisk({ all: true });
    checkAll();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") checkDisk();
    }, 2000);
    window.addEventListener("focus", checkAll);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", checkAll);
    };
  }, [ready, checkDisk]);

  // ---- Drop files from Explorer onto the window
  useEffect(() => {
    if (!isTauri()) return;
    // Dragging a picture or text inside a note also counts as a drag here
    let internal = false;
    const isFileDrag = (e) =>
      !internal && [...(e.dataTransfer?.types || [])].includes("Files");
    const onStart = () => {
      internal = true;
    };
    const onEnd = () => {
      internal = false;
    };
    const onOver = (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
      setFileDrag(true);
    };
    const onLeave = (e) => {
      if (!e.relatedTarget) setFileDrag(false);
    };
    const onDrop = (e) => {
      setFileDrag(false);
      if (!isFileDrag(e)) {
        internal = false;
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      // Rust gets the paths and answers with "open-files" (see desktop.rs)
      // Must be a string: Tauri's own listener fails on anything else, and then
      // ours never runs. (It logs a harmless "JSON error" for this one.)
      const files = [...e.dataTransfer.files];
      if (files.length) {
        window.chrome?.webview?.postMessageWithAdditionalObjects?.("noteeasy-drop", files);
      }
    };
    const events = [
      ["dragstart", onStart],
      ["dragend", onEnd],
      ["dragenter", onOver],
      ["dragover", onOver],
      ["dragleave", onLeave],
      ["drop", onDrop],
    ];
    events.forEach(([name, fn]) => window.addEventListener(name, fn, true));
    return () => events.forEach(([name, fn]) => window.removeEventListener(name, fn, true));
  }, []);

  const exportActive = useCallback(
    async (kind) => {
      const html = flushActiveHtml();
      const tab = tabsRef.current.find((t) => t.id === activeIdRef.current);
      if (!tab) return;
      let contentHtml = html ?? tab.contentHtml;
      const plain = htmlToPlainText(contentHtml);
      if (tab.mdSource) contentHtml = markdownToHtml(plain).html;
      const target = await pickExportPath(
        suggestedSaveName(tab, plain).replace(/\.[^.\\/]+$/, "") + `.${kind}`,
        kind,
      );
      if (!target) return;
      const title = titleFromPath(target).replace(/\.[^.]+$/, "");
      try {
        await (kind === "pdf" ? exportPdf : exportHtml)(target, {
          contentHtml,
          title,
          docPath: tab.path,
          docStyles: tab.docStyles,
          fontFamily,
          fontSize,
          spaced: isMarkdownPath(tab.path),
        });
        setNotice({
          text: `Exported ${titleFromPath(target)}`,
          actions: [
            {
              label: "Show in folder",
              onClick: () => {
                revealItemInDir(target).catch(() => {});
                setNotice(null);
              },
            },
          ],
        });
      } catch (err) {
        await showInfo(`Couldn't export ${titleFromPath(target)}.\n\n${err?.message || err}`);
      }
    },
    [flushActiveHtml, fontFamily, fontSize],
  );

  // Messages clear themselves
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(t);
  }, [notice]);

  // The link bar belongs to the note it was opened on
  useEffect(() => setLinkEdit(null), [activeId]);

  const refreshHeadings = useCallback(() => {
    const next = editorRef.current?.getHeadings?.() ?? [];
    setHeadings((prev) =>
      prev.length === next.length &&
      prev.every((h, i) => h.text === next[i].text && h.level === next[i].level)
        ? prev
        : next,
    );
  }, []);

  const openFile = useCallback(async () => {
    const filePath = await pickOpenPath();
    if (!filePath) return;
    await openPath(filePath);
  }, [openPath]);

  // Open files from Explorer (file association / Open with)
  useEffect(() => {
    if (!ready || !isTauri()) return;
    let cancelled = false;
    let unlisten = null;
    const openPending = async () => {
      try {
        const paths = await invoke("take_startup_files");
        if (cancelled || !Array.isArray(paths) || !paths.length) return;
        for (const p of paths) {
          await openPath(p);
        }
      } catch (err) {
        console.error("Startup file open failed", err);
      }
    };
    openPending();
    // A second launch (right-click a file) hands its files to this window
    listen("open-files", openPending).then((fn) => {
      if (cancelled) fn();
      else {
        unlisten = fn;
        openPending();
      }
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [ready, openPath]);

  const onEditorUpdate = useCallback(
    (html) => {
      updateTab(activeIdRef.current, { contentHtml: html, dirty: true });
      const text = editorRef.current?.getText?.() ?? "";
      const stats = countTextStats(text);
      setWords(stats.words);
      setCharacters(stats.characters);
      refreshHeadings();
    },
    [updateTab, refreshHeadings],
  );

  // Refresh counts when switching tabs
  useEffect(() => {
    if (!ready || !activeTab) return;
    // Prefer live editor text; fall back to stripping HTML roughly via editor after mount
    const t = setTimeout(() => {
      const text = editorRef.current?.getText?.();
      if (text != null) {
        const stats = countTextStats(text);
        setWords(stats.words);
        setCharacters(stats.characters);
      }
      refreshHeadings();
    }, 0);
    return () => clearTimeout(t);
  }, [ready, activeTab?.id, activeTab?.path, activeTab?.mdSource, activeTab?.disk, refreshHeadings]);

  const handleAction = useCallback(
    async (action, payload) => {
      const ed = editorRef.current;
      switch (action) {
        case "new":
          newTab();
          break;
        case "open":
          await openFile();
          break;
        case "save":
          await saveTab(activeIdRef.current);
          break;
        case "saveAs":
          await saveTab(activeIdRef.current, { saveAs: true });
          break;
        case "exit":
          await persistSession();
          await getCurrentWindow().close();
          break;
        case "undo":
          ed?.undo();
          break;
        case "redo":
          ed?.redo();
          break;
        case "cut":
          document.execCommand("cut");
          break;
        case "copy":
          document.execCommand("copy");
          break;
        case "paste":
          document.execCommand("paste");
          break;
        case "selectAll":
          ed?.selectAll();
          break;
        case "find":
          setFindMode((m) => (m ? null : "find"));
          break;
        case "replace":
          setFindMode("find");
          break;
        case "wordWrap":
          setWordWrap((v) => !v);
          break;
        case "font":
          setFontOpen(true);
          break;
        case "setFontSize":
          if (typeof payload === "number" && payload > 0) {
            ed?.setFontSize(payload);
          }
          break;
        case "nudgeFontSize":
          if (typeof payload === "number" && payload !== 0) {
            ed?.nudgeFontSize?.(payload);
          }
          break;
        case "setTextColor":
          if (payload) ed?.setTextColor(payload);
          break;
        case "clearTextColor":
          ed?.clearTextColor();
          break;
        case "restoreSelection":
          if (payload?.from != null && payload?.to != null) {
            ed?.restoreSelection?.(payload.from, payload.to);
          }
          break;
        case "setDocStyle":
          ed?.setDocStyle(payload || "body");
          break;
        case "updateStyleToMatch": {
          const styleId = payload?.styleId || payload || ed?.getDocStyle?.() || "body";
          if (payload?.from != null && payload?.to != null) {
            ed?.restoreSelection?.(payload.from, payload.to);
          }
          if (!STYLE_IDS.includes(styleId)) break;
          const sample = ed?.sampleStyleFromSelection?.();
          if (!sample) break;
          const tab = tabsRef.current.find((t) => t.id === activeIdRef.current);
          if (!tab) break;
          // Replace the style wholesale so cleared attrs (no color/highlight) stick
          const nextStyles = {
            ...mergeDocStyles(tab.docStyles),
            [styleId]: { ...sample },
          };
          // Push marks + CSS onto every matching paragraph first (visible now)
          ed?.applyStyleToMatching?.(styleId, sample);
          updateTab(activeIdRef.current, {
            docStyles: nextStyles,
            contentHtml: ed?.getHTML?.() ?? tab.contentHtml,
            dirty: true,
          });
          break;
        }
        case "bold":
          ed?.bold();
          break;
        case "italic":
          ed?.italic();
          break;
        case "strike":
          ed?.strike();
          break;
        case "bulletList":
          ed?.bulletList();
          break;
        case "orderedList":
          ed?.orderedList();
          break;
        case "highlight":
        case "highlightYellow": {
          const color = payload || "#ffeb3b";
          lockHighlightUi(true, color);
          ed?.highlight(color);
          break;
        }
        case "highlightRed":
          lockHighlightUi(true, "#ffcdd2");
          ed?.highlight("#ffcdd2");
          break;
        case "highlightGreen":
          lockHighlightUi(true, "#c8e6c9");
          ed?.highlight("#c8e6c9");
          break;
        case "highlightBlue":
          lockHighlightUi(true, "#bbdefb");
          ed?.highlight("#bbdefb");
          break;
        case "clearHighlight":
          lockHighlightUi(false, null);
          ed?.clearHighlight();
          break;
        case "clearFormatting":
          ed?.clearFormatting();
          break;
        case "zoomIn":
          setZoom((z) => Math.min(500, z + 10));
          break;
        case "zoomOut":
          setZoom((z) => Math.max(10, z - 10));
          break;
        case "zoomReset":
          setZoom(100);
          break;
        case "setZoom":
          if (typeof payload === "number" && Number.isFinite(payload)) {
            setZoom(Math.min(500, Math.max(10, Math.round(payload))));
          }
          break;
        case "statusBar":
          setStatusBar((v) => !v);
          break;
        case "darkMode":
          setDarkMode((v) => !v);
          break;
        case "dictate":
          toggleDictationRef.current?.();
          break;
        case "openRecent":
          if (!(await openPath(payload))) {
            setRecentFiles((prev) => prev.filter((p) => p !== payload));
          }
          break;
        case "clearRecent":
          setRecentFiles([]);
          break;
        case "exportPdf":
          await exportActive("pdf");
          break;
        case "exportHtml":
          await exportActive("html");
          break;
        case "spellCheck":
          setSpellCheck((v) => !v);
          break;
        case "outline":
          setOutlineOpen((v) => !v);
          break;
        case "taskList":
          ed?.taskList();
          break;
        case "insertTable":
          ed?.insertTable();
          break;
        case "tableOp":
          ed?.tableOp(payload);
          break;
        case "replaceRange":
          ed?.replaceRange(payload);
          break;
        case "link": {
          const tab = tabsRef.current.find((t) => t.id === activeIdRef.current);
          if (editorModeOf(tab) === "plain") {
            setNotice({ text: "Plain text files can't hold links. Save as .md, .rtf or .nte first." });
          } else {
            setLinkEdit({ href: ed?.getLink() || "" });
          }
          break;
        }
        case "markdownSource":
          toggleMarkdownSource();
          break;
        default:
          break;
      }
    },
    [newTab, openFile, openPath, exportActive, persistSession, saveTab, updateTab, lockHighlightUi, toggleMarkdownSource],
  );

  // Keyboard shortcuts
  useEffect(() => {
    function onKeyDown(e) {
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (ctrl && key === "n") {
        e.preventDefault();
        handleAction("new");
      } else if (ctrl && e.shiftKey && key === "o") {
        e.preventDefault();
        handleAction("outline");
      } else if (ctrl && !e.shiftKey && key === "k") {
        e.preventDefault();
        handleAction("link");
      } else if (e.key === "F7") {
        e.preventDefault();
        handleAction("spellCheck");
      } else if (ctrl && key === "o") {
        e.preventDefault();
        handleAction("open");
      } else if (ctrl && e.shiftKey && key === "s") {
        e.preventDefault();
        handleAction("saveAs");
      } else if (ctrl && key === "s") {
        e.preventDefault();
        handleAction("save");
      } else if (ctrl && key === "f") {
        e.preventDefault();
        handleAction("find");
      } else if (ctrl && !e.shiftKey && key === "h") {
        e.preventDefault();
        handleAction("replace");
      } else if (ctrl && e.shiftKey && key === "h") {
        e.preventDefault();
        handleAction("highlight");
      } else if (ctrl && e.shiftKey && key === "m") {
        e.preventDefault();
        handleAction("markdownSource");
      } else if (ctrl && key === "b") {
        e.preventDefault();
        handleAction("bold");
      } else if (ctrl && key === "i") {
        e.preventDefault();
        handleAction("italic");
      } else if (ctrl && (key === "=" || key === "+")) {
        e.preventDefault();
        handleAction("zoomIn");
      } else if (ctrl && key === "-") {
        e.preventDefault();
        handleAction("zoomOut");
      } else if (ctrl && key === "0") {
        e.preventDefault();
        handleAction("zoomReset");
      } else if (ctrl && key === "w") {
        e.preventDefault();
        closeTab(activeIdRef.current);
      } else if (e.key === "F3") {
        e.preventDefault();
        if (e.shiftKey) {
          const ok = editorRef.current?.findPrev(findQuery);
          setFindStatus(ok ? "" : "Not found");
        } else {
          const ok = editorRef.current?.findNext(findQuery);
          setFindStatus(ok ? "" : "Not found");
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeTab, findQuery, handleAction]);

  if (!ready || !activeTab) {
    return <div className={`app${darkMode ? " dark" : ""}`} />;
  }

  const editorMode = editorModeOf(activeTab);
  const canInsert = editorMode !== "plain";

  return (
    <div className={`app${darkMode ? " dark" : ""}${fileDrag ? " file-drag" : ""}`}>
      <TabBar
        tabs={tabs}
        activeId={activeTab.id}
        onSelect={(id) => {
          flushActiveHtml();
          setActiveId(id);
          setCtxMenu(null);
        }}
        onClose={closeTab}
        onCloseLeft={closeTabsLeft}
        onCloseRight={closeTabsRight}
        onCloseOthers={closeOtherTabs}
        onCloseAll={closeAllTabs}
        onNew={newTab}
      />
      <FormatToolbar
        onAction={handleAction}
        active={activeFormats}
        selectionFontSize={activeFormats.fontSize}
        baseFontSize={fontSize}
        lastCustomHighlight={lastCustomHighlight}
        lastCustomTextColor={lastCustomTextColor}
        darkMode={darkMode}
        dictating={dictating}
        findOpen={!!findMode}
        canInsert={canInsert}
        recentFiles={recentFiles}
        textColorInputRef={textColorInputRef}
        highlightColorInputRef={highlightColorInputRef}
      />
      <input
        ref={textColorInputRef}
        type="color"
        className="sr-color-input"
        defaultValue="#00897b"
        onChange={(e) => {
          const color = e.target.value;
          setLastCustomTextColor(color);
          handleAction("setTextColor", color);
        }}
        tabIndex={-1}
        aria-hidden="true"
      />
      <input
        ref={highlightColorInputRef}
        type="color"
        className="sr-color-input"
        defaultValue="#c8e6c9"
        onChange={(e) => {
          const color = e.target.value;
          setLastCustomHighlight(color);
          handleAction("highlight", color);
        }}
        tabIndex={-1}
        aria-hidden="true"
      />
      <FindBar
        mode={findMode}
        query={findQuery}
        replaceWith={replaceWith}
        onQueryChange={setFindQuery}
        onReplaceChange={setReplaceWith}
        onFindNext={() => {
          const ok = editorRef.current?.findNext(findQuery);
          setFindStatus(ok ? "" : "Not found");
        }}
        onFindPrev={() => {
          const ok = editorRef.current?.findPrev(findQuery);
          setFindStatus(ok ? "" : "Not found");
        }}
        onReplace={() => {
          editorRef.current?.replaceCurrent(findQuery, replaceWith);
        }}
        onReplaceAll={() => {
          editorRef.current?.replaceAll(findQuery, replaceWith);
        }}
        onClose={() => {
          setFindMode(null);
          setFindStatus("");
          editorRef.current?.focus();
        }}
        status={findStatus}
      />
      {linkEdit && (
        <LinkBar
          href={linkEdit.href}
          error={linkEdit.error}
          onApply={(value) => {
            if (editorRef.current?.setLink(value)) setLinkEdit(null);
            else setLinkEdit((l) => ({ ...l, error: value.trim() ? "That link can't be used" : "Enter a link" }));
          }}
          onRemove={() => {
            editorRef.current?.removeLink();
            setLinkEdit(null);
          }}
          onClose={() => {
            setLinkEdit(null);
            editorRef.current?.focus();
          }}
        />
      )}
      <DictationBar
        listening={dictating}
        activity={dictActivity}
        error={dictError}
        download={dictDownload}
        onDownload={downloadDictationModel}
        onCancelDownload={() => setDictDownload(null)}
        onStop={stopDictation}
        onDismiss={() => setDictError(null)}
      />
      <div className="editor-row">
      <NotepadEditor
        key={`${activeTab.id}:${editorMode}`}
        ref={editorRef}
        mode={editorMode}
        docPath={activeTab.path}
        spellCheck={spellCheck}
        contentHtml={activeTab.contentHtml}
        fontFamily={fontFamily}
        baseFontSize={displayFontSize}
        wordWrap={wordWrap}
        docStyles={activeTab.docStyles}
        onUpdate={onEditorUpdate}
        onSelectionChange={({ line: ln, column: col }) => {
          setLine(ln);
          setColumn(col);
        }}
        onActiveFormatsChange={onActiveFormatsChange}
        onContextMenu={async (pos) => {
          let spelling = null;
          if (spellCheck && pos.word) {
            const suggestions = await invoke("spell_suggest", { word: pos.word.text }).catch(
              () => null,
            );
            if (suggestions) spelling = { ...pos.word, suggestions };
          }
          setCtxMenu({ ...pos, spelling });
        }}
      />
      {outlineOpen && (
        <Outline
          headings={headings}
          onJump={(i) => editorRef.current?.jumpToHeading(i)}
        />
      )}
      </div>
      {activeTab.diskConflict && (
        <NoticeBar
          text={`${activeTab.title} was changed by another app. You have unsaved edits.`}
          actions={[
            { label: "Load new version", onClick: () => reloadTab(activeTab.id, { force: true }) },
            {
              label: "Keep mine",
              primary: true,
              onClick: () =>
                updateTab(activeTab.id, { disk: activeTab.diskConflict, diskConflict: null }),
            },
          ]}
        />
      )}
      {notice && <NoticeBar text={notice.text} actions={notice.actions} />}
      <UpdateBanner
        manualCheckToken={updateCheckToken}
        onBeforeInstall={async () => {
          flushActiveHtml();
          await persistSession();
        }}
      />
      <StatusBar
        onCheckUpdates={() => setUpdateCheckToken((n) => n + 1)}
        line={line}
        column={column}
        zoom={zoom}
        encoding={activeTab.encoding}
        markdown={
          isMarkdownPath(activeTab.path)
            ? activeTab.mdSource
              ? "source"
              : "formatted"
            : null
        }
        onToggleMarkdown={() => handleAction("markdownSource")}
        outline={outlineOpen ? "open" : headings.length ? "closed" : null}
        onToggleOutline={() => handleAction("outline")}
        visible={statusBar}
        words={words}
        characters={characters}
        onZoomChange={(z) => handleAction("setZoom", z)}
      />
      {ctxMenu && (
        <EditorContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          currentStyle={ctxMenu.docStyle || activeFormats.docStyle || "body"}
          active={activeFormats}
          selectionFrom={ctxMenu.selectionFrom}
          selectionTo={ctxMenu.selectionTo}
          spelling={ctxMenu.spelling}
          spellCheck={spellCheck}
          inTable={ctxMenu.inTable}
          onLink={ctxMenu.onLink}
          canInsert={canInsert}
          onAction={handleAction}
          onClose={() => setCtxMenu(null)}
          onCustomHighlight={(anchorEl) => {
            openNativeColorPicker(
              highlightColorInputRef.current,
              anchorEl || document.querySelector(".ctx-menu"),
              lastCustomHighlight || "#c8e6c9",
            );
          }}
        />
      )}
      {fontOpen && (
        <FontDialog
          fontFamily={fontFamily}
          fontSize={fontSize}
          onCancel={() => setFontOpen(false)}
          onApply={({ family, size }) => {
            setFontFamily(family);
            setFontSize(size);
            setFontOpen(false);
          }}
        />
      )}
    </div>
  );
}

/** "plain" (.txt), "rich" (untitled/.nte/.rtf), "markdown", or "source" (raw markdown). */
function editorModeOf(tab) {
  if (isMarkdownPath(tab?.path)) return tab.mdSource ? "source" : "markdown";
  return !tab?.path || isRichNotePath(tab.path) || isRtfPath(tab.path) ? "rich" : "plain";
}
