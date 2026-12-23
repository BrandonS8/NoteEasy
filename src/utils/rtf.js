/**
 * Rich Text Format (.rtf) <-> editor HTML.
 *
 * Reads what WordPad, Word, TextEdit and LibreOffice write: paragraphs, bold,
 * italic, underline, strike, font sizes, colors, highlights, links, unicode and
 * code-page text. Pictures, headers/footers and other extras are skipped.
 * Writes plain RTF 1.x that all of those open.
 */

export function isRtfPath(filePath) {
  return /\.rtf$/i.test(filePath || "");
}

/** Groups whose content is never document text. */
const SKIP_DESTINATIONS = new Set([
  "fonttbl", "stylesheet", "info", "pict", "object", "header", "headerl",
  "headerr", "headerf", "footer", "footerl", "footerr", "footerf", "footnote",
  "listtable", "listoverridetable", "rsidtbl", "generator", "themedata",
  "colorschememapping", "latentstyles", "datastore", "xmlnstbl", "mmathPr",
  "pgdsctbl", "filetbl", "revtbl", "userprops", "bkmkstart", "bkmkend",
  "shppict", "nonshppict", "shp", "template", "docvar", "comment", "annotation",
  "atnid", "atnauthor", "author", "operator", "title", "subject", "keywords",
  "company", "doccomm", "fldtype", "wgrffmtfilter", "panose", "falt",
  "listpicture", "pnseclvl", "mhtmltag", "htmltag",
]);

function esc(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function hex2(n) {
  return n.toString(16).padStart(2, "0");
}

function makeDecoder(cp) {
  try {
    return new TextDecoder(cp === 65001 ? "utf-8" : `windows-${cp}`);
  } catch {
    return new TextDecoder("windows-1252");
  }
}

/** Decode file bytes: RTF is 7-bit, but stray 8-bit bytes are code page 1252. */
export function decodeRtfBytes(bytes) {
  return new TextDecoder("windows-1252").decode(bytes);
}

export function rtfToHtml(rtf) {
  const src = String(rtf || "");
  let i = 0;
  const colors = [];
  let decoder = makeDecoder(1252);

  const defaultChar = () => ({
    b: false, i: false, u: false, s: false, fs: 0, cf: 0, hl: 0,
  });
  let state = { ...defaultChar(), uc: 1, skip: false, dest: null };
  const stack = [];

  const paragraphs = [];
  let runs = [];
  let bytes = [];
  let ucSkip = 0;

  // Field (hyperlink) handling
  let fieldDepth = -1;
  let fldinst = "";
  let fieldHref = null;
  let colorBuf = null; // { r, g, b } while reading colortbl

  function flushBytes() {
    if (!bytes.length) return;
    const text = decoder.decode(new Uint8Array(bytes));
    bytes = [];
    emit(text);
  }

  function emit(text) {
    if (!text) return;
    if (state.dest === "fldinst") {
      fldinst += text;
      return;
    }
    if (state.skip) return;
    const last = runs[runs.length - 1];
    const href = fieldHref;
    const key = `${state.b}${state.i}${state.u}${state.s}${state.fs}${state.cf}${state.hl}${href}`;
    if (last && last.key === key) last.text += text;
    else runs.push({ key, text, b: state.b, i: state.i, u: state.u, s: state.s, fs: state.fs, cf: state.cf, hl: state.hl, href });
  }

  function endParagraph() {
    flushBytes();
    paragraphs.push(runs);
    runs = [];
  }

  while (i < src.length) {
    const c = src[i];
    if (c === "{") {
      flushBytes();
      stack.push(state);
      state = { ...state };
      i++;
      continue;
    }
    if (c === "}") {
      flushBytes();
      const closing = state;
      if (closing.dest === "colortbl" && colorBuf) colorBuf = null;
      if (closing.dest === "fldinst") {
        const m = /HYPERLINK\s+(?:\\l\s+)?"([^"]*)"/i.exec(fldinst);
        fieldHref = m ? m[1] : null;
      }
      state = stack.pop() || state;
      if (stack.length < fieldDepth) {
        fieldDepth = -1;
        fieldHref = null;
      }
      i++;
      continue;
    }
    if (c === "\r" || c === "\n") {
      i++;
      continue;
    }
    if (c !== "\\") {
      flushBytes();
      if (state.dest === "colortbl") {
        if (c === ";") {
          colors.push(colorBuf ? `#${hex2(colorBuf.r)}${hex2(colorBuf.g)}${hex2(colorBuf.b)}` : null);
          colorBuf = null;
        }
        i++;
        continue;
      }
      if (ucSkip > 0) {
        ucSkip--;
        i++;
        continue;
      }
      // Collect plain text up to the next control character
      let j = i;
      while (j < src.length && !"\\{}\r\n".includes(src[j])) j++;
      let text = src.slice(i, j);
      if (ucSkip > 0) {
        const n = Math.min(ucSkip, text.length);
        text = text.slice(n);
        ucSkip -= n;
      }
      emit(text);
      i = j;
      continue;
    }

    // Control word or symbol
    const next = src[i + 1];
    if (next === "'") {
      const h = parseInt(src.substr(i + 2, 2), 16);
      i += 4;
      if (ucSkip > 0) {
        ucSkip--;
        continue;
      }
      if (!Number.isNaN(h)) bytes.push(h);
      continue;
    }
    if (next !== undefined && !/[a-zA-Z]/.test(next)) {
      flushBytes();
      i += 2;
      if (ucSkip > 0 && next !== "*") {
        ucSkip--;
        continue;
      }
      if (next === "*") {
        state.starred = true;
      } else if (next === "~") emit("\u00a0");
      else if (next === "_") emit("\u2011");
      else if (next === "-") { /* optional hyphen */ }
      else if (next === "\\" || next === "{" || next === "}") emit(next);
      else if (next === "\n" || next === "\r") endParagraph();
      continue;
    }
    const m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(src.slice(i, i + 40));
    if (!m) {
      i++;
      continue;
    }
    i += m[0].length;
    const word = m[1];
    const hasArg = m[2] !== undefined;
    const arg = hasArg ? parseInt(m[2], 10) : null;
    if (word !== "u") flushBytes();

    if (word === "bin") {
      i += Math.max(0, arg || 0);
      continue;
    }

    // Destinations
    if (state.starred && !state.dest) {
      state.dest = word;
      if (word !== "fldinst") state.skip = true;
      if (word === "fldinst") fldinst = "";
      continue;
    }
    if (SKIP_DESTINATIONS.has(word)) {
      state.dest = word;
      state.skip = true;
      continue;
    }
    switch (word) {
      case "ansicpg":
        if (arg) decoder = makeDecoder(arg);
        break;
      case "colortbl":
        state.dest = "colortbl";
        state.skip = true;
        break;
      case "red":
        if (state.dest === "colortbl") (colorBuf ||= { r: 0, g: 0, b: 0 }).r = arg || 0;
        break;
      case "green":
        if (state.dest === "colortbl") (colorBuf ||= { r: 0, g: 0, b: 0 }).g = arg || 0;
        break;
      case "blue":
        if (state.dest === "colortbl") (colorBuf ||= { r: 0, g: 0, b: 0 }).b = arg || 0;
        break;
      case "field":
        fieldDepth = stack.length;
        break;
      case "fldinst":
        state.dest = "fldinst";
        fldinst = "";
        break;
      case "fldrslt":
        state.dest = "fldrslt";
        break;
      case "par":
      case "sect":
      case "page":
      case "row":
        if (!state.skip) endParagraph();
        break;
      case "line":
        if (!state.skip) emit("\n");
        break;
      case "tab":
        emit("\t");
        break;
      case "cell":
        emit("\t");
        break;
      case "emdash": emit("\u2014"); break;
      case "endash": emit("\u2013"); break;
      case "bullet": emit("\u2022"); break;
      case "lquote": emit("\u2018"); break;
      case "rquote": emit("\u2019"); break;
      case "ldblquote": emit("\u201c"); break;
      case "rdblquote": emit("\u201d"); break;
      case "emspace":
      case "enspace":
      case "qmspace":
        emit(" ");
        break;
      case "uc":
        state.uc = arg ?? 1;
        break;
      case "u": {
        flushBytes();
        let code = arg ?? 0;
        if (code < 0) code += 65536;
        emit(String.fromCharCode(code));
        ucSkip = state.uc;
        break;
      }
      case "plain":
        Object.assign(state, defaultChar());
        break;
      case "b":
        state.b = arg !== 0;
        break;
      case "i":
        state.i = arg !== 0;
        break;
      case "ul":
      case "uld":
      case "uldb":
      case "ulw":
      case "ulth":
        state.u = arg !== 0;
        break;
      case "ulnone":
        state.u = false;
        break;
      case "strike":
      case "striked":
        state.s = arg !== 0;
        break;
      case "fs":
        state.fs = arg || 0;
        break;
      case "cf":
        state.cf = arg || 0;
        break;
      case "highlight":
      case "cb":
      case "chcbpat":
        state.hl = arg || 0;
        break;
      default:
        break;
    }
  }
  flushBytes();
  if (runs.length) paragraphs.push(runs);

  // Most common size = body size; only differences become explicit sizes.
  const sizeCount = new Map();
  for (const p of paragraphs) for (const r of p) if (r.fs) sizeCount.set(r.fs, (sizeCount.get(r.fs) || 0) + r.text.length);
  let bodyFs = 24;
  let best = -1;
  for (const [fs, n] of sizeCount) if (n > best) { best = n; bodyFs = fs; }

  const html = paragraphs
    .map((p) => {
      const inner = p
        .map((r) => {
          let t = esc(r.text).replace(/\n/g, "<br>");
          if (!t) return "";
          const styles = [];
          if (r.fs && r.fs !== bodyFs) styles.push(`font-size: ${Math.round((r.fs / 2) * (4 / 3))}px`);
          const color = colors[r.cf];
          if (color && color !== "#000000" && !r.href) styles.push(`color: ${color}`);
          if (styles.length) t = `<span style="${styles.join("; ")}">${t}</span>`;
          if (r.s) t = `<s>${t}</s>`;
          if (r.u && !r.href) t = `<u>${t}</u>`;
          if (r.i) t = `<em>${t}</em>`;
          if (r.b) t = `<strong>${t}</strong>`;
          const hl = colors[r.hl];
          if (hl && hl !== "#ffffff") t = `<mark data-color="${hl}">${t}</mark>`;
          if (r.href) t = `<a href="${esc(r.href)}">${t}</a>`;
          return t;
        })
        .join("");
      return `<p>${inner}</p>`;
    })
    .join("");
  return html || "<p></p>";
}

/* ---------- HTML -> RTF ---------- */

function rtfText(text) {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (ch === "\\" || ch === "{" || ch === "}") out += `\\${ch}`;
    else if (ch === "\t") out += "\\tab ";
    else if (ch === "\n") out += "\\line ";
    else if (ch === "\u00a0") out += "\\~";
    else if (code < 128) out += ch;
    else if (code > 0xffff) {
      // surrogate pair as two \u values
      const s = ch;
      for (let k = 0; k < s.length; k++) {
        const u = s.charCodeAt(k);
        out += `\\u${u > 32767 ? u - 65536 : u}?`;
      }
    } else out += `\\u${code > 32767 ? code - 65536 : code}?`;
  }
  return out;
}

function cssColorToRgb(value) {
  if (!value) return null;
  const v = value.trim();
  let m = /^#([0-9a-f]{3})$/i.exec(v);
  if (m) return m[1].split("").map((c) => parseInt(c + c, 16));
  m = /^#([0-9a-f]{6})$/i.exec(v);
  if (m) return [0, 2, 4].map((k) => parseInt(m[1].substr(k, 2), 16));
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(v);
  if (m) return [m[1], m[2], m[3]].map(Number);
  return null;
}

/**
 * @param {string} html editor HTML
 * @param {{ fontFamily?: string, fontSize?: number, docStyles?: object }} opts
 */
export function htmlToRtf(html, opts = {}) {
  const doc = new DOMParser().parseFromString(html || "", "text/html");
  const colorList = [];
  const colorIndex = (css) => {
    const rgb = cssColorToRgb(css);
    if (!rgb) return 0;
    const key = rgb.join(",");
    let idx = colorList.indexOf(key);
    if (idx < 0) {
      colorList.push(key);
      idx = colorList.length - 1;
    }
    return idx + 1;
  };
  const halfPts = (px) => Math.max(2, Math.round(px * 0.75 * 2));
  const bodyPx = opts.fontSize || 16;
  const styles = opts.docStyles || {};

  function inline(node) {
    let out = "";
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        out += rtfText(child.nodeValue);
        continue;
      }
      if (child.nodeType !== 1) continue;
      const inner = () => inline(child);
      switch (child.tagName) {
        case "STRONG":
        case "B":
          out += `{\\b ${inner()}}`;
          break;
        case "EM":
        case "I":
          out += `{\\i ${inner()}}`;
          break;
        case "U":
          out += `{\\ul ${inner()}}`;
          break;
        case "S":
        case "DEL":
        case "STRIKE":
          out += `{\\strike ${inner()}}`;
          break;
        case "CODE":
          out += `{\\f1 ${inner()}}`;
          break;
        case "BR":
          out += "\\line ";
          break;
        case "MARK": {
          const c = child.getAttribute("data-color") || child.style.backgroundColor || "#fff59d";
          out += `{\\highlight${colorIndex(c)} ${inner()}}`;
          break;
        }
        case "A": {
          const href = (child.getAttribute("href") || "").replace(/["\\{}]/g, "");
          out += `{\\field{\\*\\fldinst{HYPERLINK "${href}"}}{\\fldrslt{\\ul ${inner()}}}}`;
          break;
        }
        case "IMG":
          out += rtfText(child.getAttribute("alt") || "");
          break;
        default: {
          let pre = "";
          if (child.style?.color) pre += `\\cf${colorIndex(child.style.color)}`;
          const fs = parseFloat(child.style?.fontSize || "");
          if (fs) pre += `\\fs${halfPts(fs)}`;
          out += pre ? `{${pre} ${inner()}}` : inner();
        }
      }
    }
    return out;
  }

  const paras = [];
  function para(content, { indent = 0, font = 0, fs = null, bold = false, italic = false } = {}) {
    let p = "\\pard";
    if (indent) p += `\\li${indent}`;
    p += `\\f${font}\\fs${fs ?? halfPts(bodyPx)}`;
    if (bold) p += "\\b";
    if (italic) p += "\\i";
    paras.push(`${p} ${content}${bold ? "\\b0" : ""}${italic ? "\\i0" : ""}\\par`);
  }

  function blocks(parent, indent = 0) {
    for (const el of parent.children) {
      switch (el.tagName) {
        case "P": {
          const style = el.getAttribute("data-doc-style");
          const def = style && style !== "body" ? styles[style] : null;
          para(inline(el), {
            indent,
            fs: def?.fontSize ? halfPts(def.fontSize) : null,
          });
          break;
        }
        case "UL":
        case "OL": {
          const task = el.getAttribute("data-type") === "taskList";
          let n = Number(el.getAttribute("start")) || 1;
          for (const li of el.children) {
            if (li.tagName !== "LI") continue;
            const body = li.querySelector(":scope > div") || li;
            const marker = task
              ? li.getAttribute("data-checked") === "true" ? "\u2611" : "\u2610"
              : el.tagName === "OL" ? `${n++}.` : "\u2022";
            let first = true;
            for (const child of body.children) {
              if (child.tagName === "P" && first) {
                para(`${rtfText(marker)}\\tab ${inline(child)}`, { indent: indent + 360 });
                first = false;
              } else if (child.tagName === "P") {
                para(inline(child), { indent: indent + 360 });
              } else {
                blocks({ children: [child] }, indent + 360);
              }
            }
          }
          break;
        }
        case "BLOCKQUOTE":
          blocks(el, indent + 720);
          break;
        case "PRE":
          for (const line of el.textContent.replace(/\n$/, "").split("\n")) {
            para(rtfText(line), { indent, font: 1 });
          }
          break;
        case "HR":
          para(rtfText("\u2014".repeat(20)), { indent });
          break;
        case "TABLE":
          for (const tr of el.querySelectorAll("tr")) {
            const cells = [...tr.children].map((c) =>
              [...c.querySelectorAll("p")].map(inline).join(" ") || inline(c),
            );
            para(cells.join("\\tab "), { indent, bold: tr.querySelector("th") != null });
          }
          break;
        default:
          if (el.children?.length) blocks(el, indent);
          else para(inline(el), { indent });
      }
    }
  }
  blocks(doc.body);

  const family = (opts.fontFamily || "Calibri").split(",")[0].replace(/["']/g, "").trim() || "Calibri";
  const colortbl = `{\\colortbl;${colorList
    .map((k) => {
      const [r, g, b] = k.split(",");
      return `\\red${r}\\green${g}\\blue${b};`;
    })
    .join("")}}`;
  return [
    `{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1`,
    `{\\fonttbl{\\f0\\fnil ${rtfText(family)};}{\\f1\\fmodern Consolas;}}`,
    colortbl,
    `\\viewkind4`,
    ...paras,
    `}`,
  ].join("\r\n");
}
