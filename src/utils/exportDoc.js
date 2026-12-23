import { invoke } from "@tauri-apps/api/core";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { buildDocStylesCss } from "../state/docStyles.js";
import { readLocalImage, resolveLocalImage } from "./localImages.js";

const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function exportCss({ fontFamily, fontSize, docStyles, spaced }) {
  return `
.doc { font: ${fontSize}px/1.4 "${fontFamily.replace(/["\\;{}<>]/g, "")}", Consolas, monospace; color: #1a1a1a; background: #fff;
  white-space: pre-wrap; overflow-wrap: anywhere; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.doc p, .doc h1, .doc h2, .doc h3, .doc h4, .doc h5 { margin: 0; min-height: 1.4em; font-weight: inherit; }
.doc h1, .doc h2, .doc h3, .doc h4, .doc h5 { ${spaced ? "font-weight: 700; margin-top: 0.5em;" : ""} break-after: avoid; }
${spaced ? ".doc > * { margin-bottom: 0.6em !important; }" : ""}
.doc ul, .doc ol { margin: 0; padding-left: 1.5em; }
.doc a { color: #0b63c4; }
.doc code { background: #eee; border-radius: 4px; padding: 0.05em 0.3em; font: 0.92em Consolas, monospace; }
.doc pre { background: #f3f3f3; border-radius: 6px; padding: 8px 10px; margin: 4px 0; white-space: pre-wrap; }
.doc pre code { background: none; padding: 0; }
.doc blockquote { margin: 4px 0; padding-left: 12px; border-left: 3px solid #bbb; color: #444; }
.doc hr { border: 0; border-top: 1px solid #bbb; margin: 10px 0; }
.doc img { max-width: 100%; }
.doc mark { background: #ffeb3b; color: inherit; border-radius: 3px; }
.doc table { border-collapse: collapse; margin: 6px 0; white-space: normal; }
.doc th, .doc td { border: 1px solid #bbb; padding: 3px 8px; vertical-align: top; text-align: left; }
.doc th { background: #f3f3f3; }
.doc tr, .doc img { break-inside: avoid; }
.doc ul[data-type="taskList"] { list-style: none; padding-left: 0.2em; }
.doc ul[data-type="taskList"] li { display: flex; gap: 0.4em; }
.doc li[data-checked="true"] > div { text-decoration: line-through; color: #777; }
${buildDocStylesCss(docStyles, fontSize, ".doc").replace(/\bp(\[data-doc-style="(?!body))/g, "$1")}`;
}

const toDataUrl = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/** Note HTML → { css, body } with real headings and local images built in. */
async function buildExport({ contentHtml, docPath, ...look }) {
  const doc = new DOMParser().parseFromString(contentHtml || "<p></p>", "text/html");
  for (const p of doc.querySelectorAll("p[data-doc-style]")) {
    const style = p.getAttribute("data-doc-style");
    const level = style === "title" ? 1 : Number(/^heading(\d)$/.exec(style)?.[1]);
    if (!level) continue;
    const h = doc.createElement(`h${level}`);
    h.setAttribute("data-doc-style", style);
    h.append(...p.childNodes);
    p.replaceWith(h);
  }
  for (const box of doc.querySelectorAll("input")) box.setAttribute("disabled", "");
  for (const a of doc.querySelectorAll("a[href]")) {
    if (/^\s*(javascript|vbscript|data):/i.test(a.getAttribute("href"))) a.removeAttribute("href");
  }
  await Promise.all(
    [...doc.querySelectorAll("img")].map(async (img) => {
      const path = resolveLocalImage(img.getAttribute("src"), docPath);
      if (!path) return;
      try {
        img.setAttribute("src", await toDataUrl(await readLocalImage(path)));
      } catch {
        img.replaceWith(img.getAttribute("alt") || "");
      }
    }),
  );
  return { css: exportCss(look), body: doc.body.innerHTML };
}

export async function exportHtml(filePath, { title, ...opts }) {
  const { css, body } = await buildExport(opts);
  await writeTextFile(
    filePath,
    `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
body { max-width: 860px; margin: 32px auto; padding: 0 20px; background: #fff; }${css}
</style>
</head>
<body>
<main class="doc">${body}</main>
</body>
</html>
`,
  );
}

/**
 * The webview can only print its own page, so put a copy of the note on it
 * that shows in print and never on screen (see @media print in styles.css).
 */
export async function exportPdf(filePath, { title, ...opts }) {
  const { css, body } = await buildExport(opts);
  const host = document.createElement("div");
  host.id = "print-root";
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `<style>${css}</style><div class="doc">${body}</div>`;
  document.body.appendChild(host);
  const oldTitle = document.title;
  document.title = title;
  try {
    // Web images get a few seconds; a dead link mustn't hang the export
    await Promise.race([
      Promise.all([...shadow.querySelectorAll("img")].map((img) => img.decode().catch(() => {}))),
      new Promise((resolve) => setTimeout(resolve, 8000)),
    ]);
    await invoke("export_pdf", { path: filePath });
  } finally {
    document.title = oldTitle;
    host.remove();
  }
}
