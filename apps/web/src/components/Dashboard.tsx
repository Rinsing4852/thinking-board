import {TodaySummary} from './TodaySummary';
import { useEffect, useRef, useState } from "react";

import type { DashboardResponse, SkillMetric, TrainingSessionResponse } from "../../../../packages/contracts/src/api";
import { get, post } from "../api";

interface DashboardProps {
  refreshToken: number;
  session: TrainingSessionResponse | null;
  onStartSession: (session: TrainingSessionResponse) => void;
  onProfileChanged: () => void;
  onImport: () => void;
  compact?: boolean;
  onChooseGames?:()=>void;
  gameDays: number | null;
  onGameDaysChanged: (days: number | null) => void;
}

function progressLabel(skill: SkillMetric): string {
  if (skill.attempts === 0) return "Not trained";
  if (skill.attempts < 3) return "Learning";
  return `${Math.round((skill.successRate ?? 0) * 100)}%`;
}

function progressNote(skill: SkillMetric): string {
  if (skill.attempts === 0) return "from your games";
  if (skill.attempts < 3) return `${skill.attempts} practice attempt${skill.attempts === 1 ? "" : "s"}`;
  return skill.recentTrend;
}

export function Dashboard({ refreshToken, session, onStartSession, onProfileChanged, onImport, onChooseGames, gameDays, onGameDaysChanged, compact = false }: DashboardProps) {
  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [error, setError] = useState("");
  const [profiles, setProfiles] = useState<Array<{ id: string; displayName: string }>>([]);
  const [activeProfile, setActiveProfile] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const loadRequest = useRef<AbortController | null>(null);

  const load = (): void => {
    loadRequest.current?.abort();
    const controller = new AbortController(); loadRequest.current = controller;
    setLoading(true); setError("");
    void get<DashboardResponse>(`/api/v1/dashboard${gameDays === null ? "" : `?gameDays=${gameDays}`}`, controller.signal).then(value => {
      if (!controller.signal.aborted) setDashboard(value);
    }).catch((loadError: unknown) => {
      if (!controller.signal.aborted) setError(loadError instanceof Error ? loadError.message : "Could not load progress");
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    void get<{ activeProfileId: string | null; profiles: Array<{ id: string; displayName: string }> }>("/api/v1/profiles", controller.signal)
      .then((result) => { if (!controller.signal.aborted) { setProfiles(result.profiles); setActiveProfile(result.activeProfileId); } })
      .catch(() => undefined);
  };
  useEffect(() => {
    load();
    window.addEventListener("training-completed", load);
    return () => { window.removeEventListener("training-completed", load); loadRequest.current?.abort(); };
  }, [refreshToken, gameDays]);

  const createSession = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await post<TrainingSessionResponse>("/api/v1/training/session", { size: 15, gameDays });
      if (result.id) { onStartSession(result); }
      else { load(); }
    } catch (sessionError) {
      setError(sessionError instanceof Error ? sessionError.message : "Could not build a session");
    } finally { setBusy(false); }
  };

  if (compact && !dashboard?.profile && !loading && !error) return null;
  if (!dashboard?.profile) return <section className="panel dashboard-state" aria-label="Training progress" aria-busy={loading}>
    {error ? <><p className="error" role="alert">{error}</p><button className="secondary" onClick={load}>Retry progress</button></>
      : <><p role="status">{loading ? "Loading your progress…" : "Import a game to start tracking your thinking habits."}</p>
        {!loading && <button onClick={onImport}>Import a game to begin</button>}</>}
  </section>;
  if(compact&&dashboard.totals.trainingItems===0&&dashboard.totals.games>0)return <section className="panel" aria-label="Next step for saved games">
    <h2>{dashboard.totals.awaitingAnalysis?`${dashboard.totals.awaitingAnalysis} saved games awaiting analysis`:"Your saved games are ready to review"}</h2>
    <p>{dashboard.totals.awaitingAnalysis?"Choose games to analyse in My games.":"No exercises match this selection. Review a game or widen the date range."}</p>
    <button onClick={onChooseGames??onImport}>{dashboard.totals.awaitingAnalysis?"Choose games to analyse":"Review saved games"}</button>
    {error&&<p role="alert">{error}</p>}
  </section>;
  if (compact && dashboard.totals.trainingItems === 0) return error
    ? <div className="panel"><p className="error" role="alert">{error}</p><button onClick={load}>Retry progress</button></div>
    : null;
  const available = dashboard.practice?.available ?? dashboard.totals.due;
  const remaining = session ? session.remainingCount ?? session.items.length - (session.completedCount ?? 0) : 0;
  return (
    <section className={`dashboard-section${compact ? " dashboard-compact" : ""}`} id="progress" aria-busy={loading}>
      <div className="panel-heading">
        <div>
          <span className="eyebrow">{compact ? "Ready to practise" : "Practice results"}</span>
          <h2>{compact ? "Your thinking practice" : `${dashboard.profile.displayName}’s training profile`}</h2>
        </div>
        <div className="dashboard-actions">
          <label>Player
            <select disabled={busy || loading || profiles.length < 2} value={activeProfile ?? dashboard.profile.id} onChange={async (event) => {
              const profileId = event.target.value;
              setBusy(true); setError("");
              try {
                await post<void>(`/api/v1/profiles/${profileId}/activate`);
                setActiveProfile(profileId); onProfileChanged();
              } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not change player"); }
              finally { setBusy(false); }
            }}>{(profiles.length ? profiles : [dashboard.profile]).map((profile) => <option key={profile.id} value={profile.id}>{profile.displayName}</option>)}</select>
          </label>
          {compact && <label>Practice games
            <select value={gameDays ?? "all"} disabled={busy || loading || Boolean(session)}
              onChange={event => onGameDaysChanged(event.target.value === "all" ? null : Number(event.target.value))}>
              <option value="all">All game dates</option>
              {[1, 2, 7, 30, 90].map(days => <option key={days} value={days}>Last {days} {days === 1 ? "day" : "days"}</option>)}
            </select>
          </label>}
          {(compact || !dashboard.totals.trainingItems) && <button className="secondary" disabled={busy || loading || (dashboard.totals.trainingItems > 0 && !session && available === 0)} onClick={() => dashboard.totals.trainingItems === 0 ? onImport() : session ? onStartSession(session) : void createSession()}>
            {busy ? "Please wait…" : dashboard.totals.trainingItems === 0 ? "Import a game to begin" : session ? `Continue session · ${remaining} remaining` : available > 0 ? `Start practice · ${Math.min(15, available)} exercises` : "Nothing due now"}
          </button>}
        </div>
      </div>
      {compact && <>
      <p className="panel-help" aria-live="polite">{available} exercises due now{gameDays === null ? "" : ` from games played in the last ${gameDays} ${gameDays === 1 ? "day" : "days"}`} · {dashboard.totals.trainingItems} saved in your library.</p>
      {gameDays !== null && <p className="panel-help">Undated games appear under All game dates.</p>}
      {session && <p className="panel-help">Finish this session to change its filter.</p>}
      {available === 0 && <p className="panel-help">{dashboard.practice?.nextDueAt ? `Next review: ${new Date(dashboard.practice.nextDueAt).toLocaleString()}.` : "No exercises are due for this game filter. Try a wider time range."}</p>}
      </>}
      {!compact && <>
      <div className="dashboard-totals">
        <div><strong>{Math.max(0,dashboard.totals.trainingItems-(dashboard.practised??0))}</strong><span>not yet practised</span></div>
        <div><strong>{dashboard.practised??0}</strong><span>exercises practised</span></div>
        <div><strong>{available}</strong><span>due now{gameDays!==null?` · last ${gameDays} days`:''}</span></div>
        <div><strong>{dashboard.totals.trainingItems}</strong><span>saved exercises</span></div>
      </div>
      {dashboard.today&&<TodaySummary counts={dashboard.today}/>}
      <small>Due includes repeat practice with your current filters. A missed or revealed exercise can return after 10 minutes.</small>
      {dashboard.totals.trainingItems === 0 && <p className="panel-help">Import and analyse a game to begin.</p>}
      <div>
        <div className="panel weakness-panel">
          <span className="eyebrow">Training priorities</span>
          {dashboard.recurringProblems.length === 0 ? (
            <p>Complete a few drills and your recurring misses will appear here.</p>
          ) : dashboard.recurringProblems.map((skill) => (
            <div className="skill-row" key={skill.conceptId}>
              <div><strong>{skill.label}</strong><small>{skill.realGameOccurrences} real-game occurrence{skill.realGameOccurrences === 1 ? "" : "s"}</small></div>
              <div className="skill-score">
                <strong>{progressLabel(skill)}</strong>
                <small>{progressNote(skill)}</small>
              </div>
            </div>
          ))}
        </div>
      </div>
      </>}
      {error && <p className="error" role="alert">{error} <button className="text-button" onClick={load}>Retry progress</button></p>}
    </section>
  );
}
