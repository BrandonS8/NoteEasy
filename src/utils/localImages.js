import { readFile } from "@tauri-apps/plugin-fs";

const TYPES = {
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
  ico: "image/x-icon",
};

/**
 * Disk path for an image written in a note ("img/a.png", "../a.png",
 * "C:/a.png", "file:///C:/a.png"), or null when it isn't a local file.
 * Network addresses (\\server\...) are refused: just opening someone's note
 * must not make Windows log in to a server the note picked. Notes that live
 * on a share still find images next to them.
 */
export function resolveLocalImage(src, docPath) {
  let s = String(src ?? "").trim();
  if (/^file:\/\/\//i.test(s)) s = s.slice(8);
  if (!s || /^[a-z][a-z0-9+.-]+:/i.test(s)) return null;
  s = s.replace(/[?#].*$/, "");
  try {
    s = decodeURIComponent(s);
  } catch {
    /* a plain % in the file name */
  }
  s = s.replace(/\\/g, "/");
  if (!s || s.startsWith("//")) return null;
  if (/^[a-z]:\//i.test(s)) return s;
  if (!docPath) return null;

  const doc = docPath.replace(/\\/g, "/");
  const parts = doc.split("/").slice(0, -1);
  // Never climb above the drive or \\server\share
  const root = doc.startsWith("//") ? 4 : 1;
  for (const part of s.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length > root) parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join(docPath.includes("\\") ? "\\" : "/");
}

export async function readLocalImage(path) {
  const ext = path.split(".").pop().toLowerCase();
  // Only image files, so a note can't pull other files into an export
  if (!TYPES[ext]) throw new Error("Not an image file");
  return new Blob([await readFile(path)], { type: TYPES[ext] });
}
