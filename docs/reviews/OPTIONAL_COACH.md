# Optional coach decision

LR01, LR02, LR08, LR09, LR11 and LR13. The learner wants to know which warning matters and whether paying for advice is worthwhile. The existing local pilot picks one board clue with one fixed prompt. Reuse its verified clues and existing weekly and focus evidence. Let a player revise instructions by area without changing chess grades, scheduling or game data.

Proceed with an optional local comparison. Keep the original advice available. Store prompt history and paired ratings by player, area, model and instruction revision. Compare the first clue or action against the default on the same case. Require 50 distinct rated cases, at least 8/10, at least one point average advantage and no critical errors before recommending a model. These are trial thresholds for perceived usefulness. Check delayed unaided recall and serious errors per 100 own moves in comparable later games separately. Defer paid processing and automatic switches.

Check offline behaviour, stale edits, player separation, prompt restoration, comparison thresholds, caching, invalid responses and UI persistence. Local requests use bounded output and one inference at a time. Clearing the host or model disables inference. No schema migration or external model discovery.

## Acceptance review

The local build passed type checking, production compilation, 556 unit and integration tests and 12 focused Chromium and mobile WebKit journeys. Checks cover editing and restoring instructions, weekly and plan choices, the exposed diagonal after 28.g5, preventing mate, rating replacement and rejecting unqualified models. No live model or paid service was used. The pilot ranks fixed suggestions only. Distinct version tags must be configured for local model upgrades. Recommendations use each model's own rated cases with the matching standard advice. Use the same test set across models before drawing conclusions. Learner benefit remains unmeasured.

## Optional OpenAI provider

LR11 and LR13. The learner cannot host a local model. Reuse the existing choice ranking, prompt history and paired ratings with an explicit server-side provider and an individual paid request button. The hypothesis is that better prioritisation helps identify relevant warnings. Compare against the standard ordering using the existing rubric and follow up in comparable games. Keep all ordinary analysis and scheduling independent.

Proceed with an opt-in Responses API adapter. Check disabled and stale requests, strict choice validation, cache reuse, a shared monthly attempt ceiling, timeouts and key isolation with mocked responses. Show what is sent before asking. Keep game records, profile names, board encodings and engine authority local. Edited prompts can contain private text, so preview them. No migration. Remove the key or set the provider to off to disable cloud use.

Acceptance recheck. The production build, type checking, 563 automated tests and 12 focused Chromium and mobile WebKit journeys passed. Simulated API requests verified preview-only behaviour, cache reuse, profile-wide request limits, monthly reset, failure handling and the paid request control. No live OpenAI call, billing, Unraid deployment or learner outcome evaluation occurred.
