import { Marked } from "marked";

/**
 * Markdown <-> editor HTML.
 *
 * Parsing uses GitHub-flavored Markdown (a superset of CommonMark) plus the
 * common extras: ==highlight==, YAML/TOML front matter. When a file is opened we
 * also note its writing conventions (bullet character, * vs _, line endings) so
 * saving writes it back the same way.
 */

export const MARKDOWN_EXTENSIONS = ["md", "markdown", "mdown", "mkd", "mdx"];

export function isMarkdownPath(filePath) {
  return /\.(md|markdown|mdown|mkd|mdx)$/i.test(filePath || "");
}

export function defaultMdMeta() {
  return {
    frontmatter: "",
    bullet: "-",
    em: "*",
    strong: "**",
    eol: "\n",
    trailingNewline: true,
    tightHeadings: false,
  };
}

const highlightExt = {
  name: "highlight",
  level: "inline",
  start(src) {
    const i = src.indexOf("==");
    return i < 0 ? undefined : i;
  },
  tokenizer(src) {
    const m = /^==(?=\S)([\s\S]*?\S)==(?!=)/.exec(src);
    if (!m) return undefined;
    return {
      type: "highlight",
      raw: m[0],
      tokens: this.lexer.inlineTokens(m[1]),
    };
  },
};

const marked = new Marked({ gfm: true, breaks: false });
marked.use({ extensions: [highlightExt] });

const FRONTMATTER_RE = /^(---|\+\+\+)[ \t]*\r?\n[\s\S]*?\r?\n\1[ \t]*(?:\r?\n|$)/;

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function detectMeta(md) {
  const meta = defaultMdMeta();
  meta.eol = /\r\n/.test(md) ? "\r\n" : "\n";
  meta.trailingNewline = md === "" || /\n$/.test(md);
  const fm = FRONTMATTER_RE.exec(md);
  if (fm) meta.frontmatter = fm[0].replace(/\r\n/g, "\n").replace(/\n?$/, "\n");
  // "# Heading" directly followed by text, never by a blank line
  const lines = md.split(/\r?\n/);
  const after = lines.flatMap((l, i) =>
    /^#{1,6}[ \t]+\S/.test(l) && i + 1 < lines.length - 1 ? [lines[i + 1].trim() !== ""] : [],
  );
  meta.tightHeadings = after.filter(Boolean).length > after.length / 2;
  const bullet = /^[ \t]*([-*+])[ \t]+\S/m.exec(md.slice(fm ? fm[0].length : 0));
  if (bullet) meta.bullet = bullet[1];
  if (/(^|[^\w_])__\S[^\n]*?\S__(?!\w)/.test(md) && !/\*\*\S/.test(md)) meta.strong = "__";
  if (/(^|[^\w_])_[^\s_][^\n_]*_(?!\w)/.test(md) && !/(^|[^*])\*[^\s*][^\n*]*\*(?!\*)/.test(md)) meta.em = "_";
  return meta;
}

/* ---------- Markdown -> HTML ---------- */

function inlineHtml(tokens) {
  let out = "";
  for (const t of tokens || []) {
    switch (t.type) {
      case "text":
        out += t.tokens ? inlineHtml(t.tokens) : textHtml(t.text);
        break;
      case "escape":
        out += esc(t.text);
        break;
      case "strong":
        out += `<strong>${inlineHtml(t.tokens)}</strong>`;
        break;
      case "em":
        out += `<em>${inlineHtml(t.tokens)}</em>`;
        break;
      case "del":
        out += `<s>${inlineHtml(t.tokens)}</s>`;
        break;
      case "highlight":
        out += `<mark>${inlineHtml(t.tokens)}</mark>`;
        break;
      case "codespan":
        // marked already decodes entities in code spans? It keeps them raw-escaped.
        out += `<code>${esc(decodeEntities(t.text))}</code>`;
        break;
      case "link":
        out += `<a href="${esc(t.href)}"${t.title ? ` title="${esc(t.title)}"` : ""}>${inlineHtml(t.tokens)}</a>`;
        break;
      case "image":
        out += `<img src="${esc(t.href)}" alt="${esc(t.text)}"${t.title ? ` title="${esc(t.title)}"` : ""}>`;
        break;
      case "br":
        out += "<br>";
        break;
      case "html":
        out += esc(t.raw);
        break;
      default:
        out += esc(t.raw ?? t.text ?? "");
    }
  }
  return out;
}

function decodeEntities(s) {
  return String(s)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Soft line breaks keep the source's line layout, so saving doesn't rewrap. */
function textHtml(text) {
  return esc(decodeEntities(text)).replace(/\n/g, '<br data-soft="">');
}

function blockHtml(tokens) {
  let out = "";
  for (const t of tokens || []) {
    switch (t.type) {
      case "space":
      case "def":
        break;
      case "heading": {
        const level = Math.min(t.depth, 5);
        out += `<p data-doc-style="heading${level}">${inlineHtml(t.tokens)}</p>`;
        break;
      }
      case "paragraph":
        out += `<p>${inlineHtml(t.tokens)}</p>`;
        break;
      case "text":
        out += `<p>${t.tokens ? inlineHtml(t.tokens) : textHtml(t.text)}</p>`;
        break;
      case "code": {
        const lang = (t.lang || "").trim().split(/\s+/)[0];
        out += `<pre><code${lang ? ` class="language-${esc(lang)}"` : ""}>${esc(t.text)}</code></pre>`;
        break;
      }
      case "blockquote":
        out += `<blockquote>${blockHtml(t.tokens) || "<p></p>"}</blockquote>`;
        break;
      case "hr":
        out += "<hr>";
        break;
      case "list":
        out += listHtml(t);
        break;
      case "table": {
        const row = (cells, tag) =>
          `<tr>${cells.map((c) => `<${tag}><p>${inlineHtml(c.tokens)}</p></${tag}>`).join("")}</tr>`;
        out += `<table><tbody>${row(t.header, "th")}${t.rows.map((r) => row(r, "td")).join("")}</tbody></table>`;
        break;
      }
      case "html":
        // Raw HTML stays as literal text lines so it survives a round trip.
        out += String(t.raw)
          .replace(/\n+$/, "")
          .split("\n")
          .map((l) => `<p>${esc(l)}</p>`)
          .join("");
        break;
      default:
        if (t.raw) out += `<p>${esc(t.raw.trim())}</p>`;
    }
  }
  return out;
}

function listHtml(t) {
  const allTasks = t.items.length > 0 && t.items.every((i) => i.task);
  const items = t.items
    .map((item) => {
      let inner = blockHtml(item.tokens.filter((x) => x.type !== "checkbox"));
      if (!inner) inner = "<p></p>";
      if (allTasks) {
        return `<li data-type="taskItem" data-checked="${item.checked ? "true" : "false"}">${inner}</li>`;
      }
      if (item.task) {
        inner = inner.replace(/^<p>/, `<p>[${item.checked ? "x" : " "}] `);
      }
      return `<li>${inner}</li>`;
    })
    .join("");
  if (allTasks) return `<ul data-type="taskList">${items}</ul>`;
  if (t.ordered) {
    const start = Number(t.start);
    return `<ol${start && start !== 1 ? ` start="${start}"` : ""}>${items}</ol>`;
  }
  return `<ul>${items}</ul>`;
}

/** Parse a markdown document. Returns editor HTML and the file's conventions. */
export function markdownToHtml(md) {
  const source = String(md ?? "");
  const meta = detectMeta(source);
  let body = source.replace(/\r\n?/g, "\n");
  const fm = FRONTMATTER_RE.exec(body);
  if (fm) body = body.slice(fm[0].length);
  const tokens = marked.lexer(body);
  const html = blockHtml(tokens) || "<p></p>";
  return { html, meta };
}

/** Heuristic: does pasted plain text look like markdown worth formatting? */
export function looksLikeMarkdown(text) {
  const s = String(text || "");
  if (s.length < 3) return false;
  const strong = [
    /^#{1,6}[ \t]+\S/m,
    /^[ \t]*```/m,
    /^[ \t]*[-*+][ \t]+\[[ xX]\][ \t]/m,
    /^\|?[ \t]*:?-{3,}:?[ \t]*\|/m,
    /\*\*[^*\n]+\*\*/,
    /\[[^\]\n]+\]\((?:https?:|mailto:|\/|\.|#)[^)\s]*\)/,
  ];
  const weak = [
    /^>[ \t]?\S/m,
    /^[ \t]*[-*+][ \t]+\S[\s\S]*\n[ \t]*[-*+][ \t]+\S/m,
    /^[ \t]*\d+[.)][ \t]+\S[\s\S]*\n[ \t]*\d+[.)][ \t]+\S/m,
    /`[^`\n]+`/,
    /(^|\s)(?:\*|_)[^\s*_][^*_\n]*(?:\*|_)(?=\s|$|[.,!?])/m,
    /~~[^~\n]+~~/,
  ];
  if (strong.some((r) => r.test(s))) return true;
  return weak.filter((r) => r.test(s)).length >= 2;
}

/* ---------- HTML -> Markdown ---------- */

const HEADING_PREFIX = {
  title: "#",
  heading1: "#",
  subtitle: "##",
  heading2: "##",
  heading3: "###",
  heading4: "####",
  heading5: "#####",
};

function escapeText(text, { inTable = false } = {}) {
  let s = text.replace(/\\/g, "\\\\");
  s = s.replace(/[`*]/g, (c) => `\\${c}`);
  s = s.replace(/~~/g, "\\~\\~").replace(/==/g, "\\=\\=");
  // _ only matters at word edges (snake_case and URLs stay readable)
  s = s.replace(/(^|[^\p{L}\p{N}])_|_(?=[^\p{L}\p{N}]|$)/gu, (m) =>
    m.replace("_", "\\_"),
  );
  // [text](...) and [text][...] would turn into links
  s = s.replace(/\[([^\]\n]*)\](?=[(\[:])/g, "\\[$1\\]");
  s = s.replace(/<(?=[A-Za-z/!?])/g, "\\<");
  if (inTable) s = s.replace(/\|/g, "\\|");
  return s;
}

/** Escape what would read as block syntax at the start of a line. */
function escapeLineStart(line) {
  return line
    .replace(/^(\s*)(#{1,6}(?:\s|$))/, "$1\\$2")
    .replace(/^(\s*)>/, "$1\\>")
    .replace(/^(\s*)([-+])(\s)/, "$1\\$2$3")
    .replace(/^(\s*)(\d+)([.)])(\s)/, "$1$2\\$3$4")
    .replace(/^(\s*)(-{3,}|_{3,}|={3,})\s*$/, "$1\\$2");
}

function codeSpan(text) {
  const runs = text.match(/`+/g) || [];
  const len = runs.reduce((m, r) => Math.max(m, r.length), 0) + 1;
  const fence = "`".repeat(len);
  const pad = /^`|`$/.test(text) || /^ .* $/.test(text) ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** Wrap inner text in a delimiter, keeping edge spaces outside it. */
function wrap(inner, open, close = open) {
  if (!inner.trim()) return inner;
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
  return `${m[1]}${open}${m[2]}${close}${m[3]}`;
}

function inlineMd(node, ctx) {
  let out = "";
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      out += ctx.code ? child.nodeValue : escapeText(child.nodeValue, ctx);
      continue;
    }
    if (child.nodeType !== 1) continue;
    const tag = child.tagName;
    switch (tag) {
      case "STRONG":
      case "B":
        out += ctx.heading ? inlineMd(child, ctx) : wrap(inlineMd(child, ctx), ctx.meta.strong);
        break;
      case "EM":
      case "I":
        out += wrap(inlineMd(child, ctx), ctx.meta.em);
        break;
      case "S":
      case "DEL":
      case "STRIKE":
        out += wrap(inlineMd(child, ctx), "~~");
        break;
      case "MARK":
        out += wrap(inlineMd(child, ctx), "==");
        break;
      case "CODE":
        out += codeSpan(child.textContent);
        break;
      case "A": {
        const href = child.getAttribute("href") || "";
        const text = inlineMd(child, ctx);
        const title = child.getAttribute("title");
        if (!title && (child.textContent === href || `mailto:${child.textContent}` === href) && /^(https?:|mailto:)/.test(href)) {
          out += child.textContent === href ? href : child.textContent;
        } else {
          out += `[${text}](${mdUrl(href)}${title ? ` "${title.replace(/"/g, '\\"')}"` : ""})`;
        }
        break;
      }
      case "IMG": {
        const title = child.getAttribute("title");
        out += `![${(child.getAttribute("alt") || "").replace(/[[\]]/g, "\\$&")}](${mdUrl(child.getAttribute("src") || "")}${title ? ` "${title.replace(/"/g, '\\"')}"` : ""})`;
        break;
      }
      case "BR":
        if (ctx.inTable) out += "<br>";
        else out += child.hasAttribute("data-soft") ? "\n" : "\\\n";
        break;
      default:
        out += inlineMd(child, ctx);
    }
  }
  return out;
}

function mdUrl(url) {
  return /[\s()<>]/.test(url) ? `<${url.replace(/>/g, "%3E")}>` : url;
}

function paragraphMd(p, ctx) {
  const style = p.getAttribute("data-doc-style") || "body";
  const prefix = HEADING_PREFIX[style];
  if (prefix) {
    const text = inlineMd(p, { ...ctx, heading: true }).replace(/\n/g, " ").trim();
    return `${prefix} ${text}`;
  }
  const text = inlineMd(p, ctx);
  return text
    .split("\n")
    .map((line) => escapeLineStart(line))
    .join("\n");
}

function indent(text, pad) {
  return text
    .split("\n")
    .map((l) => (l ? pad + l : l))
    .join("\n");
}

function listMd(list, ctx) {
  const isTask = list.getAttribute("data-type") === "taskList";
  const ordered = list.tagName === "OL";
  let n = Number(list.getAttribute("start")) || 1;
  const items = [];
  let loose = false;
  for (const li of list.children) {
    if (li.tagName !== "LI") continue;
    const body = li.querySelector(":scope > div") || li;
    const blocks = childBlocks(body, ctx);
    if (blocks.filter((b) => !b.list).length > 1) loose = true;
    let marker;
    if (isTask) {
      marker = `${ctx.meta.bullet} [${li.getAttribute("data-checked") === "true" ? "x" : " "}] `;
    } else if (ordered) {
      marker = `${n++}. `;
    } else {
      marker = `${ctx.meta.bullet} `;
    }
    const pad = " ".repeat(ordered ? marker.length : 2);
    let text = "";
    blocks.forEach((b, i) => {
      if (i === 0) {
        text = b.md;
        return;
      }
      text += (b.list && !loose ? "\n" : "\n\n") + b.md;
    });
    const [first, ...rest] = text.split("\n");
    items.push(marker + first + (rest.length ? `\n${indent(rest.join("\n"), pad)}` : ""));
  }
  return items.join(loose ? "\n\n" : "\n");
}

function tableMd(table, ctx) {
  const rows = [...table.querySelectorAll("tr")];
  if (!rows.length) return "";
  const cells = rows.map((tr) =>
    [...tr.children]
      .filter((c) => c.tagName === "TD" || c.tagName === "TH")
      .map((c) =>
        [...c.querySelectorAll("p")]
          .map((p) => inlineMd(p, { ...ctx, inTable: true }).replace(/\n/g, " "))
          .join("<br>")
          .trim() || inlineMd(c, { ...ctx, inTable: true }).trim(),
      ),
  );
  const cols = Math.max(...cells.map((r) => r.length));
  const line = (r) => `| ${Array.from({ length: cols }, (_, i) => r[i] ?? "").join(" | ")} |`;
  return [line(cells[0]), `|${" --- |".repeat(cols)}`, ...cells.slice(1).map(line)].join("\n");
}

function codeBlockMd(pre) {
  const code = pre.querySelector("code") || pre;
  const lang = ((code.className || "").match(/language-(\S+)/) || [])[1] || "";
  const text = code.textContent.replace(/\n$/, "");
  const runs = text.match(/^`{3,}/gm) || [];
  const fence = "`".repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
  return `${fence}${lang}\n${text}\n${fence}`;
}

/** Turn block children into [{md, list}] skipping empty paragraphs. */
function childBlocks(parent, ctx) {
  const blocks = [];
  for (const el of parent.children) {
    let md = "";
    let list = false;
    const heading = /^H\d$/.test(el.tagName) || !!HEADING_PREFIX[el.getAttribute("data-doc-style")];
    switch (el.tagName) {
      case "P":
      case "H1":
      case "H2":
      case "H3":
      case "H4":
      case "H5":
      case "H6":
        if (el.tagName !== "P") {
          md = `${"#".repeat(Number(el.tagName[1]))} ${inlineMd(el, ctx).trim()}`;
        } else {
          md = paragraphMd(el, ctx);
        }
        if (!md.trim()) continue;
        break;
      case "UL":
      case "OL":
        md = listMd(el, ctx);
        list = true;
        break;
      case "BLOCKQUOTE": {
        const inner = childBlocks(el, ctx).map((b) => b.md).join("\n\n");
        md = inner
          .split("\n")
          .map((l) => (l ? `> ${l}` : ">"))
          .join("\n");
        break;
      }
      case "PRE":
        md = codeBlockMd(el);
        break;
      case "HR":
        md = "---";
        break;
      case "TABLE":
        md = tableMd(el, ctx);
        break;
      case "LABEL":
        continue;
      default:
        md = childBlocks(el, ctx).map((b) => b.md).join("\n\n") || inlineMd(el, ctx);
    }
    if (md) blocks.push({ md, list, heading });
  }
  return blocks;
}

/** Serialize editor HTML to markdown using the file's conventions. */
export function htmlToMarkdown(html, meta = null) {
  const m = { ...defaultMdMeta(), ...(meta || {}) };
  const doc = new DOMParser().parseFromString(html || "", "text/html");
  const body = childBlocks(doc.body, { meta: m })
    .map((b, i, all) => {
      if (i === all.length - 1) return b.md;
      return b.md + (b.heading && !all[i + 1].heading && m.tightHeadings ? "\n" : "\n\n");
    })
    .join("");
  let out = (m.frontmatter || "") + body;
  if (m.trailingNewline && out && !out.endsWith("\n")) out += "\n";
  if (m.eol === "\r\n") out = out.replace(/\r?\n/g, "\r\n");
  return out;
}
