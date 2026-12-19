/**
 * Strip under the toolbar for dictation: listening status, the one-time
 * speech model download, and errors.
 */
const ACTIVITY_TEXT = {
  starting: "Starting microphone…",
  listening: "Listening — keeps going while you use other apps.",
  speaking: "Hearing you…",
  transcribing: "Writing it down…",
};

export default function DictationBar({
  listening,
  activity = "listening",
  error,
  download,
  onDownload,
  onCancelDownload,
  onStop,
  onDismiss,
}) {
  if (download) {
    const pct = Math.round((download.progress || 0) * 100);
    return (
      <div className="dictation-bar" role="status">
        <span className="dictation-text">
          {download.busy
            ? `Downloading speech model… ${pct}%`
            : "Dictation needs a one-time 148 MB download of the Whisper speech model. It runs entirely on this PC — nothing you say is sent online."}
        </span>
        {download.busy ? (
          <span className="dictation-progress" aria-hidden="true">
            <span style={{ width: `${pct}%` }} />
          </span>
        ) : (
          <>
            <button type="button" className="update-btn primary" onClick={onDownload}>
              Download
            </button>
            <button type="button" className="update-btn" onClick={onCancelDownload}>
              Not now
            </button>
          </>
        )}
      </div>
    );
  }

  if (error) {
    return (
      <div className="dictation-bar dictation-error" role="alert">
        <span className="dictation-text">{error}</span>
        <button type="button" className="update-btn" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    );
  }

  if (!listening) return null;

  return (
    <div className="dictation-bar" role="status">
      <span
        className={`dictation-dot${activity === "speaking" ? " speaking" : ""}`}
        aria-hidden="true"
      />
      <span className="dictation-text">
        {ACTIVITY_TEXT[activity] || ACTIVITY_TEXT.listening}{" "}
        {(activity === "listening" || activity === "starting") && (
          <>
            Say <strong>"new line"</strong> for a new line.
          </>
        )}
      </span>
      <button type="button" className="update-btn" onClick={onStop}>
        Stop
      </button>
    </div>
  );
}
