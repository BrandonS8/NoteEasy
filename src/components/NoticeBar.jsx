/** Slim message bar above the status bar. actions: [{ label, primary, onClick }] */
export default function NoticeBar({ text, actions = [] }) {
  return (
    <div className="update-banner" role="status">
      <span>{text}</span>
      {actions.map((a) => (
        <button
          key={a.label}
          type="button"
          className={`update-btn${a.primary ? " primary" : ""}`}
          onClick={a.onClick}
        >
          {a.label}
        </button>
      ))}
    </div>
  );
}
