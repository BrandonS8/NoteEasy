const FILE_LIKE = /\.(md|markdown|txt|html?|pdf|png|jpe?g|gif|svg|docx?|rtf|nte)$/i;

/** What people type ("example.com", "me@example.com") → a working link. */
export function normalizeLink(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  if (/^[^\s@/:]+@[\w-]+(\.[\w-]+)+$/.test(s)) return `mailto:${s}`;
  if (/^(localhost|[\w-]+(\.[\w-]+)+):\d+/i.test(s)) return `http://${s}`;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
  if (/^www\./i.test(s)) return `https://${s}`;
  // "notes.md" is a file next to this one, "example.com/x" is a website
  if (/^[\w-]+(\.[\w-]+)+([/?#]|$)/.test(s) && !(FILE_LIKE.test(s) && !s.includes("/"))) {
    return `https://${s}`;
  }
  return s;
}
