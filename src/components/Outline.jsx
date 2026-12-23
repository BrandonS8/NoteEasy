/** Headings of the current note; click one to jump to it. */
export default function Outline({ headings, onJump }) {
  return (
    <nav className="outline" aria-label="Outline">
      {headings.length === 0 && <div className="outline-empty">No headings yet</div>}
      {headings.map((h, i) => (
        <button
          key={i}
          type="button"
          className="outline-item"
          style={{ paddingLeft: 10 + (h.level - 1) * 12 }}
          title={h.text}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onJump(i)}
        >
          {h.text}
        </button>
      ))}
    </nav>
  );
}
