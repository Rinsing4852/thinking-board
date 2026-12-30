# Thinking Board coaching and workflow pass

[Project charter](../PROJECT_CHARTER.md) · [Game coaching](GAME_COACHING.md)

The aim is to turn repeated mistakes from the learner’s own games into a short, useful practice session, then check whether the pattern returns in later games. The following decisions apply to this working tree. No deployment, new service, schema migration or change to the Stockfish grading thresholds is required.

## Purpose checks

| Decision and learner need | Existing capability and simplest change | Expected benefit and acceptance evidence | Cost and protection |
| --- | --- | --- | --- |
| 1. Correct recurring mate counts. LR01, LR04–06, LR09, LR13 | Reuse saved engine lines and the legal mate verifier. Check all direct mates. Reuse completed proofs and separately count games awaiting longer proof. | A repeated error stays visible. A fixture with 12 affected games must show 12 of 12, including the later-game baseline. A search limit must never turn an unverified game into evidence of improvement. | Bound longer searches. Exclude unresolved candidates for the affected pattern unless another verified example already establishes it. A hard position can remain unresolved. |
| 2. Keep mate difficulty predictable. LR06, LR11 | Reuse the per-player setting. Save the default in Profile and allow a temporary override in a game or cross-game round. Apply it to new tactical selections, coaching and recognition. | The learner can practise shorter mates and increase difficulty over time. Exercise values 1 through 4, reload an active round, switch players and check manual due counts. | Existing rounds retain their own selection. Changes to the default leave stored assessments, exercises and schedules intact. |
| 3. Allow safe exits and recover lost reveals. LR02, LR08, LR10–11 | Reset manual practice on exit. Reuse the stored Blunder check attempt and its feedback to recover a failed Show answer request. | Recognition becomes reachable again after all five manual modes. A failed request before saving and a lost response after saving recover one Answer shown result and one scheduled review. | Only the active player’s existing reveal can be replayed. A reveal is assisted study. Scheduled sessions remain resumable. |
| 4. Give each position a purpose. LR01, LR03, LR05, LR08, LR13 | Group the same board and task across games, retain the grouping of consecutive missed opportunities and use the existing lesson helpers to show the checking line. | Twelve games containing two distinct threat positions yield two focus questions. A non-capturing mate demonstrates the checking line. The queen capture missed three times has one lesson and three individual grades. | Keep source attempts independent. Position identity retains side to move, castling rights and en passant. Describe verifiable chess events without assigning a psychological cause. |
| 5. Put the decision beside the board. LR02, LR07, LR10, LR13 | Use one replay board. Put the prompt above it, offer a direct key-decision jump and move practice setup and secondary detail out of the way. | At 320, 390 and 1366 pixels, one action brings the full board and prompt into view. Check hidden answers, keyboard movement, promotion, touch, navigation and saved replay state. | Keep the existing replay actions, saved answers and opening recall separate from engine grading. Mobile WebKit is an emulator. |
| 6. Find and select the intended games. LR10–12 | Keep the desktop table and reflow each phone row into two lines. Separate Select matching games from the explicitly labelled whole-library action. | Opponent, source, date, result, colour and review state fit without horizontal scrolling. A one-match search replaces the whole-library selection with one requested game ID. | No automatic analysis. Searches and selections do not grant review credit. Reanalysis remains opt-in. |
| 7. Separate Today from Progress. LR02, LR08–10, LR12–13 | Use the existing plan, transfer, recognition and quality reports. Today leads with one daily start. Progress leads with serious errors and blunders per 100 own moves, accuracy and grade rates, then saved-focus follow-up. | Show one baseline when there is no earlier sample, allow inspection of dates and ratings, and keep delayed recall separate. Switching players must replace the visible results and ignore late responses. | Overall samples include both colours with the counts shown. The focus follow-up holds colour and source fixed. Separate platform, time-control group and analysis settings. Ratings are descriptive. Unknown time controls and small samples limit interpretation. |
| 8. Simplify setup and openings. LR02, LR07, LR10–12 | Route a first visit to existing import or account setup. Group study, coverage and edit actions below the saved-line board and retain navigation and branch editing. | The first game can be added without starting analysis. Inspect a coverage reply and return without losing the branch. Opening setup fits a 320-pixel screen. | Keep optional study and saved work available. No forced account or new import mechanism. |
| 9. Reduce repeated work and protect replays. LR05, LR09–11 | Reuse active-session and daily-plan data, load opening practice on demand and separate previewing matching decisions from saving a new replay. | One daily read and one active-session read on the measured Today load. Search returns up to 30 results and an exact match count without creating or replacing review snapshots. | Only selection metadata is held in the bounded preview cache, keyed by profile, game and source revision. Read reviewed status afresh. Opening matching may populate its existing cache. Cold searches still scan the library. |

## Verification and limits

- TypeScript checks, production build and 510 unit tests passed. The release entry script and opening-practice chunk were built together.
- Stockfish 18 passed 23 tactical and learning checks, 9 thinking-exercise checks and 15 reliability checks on disposable data. All eight positive and six negative tactical fixtures were classified as expected. This small set cannot estimate precision on the learner’s game library.
- The final Playwright run passed 251 of 252 cases in desktop Chromium and mobile WebKit. Both earlier failures involving profile changes and opening coverage passed. The remaining WebKit daily-goal test timed out after saving a hinted move. The trace shows a 940.8-second gap. The same test passed in three independent fresh runs without a code or timeout change. The cause of the gap is unconfirmed.

- The desktop and mobile review used disposable profiles. In the repeated-position sample, Today previously reported 8 of 12. The revised run reported 12 of 12. The latest game linked to 11 earlier examples. Older saved sessions retain their original queues.
- The reviewed game’s board began 382 pixels down at 390 pixels wide and 331 pixels down at desktop width. After Review key decision the board occupied pixels 196–537 of a 664-pixel viewport on mobile, 197–472 of 640 at 320 pixels wide, and 160–670 of 850 on desktop. A physical iPhone and the installed Unraid build were outside this check.
- The production entry script fell from approximately 601 kB to 442 kB before compression. Opening practice now loads separately. This measures the initial download, not overall application size.
- On a local, in-memory SQLite library, each synthetic short game began with 1.f3 against a saved 1.e4 repertoire. The measurements below time the first and second opening-practice searches in a fresh library, excluding import. They are individual observations. They do not predict performance on long, engine-analysed games or on Unraid.

| Games | Before, first / repeat (ms) | Revised, first / repeat (ms) | Review snapshots created, before / revised |
| ---: | ---: | ---: | ---: |
| 50 | 24 / 3 | 45 / 2 | 50 / 0 |
| 500 | 223 / 39 | 215 / 26 | 500 / 0 |
| 2,000 | 857 / 161 | 840 / 100 | 2,000 / 0 |

The reliable change is preservation of the learner’s place. First-search timings varied. A faster cold search has not been established.

## Learning check after use

Use the saved plan’s first study date. Aim for 20 eligible games on each side with the same player, platform, colour, time-control group, analysis settings and grading method. Inspect the dates, rated ranges, opponent strength, excluded games and coverage before interpreting a difference. Keep an unknown platform or time control separate. Report raw counts when a sample is small.

Compare mistakes plus blunders per 100 own moves, blunders separately and games with the focus pattern divided by games checked. Review the first-error checkpoints alongside game length and clean games. Use accuracy as supporting context. Separately inspect first unaided recognition on unfamiliar positions, missed threats, false alarms on quiet boards and delayed recall after 24 hours. If only repeated-position performance improves, revisit the example mix before increasing difficulty. These checks cannot establish a causal effect of training.

For rollback, restore matching server and web builds together. No learner data needs to be removed. Keep the existing database and backups, including older reviews, preferences and training history.

## Today and checkmate practice purpose check

- **LR02 and LR10** — The learner could see a completed daily plan alongside another start button. Keep one primary daily action, show the game focus as guidance, and label additional rounds after completion as optional. Refresh the plan when starting from the focus. Check that the learner can identify which round is active and resume it.
- **LR04, LR05 and LR06** — The existing missed-mate filter covered attack, while general defence mixed different threats. Reuse game replay and its answers. Offer finding mate or preventing it before the mistake. For defence require a saved non-mating engine alternative and verify the opponent’s forced reply against legal moves. Use the same one-to-four move limit for either side. The short search budget can exclude complex examples.
- **LR11** — Keep the profile default, allow round overrides and derive defensive labels locally without replacing saved analysis or scheduling new analysis. The extra verification costs CPU on replay and defence selection. Preserve the existing history and review links.
- **Decision and evidence** — Keep these changes within the current practice workflow. Test with a game ending in 2...Qh4# where White must retry move two, exclude it from White’s attacking round, and check length limits and Today navigation. Judge learning separately by tracking missed and allowed short mates in later comparable games.

## Scheduled analysis purpose check

**LR09, LR10, LR11 and LR12.** The learner wants current game evidence without requesting a batch each day. Treat saving a daily time as an explicit standing request for that profile’s imported games without complete reports. Default to off. Use the existing local Stockfish queue, saved reports and Progress comparisons. The schedule does not fetch games, replace complete reports, change practice history or combine unlike cohorts.

A first batch can consume substantial CPU. The server checks the saved local time every 30 seconds and can catch up later the same day. Turning it off prevents future batches and leaves existing work alone. Check persistence, duplicate prevention, daylight-saving time, report coverage and refresh with Progress open. Monitor report coverage and analysis failures separately from changes in serious errors per 100 comparable moves. Keep this opt-in workflow only if it reduces missing reports without requiring routine reanalysis.

## Scheduled analysis, time budgets and defensive play

### Reliable player selection and checks · LR09–12

A learner with two similarly named local profiles needs to know which games a schedule covers. Both provider connections already import by profile ID. Keep the serial worker and separate libraries. Show library number, saved game count and connected providers in Profile. Use an explicit enable switch, a time in the saved zone and Save. Show the next local date and identify the latest scheduled job separately from manual analysis. The schedule covers missing reports across all imported sources in that library. It does not initiate provider sync. The first run can use substantial CPU.

**Decision** — Keep the per-player opt-in. Test a restart with an inactive scheduled player and a namesake active, stale profile saves, a repeated hour, same-day rescheduling, pending manual work and Progress refresh. Do not merge players automatically. A failure in one check should leave other players’ checks available. Verify the picker on a physical iPhone and check one unattended batch on the installed server after updating.

### One adaptive Today plan · LR01, LR02, LR08–11

The existing short queue cannot reflect available time. Retain it as the default and allow a per-player budget of 15, 30, 45 or 60 minutes before starting. Prioritise verified game decisions and preserve focus selection, recall priority, opening pacing and due dates. Reserve roughly a quarter of time for openings with a due focus, otherwise up to two fifths, then reuse unneeded time in either direction. Do not extend the session with early repeats.

Estimate from recent response times with a feedback allowance. With fewer than five usable observations, start at 150 seconds per game decision and 45 seconds per opening response. Exclude very short or long outliers. Estimates cannot account for every pause, retry or lesson. Lock the plan once underway. The existing blind recognition exercise stays optional and outside these estimates.

**Decision** — Pilot budgets without a countdown. Check stable counts, game-first order, persistence and no extra review credit. Compare estimated and actual active time over ten sessions with enough due work. Aim for eight within 20%. Check unaided recall after seven days, novel decisions and quiet-position false alarms separately before tuning allocations.

### Play on from a defensive decision · LR03–05, LR08, LR09, LR11, LR13

A single correct answer can hide a missed follow-up. From an engine-marked defensive checkpoint in a saved game, offer up to three learner turns against the existing local Stockfish service. Return to the original board before the mistake. Use SEE → CANDIDATES → CHECK each turn. Compare the chosen move against the leading root line, then check the opponent’s response from the opposite perspective. Use the configured meaningful evaluation loss threshold. Shallow or conflicting evidence can yield uncertainty. The outcome describes this short exercise only. A bounded search can miss tactics.

**Decision** — Keep this pilot inside game review. Reuse chess.js, the existing node budget and one board. Store one resumable line per player, game, saved snapshot and decision in local app state. Restart replaces that practice line only. No game insert, rating, scheduler credit or review completion. No external engine, subscription or new schema. The search may contend with opening analysis. Test a forced mate, a safe line, pause, reload and restart. A Stockfish 18 check on a synthetic position after 1.f3 e5 caught 2.g4 Qh4# and completed three defensive decisions after 2.e4. This validates an example, not learning benefit.

Before expanding, audit positions from both colours and compare against one-move review at equal time. Track first attempts on unfamiliar defences after seven days, missed threats per opportunity and mistakes plus blunders per 100 own moves in later comparable games. Separate platform, colour, time control and engine settings, and show sample sizes, rating ranges and missing analysis. Keep the pilot only if the extra effort helps later decisions.

Rollback uses matching web and server builds. Disable new scheduling first if desired. Keep existing databases and backups, including all original game, review, opening and training records.

## Phone library and practice accounting

**LR09–12.** The learner needs to see remaining work and which source games were reviewed. The small-screen layout hid decision counts and replaced the table with stacked rows. Keep the table inside a two-axis scroll region with a pinned opponent and header. Use the same full-report check for the library and the analysis queue. The explicit batch action covers missing reports in the current library, regardless of visible filters. Recheck eligibility on the server to protect queued and previously analysed games. A large backlog consumes local engine time. Progress uses a high-contrast schedule link.

**LR02, LR07, LR09.** A saved exercise remains in the library after practice and can return when due. Count each active exercise with a completed, non-abandoned attempt once, including reveals. Show that count by source game and subtract it from saved exercises to show first-time work remaining. Show the current filtered due queue separately. Use the practice calendar for today's unique exercises, reviewed engine decisions, scheduled opening reviews and completed lessons. An exercise can also review a matching error, so the figures are not additive. General drills and opening recall must never complete unrelated error checkpoints. Verified credit pending behind older replay feedback can be previewed without resetting the saved board. No new credit is inferred from an unverified answer, and no review interval is rewritten.

**Decision and checks.** Keep the existing engine, review events and practice schedules. No schema or data migration. Check horizontal scrolling and visible counts on narrow WebKit, duplicate-safe missing-report batches, per-game exercise attribution, repeated practice after ten minutes, older snapshots and exact decision linkage. Measure whether learners can identify unfinished work after practice. Completion counts do not establish better play. Continue using serious errors per 100 comparable moves to measure transfer.

## Follow-up priorities after b29fa2a

- **Validate (LR10–12, proceed).** Recheck the existing review journey with disposable data and compare GitHub's revision. Avoid touching live libraries. A green build establishes compatibility only.
- **Scheduled imports (LR11–12, proceed).** A timed check misses games still on the playing site. Reuse the bounded provider syncs before the existing job, only for individually selected usernames. Check duplicates, account isolation, failed sources, disabled schedules and simultaneous ticks. Costs are extra provider requests and local analysis. Keep manual import and allow switching off.
- **Weekly coaching (LR01, LR09, LR13, simplify).** Reuse Progress and source positions for consecutive seven-day windows by play date, with sample limitations and one concrete review action. Check boundaries and empty periods. Compare later serious errors per 100 comparable moves separately from practice. No extra analysis.
- **Opening rationale and plans (LR03, LR07, LR13, simplify).** Use legal board changes and observed continuations in existing study tools to help explain candidates and identify plans. Test position specificity and preserve authored notes. Keep inference labelled and local. Measure later unaided decisions and errors, defer hosted AI.
- **Repertoire priorities and heatmap (LR01, LR07, LR10, simplify).** Summarise existing opening evidence by recurring decision and move range, linking back to examples. Test distinct games and distinguish gaps from departures. Check recurrence on later encounters. Avoid another dashboard or treating a deviation as an error.
- **External positions (LR08, investigate).** Identify shortages of unfamiliar examples before adding a library. Require legal verification, source attribution, deduplication and quiet controls before training. Compare unseen recognition and false alarms with game-derived practice. Avoid bulk downloads and contamination of personal results.

### Local implementation boundaries

Daily analysis still defaults to library-only. Optional imports run one normal bounded sync per chosen account. A larger backlog may need another sync. Failed imports are reported separately and the local queue still runs. Changing a connected username requires selecting the new account. Disabling the schedule cannot cancel a provider request already sent.

Progress offers two consecutive rolling seven-day windows, capped at the most recent 20 comparable reports per window. The learner can return to the position before a flagged move. Until enough later games are observed these are descriptive figures only.

The builder gives geometric observations on legal moves. Study can jump to an example of castling or a central pawn move within the next 20 plies of an exact match, through move 25. These are prompts, not conclusions about intent. Opening follow-ups count the first personal departure once per game and include only games reaching a covered decision in each move range. The sample uses the existing 100-game inbox.

Run `npx tsx scripts/audit-puzzle-sample.ts sample.csv` for a local, uncompressed ten-column Lichess puzzle sample (up to 5 MiB, first 5,000 rows). Only mate-in-one rows are assessed. Apply the setup move, check legal mates including alternatives and deduplicate the resulting boards. This pilot checks feasibility only. It does not verify source provenance, compare against a player's seen boards or import puzzles. Before using an external set, establish how often the existing mixed check lacks a fresh focus tactic versus a quiet control. Adding tactical examples cannot solve a shortage of quiet positions.

Recheck on the local follow-up build passed type checking, production build, 520 automated tests and 12 focused browser journeys across Chromium and iPhone-sized WebKit. Provider fixtures confirmed inactive-profile isolation. A synthetic three-row puzzle sample yielded one valid Black mate, one duplicate and one invalid solution. Physical-device behaviour, live provider runs, unseen-position transfer and later game outcomes remain unverified.

### Weekly coaching and practice (LR01–06, LR08–11, LR13)

The weekly view previously picked one flagged move and sent the learner to game review. Proceed with a focused lesson from the same filtered reports, reusing game-coach evidence, exact training items, existing attempt history and scheduling. Prioritise repeated decisions in different games, collapse identical boards for practice, and offer a short in-place round with explicit feedback and return. Keep unsupported examples review-only. Check sample boundaries, side and motif, stale analyses, duplicate positions, revelations, source review credit, reload and phone layout. Limit proof work and avoid new storage or network services. The intended benefit is a clearer next action and fewer repeat errors. Compare later games separately from assisted practice, without assigning a psychological cause or claiming improvement from completion.

Recheck passed on the local weekly build with 521 automated tests, type checks, production build and 12 focused Chromium and mobile WebKit journeys. The browser fixture had three games and two distinct boards. Revealing one answer, reloading and solving the other credited two game reviews and one first-attempt solve. The optional alternative and line replay did not add another score. The first board and action fit the tested screens. Follow-up tests covered time-control and platform separation, missing analysis and carrying a studied lesson across the week boundary.

The report samples up to six priority decisions per game, and presents up to three different practice boards. After-practice comparisons use the first traceable study of that pattern in the sample and matching colour, source, playing speed and settings. A saved line is an example. Alternative moves in the comparison step are ungraded. Rollback can remove the report UI without altering exercises or scheduling. Tests used simulated engine responses. Validate tactical relevance against actual saved reports and measure later recurrence before drawing learning conclusions.

### Continuous coaching and long-term progress (LR01–06, LR08–13)

Uneven playing weeks make calendar-only comparisons unreliable. Proceed with consecutive 20, 50 and 100 game samples plus lifetime trends for comparable games. Keep the weekly check-in and reuse the existing saved focus, verified training cards, stored reports and attempt provenance. Derive a skill history from retained evidence so time off cannot reset progress. Separate observed recurrence in later games from practice results. Suggest renewed practice after a return of a pattern, and lighter review after sustained lower recurrence. Preserve explicit plan choices. Stages are coaching rules to calibrate, not proof of learning. Check sample boundaries, sparse histories, repeated positions, stale analysis, different colours and sources, later-game results, mobile navigation and practice credit. No new cloud dependency, automatic analysis or destructive migration. Limit expensive board calculations and collapse supporting detail.

The default comparison uses up to 20 recent games and the prior 20. The weekly check-in retains its seven-day windows and 20-game cap per window. Lifetime bars group all eligible reports into at most 24 chronological batches. Ratings describe the sample. They do not adjust the error rates. The coaching follow-up uses up to 20 games on either side of first recorded study for that colour and skill, independent of the selected chart range. It omits ambiguous same-day games. Ten consecutive games without a verified repeat suggest control, twenty suggest maintenance. A repeat after ten clear games raises priority. Incomplete analysis, unobserved opportunities and changes to active exercises can affect these estimates. These thresholds require calibration on real games.

Recheck for 1.6.0 passed type checks, 522 automated tests and a production build. Browser testing caught an old time-control filter surviving a player change. Scoping saved filters to the player session fixed the reproduction in Chromium and mobile WebKit. The comparison and game practice tests use disposable profiles. Check the installed build against actual game dates, counts and rating groups before relying on a trend. Evaluate serious errors per 100 own moves, delayed recall, unfamiliar-board recognition and later game recurrence separately. Reverting the reporting change requires no data conversion.

### Overnight analysis reliability (LR05, LR10, LR11)

A shallow Stockfish verification could prevent every later game in a batch from reaching Progress. Proceed with one retry of the affected search using identical settings, history and per-search limits. This costs at most one extra search per shallow result. A second shallow result leaves the game ungraded and moves it behind the remaining work. The existing job cursor records completed reports, so a manual retry can resume with only unfinished games. Other engine and database errors still stop the job. No migration or change to grading thresholds is required.

The two-game integration check injected shallow results twice on the first game, confirmed the second report was published, then retried the first game and verified the second report and run count stayed unchanged. This checks reliable coverage, not improvement in play. The exact position and cause on the installed server remain unknown.

### Changing openings and the analysis benchmark (LR05, LR09, LR11, LR12)

The learner has shifted from the Modern to the Pirc. The objective is to spend less time analysing repeated openings without changing error detection or corrupting the progress baseline. Reuse the existing full history, Stockfish method and comparison cohorts. No hand-maintained opening preference, new scheduled workload or external service is required.

- **Use board reuse.** Extend the previous rules board only on a matching move prefix. Keep the 2,048 most recently accessed legal move sets in memory per engine. A transposition can share legal moves when the board, turn, castling and en passant match. Repetition and claimed draws use the complete game history. Stockfish still receives every move and calculates the scores. New branches enter the cache when played. Restarting clears these temporary records.
- **Keep saved scores experimental.** The separate SQLite prototype stores complete initial searches through 24 half-moves. Exact move history, engine settings, position and method must match. Changing branches requires fresh searches. Its table is created in the disposable benchmark database only. A faster report that changes the learner's feedback needs more evidence before release.
- **Use imported evaluations for replay only.** Request available annotations from Lichess and read numeric or mate annotations from stored PGNs. Only the matching position in normal replay can show an imported score. It grants no exercise credit and cannot replace a verified report. The additional PGN data can increase sync size. A game-level percentage cannot supply a missing position score.

Run `npm run benchmark:analysis-cache` with a local Stockfish binary for the uncached comparison. Add `-- --scores` for the score-reuse experiment. Both use disposable databases. The checks compare elapsed time, every grade, serious errors, accuracy for each side and tactical responses. The rules-board comparison also requires identical per-move reports. Different grades receive a separate fresh-engine check targeting depth 24 with an eight-million-node limit. The program exits unsuccessfully on a failed comparison. A single positive time difference is insufficient evidence of a real throughput gain.

Stockfish 18 at depth 14, three lines, one thread and 128 MB ran six short fixtures covering the Modern, Pirc, branches, queen loss and mate. Each row has its own control. Other local work can affect timings.

| Comparison | Control | Candidate | Changed grades out of 58 | Serious differences | Games with changed tactical answers |
| --- | ---: | ---: | ---: | ---: | ---: |
| Rules board and legal moves | 29.911 s | 29.706 s | 0 | 0 | 0 |
| Experimental saved scores | 27.813 s | 22.891 s | 7 | 0 | 1 |

Correction after rechecking the saved output. The mating fixture changed its exercise despite identical grades in that game. All seven grade changes were between good and best. Deeper searches agreed with the candidate five times and the control twice. Four comparisons repeated the same Pirc knight move, so these are not seven independent observations. The largest change in reported accuracy was two percentage points. No production score reuse, lower screening depth or change to the verification budget is justified by this result. Keep the normal method as control for trials on longer games. Repeat timings in alternating order on the target hardware, include uncommon branches and check serious errors, missed tactics, mate and false positives against independent references. These fixtures cannot demonstrate a learning gain.

### Analysis trials and delayed consequences (LR03–05, LR07, LR09–11, LR13)

Learner need. Spend less time grading opponents while retaining the replies that show why a learner decision matters. Preserve the existing assessment method and all saved records. Reuse saved legal continuations and the game board. Provide the three comparisons only after an answer or reveal. Treat material and mate as observations in the displayed example. Never attribute an actual later loss to an earlier decision simply because both occurred in the same game.

Decision. Use the comparison in game review. Read up to 24 half-moves from the snapshot's original analysis only when the saved prefix matches. Stop on invalid moves. Show the first difference from played moves in the opponent response, checkmate or a material change sustained over at least four displayed half-moves. No new search or second practice credit. Short engine lines stay short. Immediate legal mate against the learner takes priority over a potential material gain elsewhere when creating a blunder check. Preserve a verified missed mating opportunity. Normal revalidation can update the prompt for a changed exercise, keeping completed attempts and scheduling history. Monitor delayed recall and error recurrence separately from interface use.

Keep changes to the search strategy experimental. The trial runner rejects disk-backed databases. No automatic analysis or change to the live worker configuration. Use a local Stockfish binary with these commands from the repository root.

- `npm run benchmark:analysis-strategies` compares five methods. Append `-- --mode=learner` to test just opponent verification. The other names are `backwards`, `adjacent`, `single` and `combined`.
- `npm run benchmark:analysis-strategies -- --workers=3` runs a separate batch throughput comparison using independent in-memory databases and engines. The serial control keeps an engine warm. The candidate takes the longest available game by movetext length. Use wall time for this comparison because concurrent durations overlap.
- Add `--pgn=/path/to/local.pgn` and set BENCH_PLAYER for a private local sample. Eligible games require a completed result, normal start and a matching player. The script uses sample labels. Keep results private since they can still include move details. Add `--adjudicate` for costly fresh-engine checks on disagreements.
- Exit status 1 signals failed acceptance or a runtime error. Inspect the JSON and standard error. Require at least 50% less time, unchanged grades and tactical answers, tactical coverage in the sample and no accuracy change over 0.5 points per side. Inspect learner grades separately. Each reported speed is an observation on this host. Do not extrapolate a short run to Unraid or personal learning outcomes.

Local Stockfish 18, depth 14, three candidates, one thread per engine and 128 MB per engine. Six short fixtures, 58 half-moves. The initial five trials preceded the immediate-mate selection fix. The final parallel retest includes that fix and dynamic scheduling.

| Experiment | Time saved | Grade changes | Learner grade changes | Serious differences | Games with different tactical answers |
| --- | ---: | ---: | ---: | ---: | ---: |
| Backwards position searches | 7.9% | 8 | 3 | 1 | 1 |
| Skip ordinary opponent error verification | −4.4% | 0 | 0 | 0 | 0 |
| Resulting position for an unlisted move | −0.6% | 11 | 7 | 1 | 1 |
| One initial line on opponent turns | 8.4% | 9 | 5 | 1 | 1 |
| Combined | 16.9% | 10 | 4 | 0 | 1 |
| Three independent engines | 52.4% | 7 | 5 | 1 | 0 |

Only one opponent verification search occurred in the short control, and the learner trial retained it. That trial provides no estimate for savings from skipping opponent checks. On one separately supplied 46-half-move game, the learner trial reduced opponent verification searches from 19 to 5, retained all 17 learner verification searches and took 29.228 s versus 45.229 s. The three tactical answers and all learner grades matched. Learner accuracy moved by 0.5 percentage points. Opponent accuracy moved by 2.1 points and one opponent grade changed. A fresh depth-21 check agreed with the original good grade. This sample also failed the overall gate.

The parallel run took 13.838 s versus 29.068 s. A fresh depth-24 check on 1.f3 showed a 9.986 percentage point loss, just below the 10-point mistake threshold. Small search differences can move grades across this boundary. Retain the original grading method. Before adoption, compare repeated runs in alternating order on representative games, include missed and allowed tactics and compare against independent deeper evidence. No trial has run over the full installed library.

Local verification passed type checks, the production build, 533 automated tests, 10 focused Chromium and emulated iPhone WebKit journeys and 17 Stockfish 18 checks. The labelled sample had no false tactical selections across six negative cases and no misses across eight positive cases. This checks regressions only. Learning outcomes, physical iPhone behaviour and Unraid throughput remain unverified.

### Optional isolated batches for local analysis

**Purpose check (LR04, LR05, LR09, LR11).** The learner needs overnight reports
so practice can reflect real mistakes across games. Skipping ordinary opponent
checks changed training answers in 10 of 17 Black games. Even with agreement on
the total number of blunders, that could change the lessons. Keep full verification
for both colours. Avoid cross-game engine state by starting a fresh single-threaded
Stockfish for each game when concurrency is enabled. Start the longest games
first, using move count as a simple estimate. The goal is less waiting per batch
with unchanged evidence relative to an individual fresh search. This does not
reduce the search budget or promise lower CPU use per game.

**Acceptance evidence.** Three concurrent engines on one disposable database
matched all 1,057 move records, Black accuracy and all 41 tactical answer entries
from the prior 17 individual Stockfish 18 references (526 Black moves, depth 14,
three variations, one thread, 128 MiB hash per engine). This tested the isolated
searches before queue ordering was tuned. Sleep disrupted that run so it provides
no usable wall time. The reference here is each game run individually. The original
serial batch carries search state between games and may differ. No installed
reports were rewritten. During the first 24 half-moves of these games, 394
pre-move positions gave 324 distinct histories and 317 distinct board keys.
Only seven extra matches came from ignoring move order. Retain the legal move
cache and keep experimental score reuse and reduced opponent checks disabled.

On six short fixtures, queue order took 17.287 s versus 30.274 s serial (42.9%
saved). Longest first took 13.298 s versus 31.548 s serial (57.8% saved). Both
runs matched fresh move records and tactical answers. The benchmark rejects
timings when a timer gap reaches three seconds. These are local measurements,
not a forecast for Unraid or evidence of improved chess play.

**Decision and safeguards.** Opt in with STOCKFISH_GAME_WORKERS set to 2–4
and STOCKFISH_THREADS set to 1. Leave the default at 1 for existing installations.
Each process needs separate hash memory, engine network and CPU capacity.
Stop prevents new starts while active games finish. A single checkpoint update
records completed games first even when they finish out of order. Shallow
verification leaves the game for retry. Reverting to one worker uses the same
checkpoint and requires no migration. Type checks, 539 automated tests and the
production build passed, including stop, failure, retry, ordering and a queued
three-game import. Validate elapsed time and memory on the target host before
changing defaults. Track serious errors per 100 own moves in later comparable
games independently of batch throughput.

The final longest-first three-worker run on four Black games from the same
17-game sample took 40.870 s against 97.271 s for separate fresh serial
searches (58.0% less elapsed time). All 153 move records and four tactical
answer entries matched. The largest timer gap was 271 ms. This small timing
sample overlaps the quality check and is not independent evidence of learning.

### Faster game list and visible analysis timing

**Purpose check (LR04, LR09, LR10, LR11).** Get to saved mistakes quickly and
distinguish an active verification search from a stalled job or a lost report.
The installed game list took 12.16 and 12.05 seconds for 172 games. The opening
inbox took 0.12 seconds. Two games had pending review credit. The list rebuilt
complete reviews for pending games, including tactical proofs. The contribution
of each query on Unraid has not been isolated.

**Decision.** Build only the checklist for pending counts, retain the mate-only
exception for a played solution, and cache identifiers by profile, game and
analysis/opening revision. Still verify attempts and content fingerprints.
Cache one list until the active profile, SQLite change counter or external data
version changes. Defer opening patterns and diagnosis choices until needed.
Show position and verification counts, elapsed time and actual active workers.
Derive game durations from saved run timestamps. Batch elapsed time includes
worker setup. The average and rough estimate use games completed during the
current attempt. Suppress estimates until a worker wave has finished. Keep
the latest completion visible in My games until dismissed on this device.
The changes add no migration, automatic game requests or scoring changes.

**Recheck.** On a local synthetic library of 172 games with 115 reports and
no realistic tactical replays, the final list took 7 ms cold, under 1 ms on
repeat and 6 ms after a second connection edited a row. The updated row was
returned. This is a cache and query check, not an Unraid speed comparison.
Two local Stockfish 18 workers showed both stages, cleared active state and
reported 4.188 s average for 3.934 and 4.442 s game runs. Type checks, 540
tests and production build passed. Recheck cold and repeated loads on the
installed library after updating, including pending credit and switching profiles.
These measurements do not establish a learning benefit.
