import { open, save, ask, message } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { readFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { htmlToMarkdown, isMarkdownPath, markdownToHtml } from "./markdown.js";
import { decodeRtfBytes, htmlToRtf, isRtfPath, rtfToHtml } from "./rtf.js";
import {
  htmlToPlainText,
  isRichNotePath,
  plainTextToHtml,
  titleFromPath,
} from "../state/tabs.js";

const OPEN_FILTERS = [
  {
    name: "Text, Markdown, Rich Text, NoteEasy",
    extensions: ["txt", "md", "markdown", "rtf", "nte", "text", "log", "mdown", "mkd", "mdx"],
  },
  { name: "All Files", extensions: ["*"] },
];

/** prefer: "rich" | "plain" | "markdown" | "rtf" */
function saveFilters(prefer) {
  const byKind = {
    rich: { name: "NoteEasy Note", extensions: ["nte"] },
    markdown: { name: "Markdown", extensions: ["md", "markdown"] },
    rtf: { name: "Rich Text Format", extensions: ["rtf"] },
    plain: { name: "Plain Text", extensions: ["txt", "text", "log"] },
  };
  const first = byKind[prefer] ? prefer : "plain";
  const order = [first, ...Object.keys(byKind).filter((k) => k !== first)];
  return [...order.map((k) => byKind[k]), { name: "All Files", extensions: ["*"] }];
}

/** Force a visible arrow cursor before native OS dialogs (WebView I-beam often vanishes on them). */
export async function prepareForNativeDialog() {
  try {
    document.documentElement.classList.add("native-dialog-open");
    document.body.style.cursor = "default";
    document.documentElement.style.cursor = "default";
    if (document.activeElement?.blur) document.activeElement.blur();
    // Let the browser apply the arrow before the OS dialog opens
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await new Promise((r) => setTimeout(r, 40));
  } catch {
    /* ignore */
  }
}

export function restoreAfterNativeDialog() {
  try {
    document.documentElement.classList.remove("native-dialog-open");
    document.body.style.cursor = "";
    document.documentElement.style.cursor = "";
  } catch {
    /* ignore */
  }
}

export async function pickOpenPath() {
  await prepareForNativeDialog();
  try {
    return await open({
      multiple: false,
      directory: false,
      filters: OPEN_FILTERS,
    });
  } finally {
    restoreAfterNativeDialog();
  }
}

export async function pickSavePath(defaultPath, { prefer = "plain" } = {}) {
  await prepareForNativeDialog();
  try {
    return await save({
      defaultPath: defaultPath || undefined,
      filters: saveFilters(prefer),
    });
  } finally {
    restoreAfterNativeDialog();
  }
}

/** kind: "pdf" | "html" */
export async function pickExportPath(defaultPath, kind) {
  await prepareForNativeDialog();
  try {
    return await save({
      defaultPath,
      filters: [
        kind === "pdf"
          ? { name: "PDF", extensions: ["pdf"] }
          : { name: "Web page", extensions: ["html", "htm"] },
      ],
    });
  } finally {
    restoreAfterNativeDialog();
  }
}

/** Changes whenever the file on disk does; null if the file can't be reached. */
export async function fileStamp(filePath) {
  try {
    return await invoke("file_stamp", { path: filePath });
  } catch {
    return null;
  }
}

/** Decode text the way Notepad does: BOM first, then UTF-8, then ANSI. */
export function decodeText(bytes) {
  let encoding = "UTF-8";
  let text;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = "UTF-16 LE";
    text = new TextDecoder("utf-16le").decode(bytes);
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = "UTF-16 BE";
    text = new TextDecoder("utf-16be").decode(bytes);
  } else {
    if (bytes.subarray(0, 8192).includes(0)) {
      throw new Error("This doesn't look like a text file, so NoteEasy can't open it.");
    }
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      encoding = "ANSI";
      text = new TextDecoder("windows-1252").decode(bytes);
    }
  }
  return { text, encoding, eol: text.includes("\r\n") ? "\r\n" : "\n" };
}

/** opts.source: give a markdown file as raw lines (source view). */
export async function readDocument(filePath, opts = {}) {
  // Stamp first: a change during the read then shows up as a newer stamp
  const disk = await fileStamp(filePath);
  return { ...(await parseDocument(filePath, opts)), disk };
}

async function parseDocument(filePath, { source = false }) {
  if (isRtfPath(filePath)) {
    const bytes = await readFile(filePath);
    return { contentHtml: rtfToHtml(decodeRtfBytes(bytes)), docStyles: null, encoding: "RTF" };
  }
  const { text: raw, encoding, eol } = decodeText(await readFile(filePath));
  if (isMarkdownPath(filePath)) {
    const { html, meta } = markdownToHtml(raw);
    return {
      contentHtml: source ? plainTextToHtml(raw.replace(/\r?\n$/, "")) : html,
      docStyles: null,
      encoding,
      mdMeta: meta,
    };
  }
  if (isRichNotePath(filePath)) {
    const trimmed = raw.trim();
    if (trimmed.startsWith("{")) {
      const parsed = JSON.parse(trimmed);
      return {
        contentHtml: parsed.contentHtml || plainTextToHtml(parsed.text || ""),
        docStyles: parsed.docStyles || null,
        encoding: "UTF-8",
      };
    }
    return { contentHtml: trimmed || "<p></p>", docStyles: null, encoding: "UTF-8" };
  }
  return { contentHtml: plainTextToHtml(raw), docStyles: null, encoding, eol };
}

/** Source-view lines back to file text, with the file's own line endings. */
function rawMarkdownText(contentHtml, meta) {
  let text = htmlToPlainText(contentHtml);
  if (meta?.trailingNewline !== false && text && !text.endsWith("\n")) text += "\n";
  return meta?.eol === "\r\n" ? text.replace(/\r?\n/g, "\r\n") : text;
}

/**
 * Tabs saved by versions before markdown/RTF support hold the file's raw text.
 * Turn them into formatted tabs, or saving would escape every "#" and "*".
 */
export async function upgradeRestoredTab(tab) {
  const md = isMarkdownPath(tab.path) && !tab.mdMeta;
  const rawRtf =
    isRtfPath(tab.path) && htmlToPlainText(tab.contentHtml).trimStart().startsWith("{\\rtf");
  if (!md && !rawRtf) return tab;
  if (!tab.dirty) {
    try {
      return { ...tab, ...(await readDocument(tab.path)), docStyles: tab.docStyles };
    } catch {
      /* file moved or offline: convert what the session has */
    }
  }
  const text = htmlToPlainText(tab.contentHtml);
  if (rawRtf) return { ...tab, contentHtml: rtfToHtml(text), encoding: "RTF" };
  const { html, meta } = markdownToHtml(text);
  return { ...tab, contentHtml: html, mdMeta: meta };
}

/**
 * opts.mdMeta: conventions of the markdown file being saved.
 * opts.mdSource: content is raw markdown lines (source view).
 * opts.fontFamily / opts.fontSize: base font for RTF.
 * opts.eol: line ending of the plain-text file being saved.
 */
export async function writeDocument(filePath, contentHtml, docStyles = null, opts = {}) {
  if (isMarkdownPath(filePath)) {
    const md = opts.mdSource
      ? rawMarkdownText(contentHtml, opts.mdMeta)
      : htmlToMarkdown(contentHtml, opts.mdMeta);
    await writeTextFile(filePath, md);
  } else if (isRtfPath(filePath)) {
    await writeTextFile(
      filePath,
      htmlToRtf(contentHtml, { fontFamily: opts.fontFamily, fontSize: opts.fontSize, docStyles }),
    );
  } else if (isRichNotePath(filePath)) {
    const payload = JSON.stringify(
      {
        version: 1,
        contentHtml,
        text: htmlToPlainText(contentHtml),
        docStyles: docStyles || undefined,
      },
      null,
      2,
    );
    await writeTextFile(filePath, payload);
  } else {
    const text = htmlToPlainText(contentHtml);
    await writeTextFile(filePath, opts.eol === "\r\n" ? text.replace(/\r?\n/g, "\r\n") : text);
  }
  return titleFromPath(filePath);
}

export async function confirmDiscard(title) {
  await prepareForNativeDialog();
  try {
    return await ask(`Do you want to save changes to ${title}?`, {
      title: "NoteEasy",
      kind: "warning",
      okLabel: "Save",
      cancelLabel: "Don't Save",
    });
  } finally {
    restoreAfterNativeDialog();
  }
}

export async function showInfo(text) {
  await prepareForNativeDialog();
  try {
    await message(text, { title: "NoteEasy", kind: "info" });
  } finally {
    restoreAfterNativeDialog();
  }
}
