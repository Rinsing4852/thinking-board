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
