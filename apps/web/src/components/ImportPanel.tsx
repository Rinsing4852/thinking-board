import { useEffect, useRef, useState } from "react";

import type {
  ImportPgnResponse,
  JobResponse,
  LichessConnectionResponse,
  LichessSyncResponse,
  PgnPreviewResponse,
} from "../../../../packages/contracts/src/api";
import { get, post } from "../api";
import {SearchDetails,LatestAnalysis} from './AnalysisActivity';
import { ChessComImport } from "./ChessComImport";

interface ImportPanelProps {
  draft:{pgn:string};
  onManageAccounts:()=>void;
  refreshToken: number;
  onAnalyzed: () => void;
  expanded?: boolean;
  hideForm?: boolean;
  onExpandedChange?: (open: boolean) => void;
}
export function ImportPanel({ draft, onManageAccounts, refreshToken, onAnalyzed, expanded = false, hideForm = false, onExpandedChange }: ImportPanelProps) {
  const [pgn, setPgn] = useState(draft.pgn);
  const [playerName, setPlayerName] = useState("");
  const [preview, setPreview] = useState<PgnPreviewResponse | null>(null);
  const [status, setStatus] = useState("");
  const [stopping,setStopping]=useState<string|null>(null);
  const [pollError,setPollError]=useState(false);
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<JobResponse | null>(null);
  const [latest,setLatest]=useState<JobResponse|null>(null);
  const pollGeneration = useRef(0);
  const [lichess, setLichess] = useState<LichessConnectionResponse | null>(null);
  const [lichessLimit, setLichessLimit] = useState(50);
  const [lichessBusy, setLichessBusy] = useState(false);
  const [lichessStatus, setLichessStatus] = useState("");

  const pollJob = async (jobId: string, generation: number): Promise<void> => {
    let reported=0;
    for (;;) {
      if(generation!==pollGeneration.current)return;
      let current:JobResponse;
      try { current=await get<JobResponse>(`/api/v1/jobs/${jobId}`); }
      catch(error) {
        if(generation!==pollGeneration.current)return;
        setPollError(true);setBusy(false);setStatus("Could not check analysis progress. Saved results are kept; check again to reconnect.");return;
      }
      if (generation !== pollGeneration.current) return;
      setPollError(false);
      setJob(current);
      if (current.status === "completed") {
        if(current.timing){setLatest(current);setStatus("");}
        else setStatus((current.result as {stopped?:boolean}|null)?.stopped ? `Stopped after ${current.progressCurrent} of ${current.progressTotal} games. Completed reports are saved.` : "Analysis complete. Your move report and exercises are ready below.");
        setBusy(false);
        onAnalyzed();
        return;
      }
      if(current.progressCurrent>reported){
        reported=current.progressCurrent;
        window.dispatchEvent(new Event("game-review-updated"));
      }
      if (current.status === "failed") {
        setStatus(current.error ?? "Analysis stopped before it finished.");
        setBusy(false);
        return;
      }
      setBusy(true);
      setStatus(current.status === "queued"
        ? "Your game is waiting for the local engine."
        : `Analysing locally · ${current.progressCurrent} of ${current.progressTotal} complete`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  };

  useEffect(() => {
    const generation = ++pollGeneration.current;
    setJob(null);
    setBusy(false);
    void Promise.all([
      get<JobResponse | null>("/api/v1/jobs/active"),
      get<LichessConnectionResponse>("/api/v1/lichess/connection"),
    ]).then(async ([activeJob, connection]) => {
      if (generation !== pollGeneration.current) return;
      setLichess(connection);
      if(!activeJob){
        setLatest(null);
        void get<JobResponse|null>('/api/v1/jobs/latest').then(last=>{
          if(generation===pollGeneration.current)setLatest(last?.status==='completed'?last:null);
        }).catch(()=>{});
      }
      if (activeJob) {
        setJob(activeJob);
        setBusy(activeJob.status !== "failed");
        await pollJob(activeJob.id, generation);
        return;
      }
      const lastSync = connection.lastSyncedAt ? Date.parse(connection.lastSyncedAt) : 0;
      const automaticSyncDue = connection.connected && Date.now() - lastSync >= 6 * 60 * 60 * 1000;
      if (!automaticSyncDue) return;
      setLichessBusy(true);
      setLichessStatus("Checking Lichess for new finished games…");
      try {
        const result = await post<LichessSyncResponse>("/api/v1/lichess/sync", { maxGames: 25 });
        if (generation !== pollGeneration.current) return;
        setLichess(result.connection);
        setLichessStatus(`${result.message} Automatic checks run at most every six hours.`);
        if (result.jobId) {
          setBusy(true);
          await pollJob(result.jobId, generation);
        } else {
          onAnalyzed();
        }
      } finally {
        if (generation === pollGeneration.current) setLichessBusy(false);
      }
    }).catch((error: unknown) => {
      if (generation === pollGeneration.current) {
        setStatus(error instanceof Error ? error.message : "Could not restore game and sync status");
      }
    });
    const requested=()=>{
      const next=++pollGeneration.current;
      void get<JobResponse|null>("/api/v1/jobs/active").then(active=>{
        if(next!==pollGeneration.current)return;
        if(active){setJob(active);return pollJob(active.id,next);}
        setJob(null);setPollError(false);setBusy(false);onAnalyzed();
      }).catch(error=>{if(next===pollGeneration.current){setPollError(true);setBusy(false);setStatus(error.message);}});
    };
    window.addEventListener("analysis-requested",requested);
    return () => {
      window.removeEventListener("analysis-requested",requested);
      if (generation <= pollGeneration.current) pollGeneration.current += 1;
    };
  }, [refreshToken]);

  const syncLichess = async (): Promise<void> => {
    if (!lichess?.connected || lichessBusy) return;
    setLichessBusy(true);
    setLichessStatus("Downloading finished games from Lichess…");
    try {
      const result = await post<LichessSyncResponse>("/api/v1/lichess/sync", { maxGames: lichessLimit });
      setLichess(result.connection);
      setLichessStatus(`${result.message} ${result.duplicates > 0 ? `${result.duplicates} already imported.` : ""}`.trim());
      if (result.jobId) {
        setBusy(true);
        await pollJob(result.jobId, ++pollGeneration.current);
      } else {
        onAnalyzed();
      }
    } catch (error) {
      setLichessStatus(error instanceof Error ? error.message : "Could not sync Lichess games");
    } finally {
      setLichessBusy(false);
    }
  };

  const previewPgn = async (): Promise<void> => {
    setBusy(true);
    setStatus("");
    try {
      const result = await post<PgnPreviewResponse>("/api/v1/imports/pgn/preview", { pgn });
      setPreview(result);
      if (result.players.length === 1) setPlayerName(result.players[0] ?? "");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not parse PGN");
    } finally {
      setBusy(false);
    }
  };

  const importPgn = async (): Promise<void> => {
    setBusy(true);
    try {
      const result = await post<ImportPgnResponse>("/api/v1/imports/pgn", { pgn, playerName });
      if(result.profileId)await post(`/api/v1/profiles/${result.profileId}/activate`);
      setStatus(
        `Imported ${result.imported} game${result.imported === 1 ? "" : "s"}. `
        + `${result.duplicates} duplicate${result.duplicates === 1 ? "" : "s"} skipped. `
        + `${result.rejected} rejected. Choose a game or select a batch when you want engine analysis.`,
      );
      if (result.jobId) await pollJob(result.jobId, ++pollGeneration.current);
      else onAnalyzed();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Import failed");
    } finally {
      setBusy(false);
    }
  };

  const retryAnalysis = async (): Promise<void> => {
    if (!job || job.status !== "failed") return;
    setBusy(true);
    setStatus("Restarting local analysis…");
    try {
      setStopping(null);
      await post(`/api/v1/jobs/${job.id}/retry`);
      await pollJob(job.id, ++pollGeneration.current);
    } catch (error) {
      setBusy(false);
      setStatus(error instanceof Error ? error.message : "Could not restart analysis");
    }
  };

  return (
    <section className="panel import-panel" id="import" hidden={hideForm && !status && !job && !pollError}>
      <details hidden={hideForm} className="workflow-disclosure game-import-disclosure" open={expanded} onToggle={event => onExpandedChange?.(event.currentTarget.open)}>
      <summary>Add a game</summary>
      <div className="panel-heading">
        <div>
          <span className="eyebrow">Your games</span>
          <h2>Paste a game (PGN)</h2>
        </div>
        <span className="step-number">01</span>
      </div>
      <p className="panel-help">Paste one or more games in PGN format.</p>
      <textarea
        value={pgn}
        disabled={busy}
        onChange={(event) => { setPgn(event.target.value); draft.pgn=event.target.value; setPreview(null); setPlayerName(""); }}
        placeholder={'[Event "My game"]\n[White "Your name"]\n[Black "Opponent"]\n\n1. e4 ...'}
        aria-label="PGN text"
      />
      <div className="import-actions">
        <button className="secondary" disabled={busy || !pgn.trim()} onClick={() => void previewPgn()}>
          Check PGN
        </button>
        {preview && (
          <>
            <label>
              I am
              <select value={playerName} onChange={(event) => setPlayerName(event.target.value)}>
                <option value="">Select player</option>
                {preview.players.map((player) => <option key={player}>{player}</option>)}
              </select>
            </label>
            {playerName&&<p className="panel-help" role="status">Save for {playerName} and switch to this player.</p>}
            <button disabled={busy || !playerName} onClick={() => void importPgn()}>
              Save games
            </button>
          </>
        )}
      </div>
      {preview && (
        <div className="preview-list">
          {preview.games.map((game) => (
            <div key={game.fingerprint} className="preview-game">
              <span>{game.white} <b>vs</b> {game.black}</span>
              <span>{game.moveCount} moves {game.duplicate ? "· already imported" : ""}</span>
            </div>
          ))}
          {preview.errors.map((error) => <p className="error" key={`${error.index}-${error.message}`}>{error.message}</p>)}
        </div>
      )}
      <ChessComImport onManageAccounts={onManageAccounts} onSaved={onAnalyzed} refreshToken={refreshToken} />
      <details className="lichess-sync-card">
        <summary>Sync finished Lichess games <small>{lichess?.connected ? `Connected as ${lichess.username}` : "Optional · use your username"}</small></summary>
        <div>
          <span className="eyebrow">Optional shortcut</span>
          <p>Public games need only your username. Private access uses the server’s read-only token.</p>
        </div>
        <div className="lichess-sync-controls">
          {lichess?.connected && <label>
            Games per sync
            <select value={lichessLimit} onChange={(event) => setLichessLimit(Number(event.target.value))}>
              <option value={25}>25 latest</option>
              <option value={50}>50 latest</option>
              <option value={100}>100 latest</option>
            </select>
          </label>}
          {lichess?.connected&&<button disabled={lichessBusy||busy} onClick={()=>void syncLichess()}>{lichessBusy?'Syncing…':lichess.moreAvailable?'Continue syncing games':'Sync new games'}</button>}
          <p className="panel-help">Checks for new Lichess games on opening, at most every six hours. Analysis is by request.</p>
          <button className="secondary" onClick={onManageAccounts}>{lichess?.connected?'Manage Lichess account':'Link Lichess in Profile'}</button>
        </div>
        {lichess?.connected && (
          <p className="lichess-connection-note">
            Connected as <strong>{lichess.username}</strong> · {lichess.tokenConfigured ? "server token enabled" : "public games only"}
            {lichess.lastSyncedAt ? ` · last synced ${new Date(lichess.lastSyncedAt).toLocaleString()}` : " · not synced yet"}
          </p>
        )}
        {lichessStatus && <p className="status" aria-live="polite">{lichessStatus}</p>}
      </details>
      </details>
      {!hideForm&&latest&&(!job||job.status==='completed')&&<LatestAnalysis job={latest}/>}
      {pollError&&<button className="secondary" onClick={()=>{if(job)void pollJob(job.id,++pollGeneration.current);else window.dispatchEvent(new Event("analysis-requested"));}}>Check analysis progress</button>}
      {job && job.status !== "completed" && (
        <div className={`analysis-status ${job.status}`} aria-live="polite">
          <div>
            <strong>{job.status === "failed" ? "Analysis needs attention" : "Local analysis in progress"}</strong>
            {stopping===job.id&&job.status==='running'?<span>Stopping after active games finish.</span>:job.status==='running'&&job.timing&&!pollError?<SearchDetails job={job}/>:<span>{status}</span>}
          </div>
          {job.status === "failed" ? (
            <button onClick={() => void retryAnalysis()}>Retry analysis</button>
          ) : (
            <div><progress value={job.progressCurrent} max={Math.max(1, job.progressTotal)} /><small>{job.progressCurrent} of {job.progressTotal} games completed</small>
              <button className="secondary" disabled={stopping===job.id} onClick={()=>{
                setStopping(job.id);
                void post(`/api/v1/jobs/${job.id}/stop`).catch(e=>{setStopping(null);setPollError(true);setStatus(e.message);});
              }}>{stopping===job.id?'Stopping…':'Stop after active games'}</button></div>
          )}
        </div>
      )}
      {status && (!job || job.status === "completed") && <p className="status" aria-live="polite">{status}</p>}
    </section>
  );
}
