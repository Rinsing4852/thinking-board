import {isolatedBatch,longestFirst} from "./isolated-batch.js";
import { VerificationDepthError } from "../analysis/verify-move.js";
import type { SqliteDatabase } from "../db/database.js";
import { now } from "../lib/ids.js";
import { AnalysisService } from "../analysis/analysis-service.js";

interface JobRow {
  id: string;
  kind: string;
  payload_json: string;
  progress_current: number;
}

export class JobWorker {
  private timer: NodeJS.Timeout | null = null;
  private activeJob: Promise<void> | null = null;

  constructor(private readonly db: SqliteDatabase, private readonly analysis: AnalysisService, private readonly workers=1) {}

  start(): void {
    this.db.prepare("UPDATE jobs SET status = 'queued', started_at = NULL WHERE status = 'running'").run();
    // Jobs take seconds or minutes; one idle database poll per second keeps the
    // UI responsive without waking SQLite four times a second forever.
    this.timer = setInterval(() => this.schedule(), 1_000);
    this.schedule();
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.activeJob;
    await this.analysis.close();
  }

  private schedule(): void {
    if (this.activeJob) return;
    this.activeJob = this.tick().finally(() => {
      this.activeJob = null;
    });
  }

  private async tick(): Promise<void> {
    const job = this.db.prepare(`
      SELECT id, kind, payload_json, progress_current FROM jobs WHERE status = 'queued' ORDER BY created_at LIMIT 1
    `).get() as JobRow | undefined;
    if (!job) return;
    this.db.prepare(`
      UPDATE jobs SET status = 'running', started_at = ?, error_message = NULL WHERE id = ?
    `).run(now(), job.id);
    try {
      if (job.kind !== "analyze_games") throw new Error(`Unknown job kind: ${job.kind}`);
      const payload = JSON.parse(job.payload_json) as { gameIds?: unknown; requestedByUser?:boolean };
      if(!payload.requestedByUser)throw new Error("Select games and request analysis to continue.");
      if (!Array.isArray(payload.gameIds) || !payload.gameIds.every((value) => typeof value === "string")) {
        throw new Error("Analysis job has an invalid game list");
      }
      const ids = payload.gameIds;
      const result = {analyzed:0,items:0};
      let done=job.progress_current, deferred=0;
      const keepGoing=()=>!this.db.prepare("SELECT json_extract(payload_json,'$.stopRequested') FROM jobs WHERE id=?").pluck().get(job.id);
      if(this.workers>1){
        // Persist a completed prefix even when shorter games finish first. The
        // standard worker can resume this same job after a settings change.
        const checkpoint=this.db.prepare(`UPDATE jobs SET progress_current=?,
          payload_json=json_set(payload_json,'$.gameIds',json(?)) WHERE id=?`);
        const batch=await isolatedBatch(longestFirst(this.db,ids.slice(done)),this.workers,
          id=>this.analysis.analyzeIsolated(id),
          id=>{
            const index=ids.indexOf(id,done);
            if(index<0)throw new Error("Unexpected completed game");
            [ids[done],ids[index]]=[id,ids[done]!];
            checkpoint.run(++done,JSON.stringify(ids),job.id);
          },keepGoing,(gameId,error)=>{
            deferred++;
            console.warn("Stockfish verification below minimum depth",{jobId:job.id,gameId,...error.details});
          });
        Object.assign(result,batch);
      } else while(done<ids.length-deferred && keepGoing()){
        const start=done;
        try {
          const batch=await this.analysis.analyzeGames(ids.slice(start,ids.length-deferred),progress=>{
            done=start+progress;
            this.db.prepare("UPDATE jobs SET progress_current = ? WHERE id = ?").run(done,job.id);
          },keepGoing);
          result.analyzed+=batch.analyzed;
          result.items+=batch.items;
          break;
        } catch(error) {
          if(!(error instanceof VerificationDepthError))throw error;
          // Keep the completed prefix intact for restart and Retry. Move only the
          // failed game to the tail, outside this pass, preserving stop requests.
          console.warn("Stockfish verification below minimum depth",{
            jobId:job.id,gameId:ids[done],...error.details
          });
          ids.push(...ids.splice(done,1));
          deferred++;
          this.db.prepare("UPDATE jobs SET payload_json=json_set(payload_json,'$.gameIds',json(?)) WHERE id=?")
            .run(JSON.stringify(ids),job.id);
        }
      }
      if(deferred && keepGoing()){
        const message=done+" of "+ids.length+" games completed. Stockfish could not verify "+deferred+
          (deferred===1?" game.":" games.")+" Retry checks only the unfinished games.";
        this.db.prepare("UPDATE jobs SET status='failed',error_message=?,completed_at=? WHERE id=?")
          .run(message,now(),job.id);
        return;
      }
      const saved=this.db.prepare("SELECT progress_current,progress_total FROM jobs WHERE id=?").get(job.id) as {progress_current:number;progress_total:number};
      this.db.prepare(`
        UPDATE jobs SET status = 'completed', result_json = ?, completed_at = ? WHERE id = ?
      `).run(JSON.stringify({...result,stopped:saved.progress_current<saved.progress_total}), now(), job.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Analysis failed";
      this.db.prepare(`
        UPDATE jobs SET status = 'failed', error_message = ?, completed_at = ? WHERE id = ?
      `).run(message, now(), job.id);
      console.error(`Job ${job.id} failed`, error);
    }
  }
}
