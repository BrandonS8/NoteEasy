import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "../utils/tauri.js";

/**
 * Checks GitHub Releases for a newer NoteEasy (via the Tauri updater plugin)
 * and shows a slim banner offering to install it.
 *
 * - Checks quietly once on startup; only shows something if an update exists.
 * - `manualCheckToken` changing triggers a visible check ("Up to date", errors).
 */
export default function UpdateBanner({ manualCheckToken = 0, onBeforeInstall }) {
  // idle | checking | available | downloading | uptodate | error
  const [status, setStatus] = useState("idle");
  const [info, setInfo] = useState(null); // { version, notes }
  const [progress, setProgress] = useState(null); // 0..1 or null
  const [error, setError] = useState("");
  const updateRef = useRef(null);
  const hideTimer = useRef(null);

  const check = useCallback(async (manual) => {
    if (!isTauri()) {
      if (manual) {
        setStatus("error");
        setError("Updates only work in the installed app.");
      }
      return;
    }
    clearTimeout(hideTimer.current);
    if (manual) setStatus("checking");
    try {
      const { check: checkForUpdate } = await import(
        "@tauri-apps/plugin-updater"
      );
      const update = await checkForUpdate();
      if (update) {
        updateRef.current = update;
        setInfo({ version: update.version, notes: update.body || "" });
        setStatus("available");
      } else if (manual) {
        setStatus("uptodate");
        hideTimer.current = setTimeout(() => setStatus("idle"), 4000);
      } else {
        setStatus("idle");
      }
    } catch (err) {
      console.error("Update check failed", err);
      if (manual) {
        setStatus("error");
        setError(`Couldn't check for updates: ${err?.message || err || "unknown error"}`);
      } else {
        setStatus("idle");
      }
    }
  }, []);

  // Quiet check shortly after startup
  useEffect(() => {
    const t = setTimeout(() => check(false), 3000);
    return () => clearTimeout(t);
  }, [check]);

  // Manual check from the "Check for updates" button
  useEffect(() => {
    if (manualCheckToken > 0) check(true);
  }, [manualCheckToken, check]);

  useEffect(() => () => clearTimeout(hideTimer.current), []);

  async function install() {
    const update = updateRef.current;
    if (!update) return;
    setStatus("downloading");
    setProgress(null);
    try {
      // Save open tabs first: the Windows installer closes the app.
      await onBeforeInstall?.();
      let total = 0;
      let done = 0;
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength || 0;
        } else if (event.event === "Progress") {
          done += event.data.chunkLength || 0;
          if (total) setProgress(Math.min(1, done / total));
        }
      });
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (err) {
      console.error("Update install failed", err);
      setStatus("error");
      setError(`Update failed: ${err?.message || err || "unknown error"}`);
    }
  }

  if (status === "idle") return null;

  return (
    <div className={`update-banner update-${status}`} role="status">
      {status === "checking" && <span>Checking for updates…</span>}
      {status === "uptodate" && <span>NoteEasy is up to date.</span>}
      {status === "available" && (
        <>
          <span>
            NoteEasy {info?.version} is available.
          </span>
          <button type="button" className="update-btn primary" onClick={install}>
            Update now
          </button>
          <button
            type="button"
            className="update-btn"
            onClick={() => setStatus("idle")}
          >
            Later
          </button>
        </>
      )}
      {status === "downloading" && (
        <span>
          Downloading update
          {progress != null ? ` ${Math.round(progress * 100)}%` : "…"} NoteEasy
          will restart when it's done.
        </span>
      )}
      {status === "error" && (
        <>
          <span>{error}</span>
          <button
            type="button"
            className="update-btn"
            onClick={() => setStatus("idle")}
          >
            Dismiss
          </button>
        </>
      )}
    </div>
  );
}
