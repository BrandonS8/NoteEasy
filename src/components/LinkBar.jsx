import { useEffect, useRef, useState } from "react";

/** One-line link editor (Ctrl+K). Enter applies, Esc closes. */
export default function LinkBar({ href, error, onApply, onRemove, onClose }) {
  const [value, setValue] = useState(href || "");
  const inputRef = useRef(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <form
      className="find-bar"
      onSubmit={(e) => {
        e.preventDefault();
        onApply(value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <input
        ref={inputRef}
        value={value}
        placeholder="Paste or type a link"
        aria-label="Link address"
        spellCheck={false}
        onChange={(e) => setValue(e.target.value)}
      />
      {error && <span className="find-meta">{error}</span>}
      <button type="submit">Apply</button>
      {href && (
        <button type="button" onClick={onRemove}>
          Remove link
        </button>
      )}
      <button type="button" onClick={onClose}>
        Close
      </button>
    </form>
  );
}
