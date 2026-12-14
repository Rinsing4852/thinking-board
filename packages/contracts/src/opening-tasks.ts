import type { OpeningCoverageGap } from "./api.js";

export function openingTask(gap: OpeningCoverageGap) {
  const practice = gap.status === "needs_practice";
  const seen = gap.personalFrequency?.games ?? gap.preparation?.personal.occurrences ?? 0;
  const mistakes = gap.preparation?.personal.responseMistakes ?? 0;
  const attempts = gap.recallAttempts ?? 0;
  const kind = practice ? "practise" : gap.status === "idea_only" ? "idea" : "prepare";
  const recallMiss = practice && attempts > 0 && gap.recallPercent != null && gap.recallPercent < 100;
  // Repeated encounters or memory errors come before expanding for a single reply.
  const priority = mistakes > 0 ? 700 + Math.min(20, mistakes)
    : !practice && seen >= 2 ? 600 + Math.min(50, seen)
    : recallMiss ? 500 + (100 - gap.recallPercent!) / 100
    : !practice && seen > 0 ? 400
    : !practice && gap.reachPercent != null ? 200 + gap.reachPercent
    : practice ? 100 : 50;
  const reason = mistakes > 0 ? `Your response was flagged in ${mistakes} analysed game${mistakes === 1 ? "" : "s"}.`
    : !practice && seen > 0 ? `Seen in ${seen} of your recent games; ${kind === "idea" ? "an idea is saved but no answer move" : "no answer is saved"}.`
    : recallMiss ? `You recalled the saved move without help ${gap.recallPercent}% of the time across ${attempts} first ${attempts === 1 ? "attempt" : "attempts"}.`
    : practice ? attempts === 0 ? "Your answer is saved but has not been tested in practice." : "Your saved answer is ready for more unaided practice."
    : gap.reachPercent != null ? `This reply is estimated in ${gap.reachPercent}% of games following this route.`
    : "Check this reply before deciding whether to add an answer; frequency is uncertain.";
  return { id: practice && gap.responseMoveId ? `practice:${gap.responseMoveId}` : `${kind}:${gap.positionId}:${gap.moveUci}`, kind, priority, reason };
}

export function rankedOpeningTasks(gaps: OpeningCoverageGap[]): OpeningCoverageGap[] {
  const unique = new Map<string, OpeningCoverageGap>();
  for (const gap of gaps) {
    if (gap.status === "prepared" || gap.status === "unprepared" || gap.taskChoice) continue;
    if (gap.status === "unknown" && !(gap.personalFrequency?.games ?? gap.preparation?.personal.occurrences)) continue;
    const candidate = { ...gap, task: openingTask(gap) };
    const old = unique.get(candidate.task.id);
    if (!old || candidate.task.priority > openingTask(old).priority) unique.set(candidate.task.id, candidate);
  }
  return [...unique.values()].sort((a, b) => openingTask(b).priority - openingTask(a).priority
    || openingTask(a).id.localeCompare(openingTask(b).id));
}

export function firstPreparationTask(gaps: OpeningCoverageGap[]): OpeningCoverageGap | null {
  return rankedOpeningTasks(gaps).find(gap => gap.status !== "needs_practice") ?? null;
}
