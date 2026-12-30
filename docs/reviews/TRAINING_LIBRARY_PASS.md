# From game review to practice

Purpose checks in delivery order. Each row records the need, simplest existing path, expected benefit, acceptance gate and protection. These are implementation decisions, not evidence of learning.

|Decision and need|Reuse and expected benefit|Gate and cost control|
|---|---|---|
|1. Ship game visibility, LR10–12|Keep the library and saved replay, show persistent analysis timing and progress so interrupted visits make sense.|Verify return from training on mobile and release checks. Isolate cancelled requests without changing saved reviews.|
|2. Limit optional practice, LR02/10|Filter the existing due pool by exercise type. Give each round a visible end.|Ten or fewer, resume and respect dates. Never erase the library or pull future reviews forward.|
|3. One Today plan, LR01/02|Use the persistent plan with a small default and optional extras to reduce overload.|Check completion and reload. Preserve selected duration, saved focus and active sessions.|
|4. Adapt selection, LR02/08|Use review states and recurring errors for a mix of recall and fresh decisions.|Check variety and counts. Keep scheduling intact and separate familiarity from transfer.|
|5. Check later games, LR09|Extend comparable game windows to show how often serious errors recur.|Check denominators and missing samples. Avoid causal claims.|
|6. Explain tactics, LR04/05|Use verified continuations to identify actionable board clues.|Positive and negative positions. Abstain where evidence is missing.|
|7. Contextual sparring, LR05/12|Reuse the defence board and legal historical replies to vary practice.|Check fallback and unchanged engine grading. No network or model requirement.|
|8. Optional coach, LR07/11/13|Select from grounded board observations for decisions and openings.|Test offline and invalid output. Keep local inference optional, never let it score moves.|

## Delivery review

1. The replay test passed three consecutive mobile WebKit runs. [GitHub verification and publication](https://github.com/Rinsing4852/thinking-board/actions/runs/52714247368) succeeded for 099861c. No server deployment was performed.
2. The library test preserves 12 items when choosing ten. Cross-game practice returns ten then two different decisions, even when reviewed decisions are included. Review credit still requires a review.
3. The daily fixture has six exercises from two decisions. It schedules each decision once and retains both focus items. Existing plans and explicit time budgets retain their own limits.
4. Review states retain the existing scheduler. The mixed set test includes both delayed and fresh items and excludes a mastered future review. A new exercise can be a familiar position.
5. Follow-up tests cover rates, unknown ratings and empty later samples. Interpret rates alongside the sample, rating ranges and game source. Continue tracking serious errors and blunders per 100 own moves and the share of comparable games with the focus. Ten games per window is an early reporting threshold, not statistical proof.
6. Legal sample lines and negative controls cover slider motifs. They use existing material proof and belong to the broader material focus. A saved continuation cannot establish a player's intention.
7. Historical sparring is optional. Tests cover profile and castling isolation, clock differences, a historical reply and unchanged engine assessment. Rare positions can fall back to Stockfish.
8. Opening and feedback clues are rule-based. Model selection is a limited pilot. Mock responses cover valid indices, failures and invented text. No real Ollama model was evaluated. Keep it optional pending a learner comparison with the original ordering.

Type checking, production builds and 550 unit and integration tests passed. The first integrated browser build passed 262 tests. After refinements the 16 affected journeys passed on Chromium and mobile WebKit. Steps 2–8 are included in this release candidate. Physical phone and personal-library checks remain outstanding.

For a learner check, log first attempts on previously unseen examples separately from delayed unaided recall and reveals. Compare later analysed games in the same platform, colour, time control and analysis cohort. Check for changes in rating and game length before drawing conclusions. Reassess after 10 and 20 comparable games. Do not infer improvement from finishing a set.
