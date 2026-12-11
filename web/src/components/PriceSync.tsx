import { useCallback, useEffect, useRef, useState } from "react";
import { api, type SyncStatus } from "../api";
import { btn } from "./ui";

const POLL_MS = 60_000;

const latest = (s: SyncStatus | null): string | null => {
  const ats = s ? Object.values(s.jobs).flatMap((j) => (j ? [j.at] : [])) : [];
  return ats.length ? ats.sort().at(-1)! : null;
};

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/**
 * Shows when prices were last refreshed and lets you refresh now. The server also
 * refreshes on a timer, so this polls the status and reloads the portfolio when it changes.
 */
export function PriceSync({ onUpdated }: { onUpdated: () => void }) {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const seen = useRef<string | null>(null);

  const apply = useCallback((s: SyncStatus, initial: boolean) => {
    setStatus(s);
    const at = latest(s);
    if (!initial && at && at !== seen.current) onUpdated();
    seen.current = at;
  }, [onUpdated]);

  useEffect(() => {
    let alive = true;
    let first = true;
    const poll = () => {
      api.syncStatus()
        .then((s) => { if (alive) { apply(s, first); first = false; } })
        .catch(() => undefined);
    };
    poll();
    const id = setInterval(poll, POLL_MS);
    return () => { alive = false; clearInterval(id); };
  }, [apply]);

  const refresh = async () => {
    setBusy(true);
    setFailed(false);
    try {
      apply(await api.syncAll(), false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const at = latest(status);
  const missing = status ? Object.values(status.jobs).flatMap((j) => j?.failed ?? []) : [];
  const jobError = status ? Object.values(status.jobs).some((j) => j?.error) : false;
  const next = status?.nextRunAt ? clock(status.nextRunAt) : null;
  const note = failed
    ? "Could not refresh. Are you online?"
    : missing.length
      ? `${missing.length} without a quote`
      : jobError
        ? "Some prices failed"
        : at
          ? `Prices updated ${clock(at)}`
          : "Prices not refreshed yet";
  // Failure notes keep the full line; the schedule goes on its own line so it never gets crowded out.
  const schedule = status ? (status.intervalMinutes <= 0 ? "Auto-update off" : next ? `Next auto-update ${next}` : null) : null;

  return (
    <span className="inline-flex items-center gap-2">
      <span
        className={`hidden text-right text-xs sm:inline ${failed || missing.length || jobError ? "text-warn" : "text-muted"}`}
        title={missing.length ? `No quote for: ${missing.join(", ")}. Previous prices kept.` : undefined}
      >
        {note}
        {schedule && <span className="block">{schedule}</span>}
      </span>
      <button className={btn} disabled={busy} onClick={() => void refresh()}>
        {busy ? "Updating..." : "Update prices"}
      </button>
    </span>
  );
}
