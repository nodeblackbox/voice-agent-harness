# Debugging a turn

"I said hello and it broke" is answerable from the files on disk. This page says where they are,
what is in them, and how to read the three common complaints. It is written so a fresh Claude
session (or a person) can debug from the files alone: paste the output of **Diagnostics → Copy
diagnostics** and this page is the decoder.

## Watching it live

The **Console** (terminal icon on the left rail, or the Console tab of the chat's right-hand panel) shows
every `app.log` line and trace event as it happens, one readable row each: "Heard: …", "Trying
gpt-4.1-mini", "Voiced sentence 2 · kokoro · first audio 185 ms", "Reply cut off: you spoke over it".
Filter by part of the app, search, pause to read, switch on Problems for warnings and failures only, and
click a row for the raw event. Verbose adds the chatty ones (partial transcripts, state changes). It holds
this run's last few thousand events; the files below keep everything. The wording of each row is
`describe()` in `src/shared/console.ts`: add a case there when you add a trace event.

**By voice:** ask "why did you talk over me?" or "what just happened?". The `what_happened` tool reads this session's trace (the last turn, or the last N seconds), keeps only the turn-taking events, and returns a short timeline plus plain-English notes (why your turn ended, what you cut off, whether you carried on). It is `src/core/tools/diagnostics.ts`; add a field to its `KEEP` table to show more.

## Files

All under `%APPDATA%/Voice Agent/logs/` (Diagnostics view → *Open logs folder*):

| file | what | flood control |
|---|---|---|
| `app.log` | human-readable lines from every process: main, agent core, sidecar stderr (scope `ear`), renderer console errors. Level from `runtime.logLevel`. | rotated at 5 MB × 3; same message ≤3× per 10 s then one `(repeated ×N more in 10s)` line; ≤20 lines/s per scope, excess counted |
| `errors.log` | warn and above only, with stacks | same guard |
| `sessions/<sessionId>.jsonl` | **the session trace**: one JSON object per line, everything needed to reconstruct a turn | ≤50 events of the same kind per second; VAD levels are never written |
| `searxng.log` | SearXNG process output | — |

Set `runtime.logTranscripts` off in Settings → Tuning to replace spoken/typed text in the trace with
its length (for sharing). `VA_TRACE=1 pnpm dev` prints the trace path on quit.

## The trace vocabulary

Every line has `t` (ISO time), `sid` (session), usually `turn`, and `ev`. Prefixes:

| prefix | source | events |
|---|---|---|
| `state` | agent state machine | `{from, to, event}` — every transition (`idle`, `listening`, `user_speaking`, `thinking`, `tool`, `speaking`, `interrupted`) |
| `ear.*` | sidecar events (never `level`) | `speech_start{earT}`, `partial{text}`, `speech_end{reason, silenceMs, turnP, speechMs, checks[{silenceMs,p,heldOnFiller,lastWord,capMs}], afterCut, capMs, segments}`, `segment{text, index}` (older part of a long utterance, turn still open), `final{text, durationMs, asrMs, asrRtf, queuedMs, afterCut, segments}`, `bargein{stage: duck|cut|release, prerollMs}`, `status{stage}`, `ready{loadS}`, `stats{turns, turnChecks, turnCostP50Ms, heldOnFiller, backchannels, cuts, cutsEmptyFinal}`, `error` |
| `turn.*` | agent core | `start{via, text, asrMs, queuedMs, endReason, silenceMs, turnP, model, style, mode, tools, memoryHints…}`, `first_token{ttftMs}`, `first_sentence{ttfsMs}`, `first_audio{ttfaMs, speechEndToAudioMs, ttsFirstMs, ttsFirstByteMs, rendererMs}`, `tool_start{id, name, summary}`, `tool_end{id, name, ok, ms, detail}`, `filler{kind: lead-in|continuation, text}`, `plan_note{note, model}` (the model wrote a note to itself before a tool call, such as "Need to find the notes. Use pc_explore."; it went to the thinking section, not the voice: `src/core/turn/planNote.ts`), `attempt{reason, model}`, `attempt_failed{error, transient}` (`empty reply (N output tokens…)` = the model finished without a word; the next model gets the turn), `workspace_dropped{model}` (Anthropic didn't know ANTHROPIC_WORKSPACE_ID; retried without it), `stall{reason}`, `step_limit`, `notice{text}`, `self_cut_suspect{overlap}`, `dropped{reason}`, `spoken_split{seq, offsetS, durationS}`, `cancel{reason, spokenText, unspokenText, metrics}`, `drain_timeout{waitMs}` (the renderer never reported the audio finished, e.g. audio device error), `end{metrics, fillers, ttsDroppedFrames}`, `error{message}`, `mergeable{reason}` (this transcript looked unfinished; a resume inside the window merges), `continuation{gapMs, reason}` (the user resumed: reply cancelled silently; `reason: still-talking` = they were already talking again when the reply would have started, before the ears knew the agent was busy; `reason: quick-resume` = a transcript that looked finished, but they carried on within `brain.quickResumeMs` of the end of turn and before the reply made a sound; that case writes no `mergeable` line first), `late_bargein{state}` (speech the ears opened as ordinary while a reply was under way: treated as a barge-in, so the reply never talks over the user), `merged{parts, text}` (the joined transcript starts a turn), `segment{index}`, `resume{kind: resume|backchannel|empty, userText, heardChars, remainingChars, count, text}` (an interrupted reply replayed from its cut sentence, no model call; `end{resumed}` closes it) |
| `explore.*` | agent core | the explorer's goal loop (`pc_explore`): `start{goal, tools, maxSteps, budgetMs, model, mayEdit}`, `step{step, call, outcome: ok|refused|error}` (one per tool call it made, e.g. `pc_find "lemon ai" in D:\ → 2 matches`, or a `done not_found turned down` when it tried to give up early), `usage{inputTokens, outputTokens}` (not in the turn's own usage figures), `done{status: done|not_found|refused|unclear|unfinished|error|cancelled, steps, ms, answered, edits, refused, reason?}`. The full record of every action, the agent's own direct `pc_*` calls included, is `logs/pc-actions.jsonl`: `{t, by: assistant|explorer, goal, tool, input, outcome, detail, ms}`. Files as they were before an edit are in `<userData>/pc-edit-backups`. |
| `trigger.*`, `playbook.*`, `playbooks.*` | agent core, main | playbooks ([TRIGGERS.md](TRIGGERS.md)), traced right after the `turn.start` they belong to: `trigger.fired{id, title, by, why, priority}` (`why` names the condition and the numbers it read, e.g. `when chars > tuning.longMessageChars and not fromSplit (chars 1834, tuning.longMessageChars 1200, fromSplit false)`), `trigger.dropped{id, title, reason: disabled|cooldown|session_cap|cap}` (it matched but was held back), `playbook.applied{id, mode, chars}` (its instruction went into the prompt; Verbose). `turn.start.playbooks` lists the ids that fired. From main: `playbooks.loaded{count, enabled, invalid, ids}` at start and whenever a file in `<userData>/playbooks` changes, `playbooks.invalid{id, errors}` for a file that did not parse (it is skipped, not half-loaded), `playbooks.changed{id, action: save|rename|delete|on|off|undo, by: ui|voice}` (from the Playbooks view or the playbook_* tools; every change is also a commit in the folder's own git history, which `undo` reverts), `playbook.draft{ok, id, ms, repaired, errors?}` (playbook_write's drafter: `repaired` = the first draft did not load and one fix round was needed) and `playbook.usage{model, inputTokens, outputTokens}` (not in the turn's own usage). Runbooks (background runs, saved after every step to `<userData>/runbooks/runs/<runId>.json`): `trigger.fired.by` is the event (`turn.user`, `cc.started`, `cc.finished`, `cc.needs_input`, `cc.error`, `cc.idle`, `cc.context`, `cc.compacted`, `schedule`, `app.start`, `clock.tick`; for `schedule` the `why` is `schedule 17:30`; clock ticks themselves are not traced, and a switched-off clock runbook is not reported every minute), `playbook.review{id, ms, checked, fires, agree, misses, falseFires, unsure}` (a trigger review), `playbook.label{id, messageId, label: should|should_not|null}` (the user's mark), `playbook.suggest{id, ok, misses, falseFires}` (a tighter trigger was drafted), `runbook.start{runId, id, title}`, `runbook.step{runId, id, step, kind, outcome: ok|error|refused, ms, note}` (ok steps are Verbose, except waits), `runbook.wait{runId, id, step, expireS}`, `runbook.reply{runId, id, waitedMs}` (the next user message became its reply), `runbook.done{runId, id, status: done|blocked|out_of_budget|cancelled|expired|interrupted, steps, ms, reason}`, `runbook.skipped{id, reason: already_running|too_many}`, `runbook.usage{runId, step, inputTokens, outputTokens}`, `runbook.withheld{tools, jobs}` (on a turn where a runbook starts or gets its reply, the reply is not given the tools the job's steps use, so it cannot do the work twice; Verbose). Jev (only when an enabled playbook needs it, also traced after `turn.start`): `jev.request{questions, ms, inputTokens, costUsd, model, early?}` (`early` = asked when the user stopped talking, on the partial transcript, and reused because the final one said the same thing; the reply did not wait for Jev), one `jev.answer{name, answer, p}` per question (`intent` = the root reading with its confidence; `pb_<id>` = a playbook's own question, `p` = probability of yes), `jev.warm{ms}` (at start, when a playbook needs Jev: the first call of a run pays ~300 ms for the connection), `jev.timeout{ms, questions}` (the reply went ahead without it), `jev.error{kind: http|invalid|network, status, message}`. `trigger.fired.why` names the answer it used, e.g. `when intent == "idea" (intent "idea" at 0.82)`. A user message that fired playbooks carries them as `playbooks: [{id, title, why}]` (the chips under it). |
| `cc.*` | Claude Code sessions (main) | `status{session, status, queued, costUsd}` (every status change: idle, running, needs_input, needs_permission, error, stopped), `needs_input{session, kind: question|permission|plan, summary}`, `finished{session, chars}`, `denied{reason}` (the workspace fence refused a tool call). Unprompted speech shows as `announce.queued{text, queued}` then `turn.announce{text}` in the `turn.*`/agent stream. |
| `follow.*` | follow-through on sessions (main, `core/claude/followup.ts`) | `tracked{session, from: assistant|board|runbook|inbox, issue, askChars, taskChars}` (a job was handed over), `model{model, ms, inputTokens, outputTokens}` (the reviewing call), `review{session, verdict: done|continued|suggested|needs_you|unchecked, steps, issue, ms, headline, error?}` (a finished run was checked; `unchecked` = the reviewer failed and the plain announcement was used), `act{session, action: send|reply}` (the user dealt with a report) |
| `linear.*` | board (main) | `sent{issue, session, queued, chars}` (a card handed to a session), `tidy{looked, moves, sure, ms}` (moves proposed), `tidy_applied{applied, failed}` |
| `settings.migrated` | main | `{migrated: [{group, key, from, to}]}` — superseded tuning defaults replaced at launch (see docs/TUNING.md "Changing a default") |
| `tts.warm` | agent | `{turnId, ms}` — the Edge socket pre-opened at turn start (only logged when it had to reconnect or succeeded) |
| `tts.route` | main | `{reason, full, tested, url, firstMs, directMs, changed, ms}` — the automatic Edge route re-checked (launch, slow, trouble, manual); `url` is host:port or direct |
| `tts.kokoro_state` | main | `{state, error?}` — Kokoro loading, ready, failed or off (drives the voice status chip) |
| `tts.sentence` | speaker | `{seq, kind, chars, ms, firstByteMs, attempts, outcome: ok|skip|fallback, engine}` |
| `playback.*` | renderer via agent | `started{seq, kind}`, `finished{seq}`, `drained{chunks}` |
| `sidecar.*` | process supervisor | `spawn`, `connected{port, retries}`, `buffer_flushed{frames, ms}`, `ws_close{code, processAlive, stale?}` (`stale` = a socket the app had already replaced; ignored), `heartbeat_lost{missed, reason?}`, `suspect_hang{reason: gpu_oom}` (the ears printed a CUDA out-of-memory error: pinged at once, restarted if no pong in 4 s; restarts end the whole process tree, since a venv python.exe is only a launcher), `restart{delayMs, reason?}` (`asr_broken` = the ears reloaded the speech model, kept failing, and exited with code 4), `idle_shutdown`, `exit{code}`, `handler_error{event}` (an exception inside the app's handler for a sidecar event, logged with its stack in errors.log) |
| `perf.*` | main | `stall{proc: main, ms}` (the main event loop was blocked over 250 ms), `unresponsive{proc: renderer}` / `responsive` (Electron's "window not responding"), `tick{mainLagMaxMs, mainLagP99Ms, procs[{type, pid, cpu, memMB}]}` every 5 s with `VA_PERF=1`, which also saves a CPU profile of each main freeze of 1 s or more to `logs/perf/`. Renderer stalls are `renderer:perf renderer stalled N ms` lines in app.log. `sidecar.pid{pid}` follows `sidecar.spawn`. See "Whole-PC freezes" below. |
| `app.crash` | main process | `{kind: uncaughtException|unhandledRejection, message, stack}` — the app keeps running; the user gets one toast |
| `session.*` | | `start`, `select`, `summary{turns, latency{p50,p95}…}` |
| `settings.changed` | | `{changed: {'endpoint.prerollMs': 1000, …}}` |
| `ui.toast` | | what the user was shown |
| `trace.dropped` | | the trace's own ceiling fired |

## Reading a voice turn

A healthy voice turn looks like this (relative times from Diagnostics → Last turn):

```
+0       ear.speech_start
+…       ear.partial            text="what's the weather"
+1410    ear.speech_end         reason=done silenceMs=270 turnP=0.94 checks=[{silenceMs:270,p:0.94,…}]
+1500    ear.final              text="what's the weather like" asrMs=88
+1502    turn.start             via=voice model=… memoryHints=2
+1503    state                  from=user_speaking to=thinking
+1890    turn.first_token       ttftMs=388
+1950    turn.tool_start        name=web_search
+1955    turn.filler            kind=lead-in text="Let me check that."
+2100    tts.sentence           seq=0 kind=filler ms=140 firstByteMs=95
+2180    playback.started       seq=0 kind=filler
+3400    turn.tool_end          ok=true ms=1450
+3900    turn.first_sentence    ttfsMs=2398
+4100    turn.first_audio       speechEndToAudioMs=2690 ttsFirstMs=170
+…       playback.finished / drained
+7200    turn.end               metrics={…}
```

The number that matters is `speechEndToAudioMs` on `turn.first_audio`: it is `silenceMs` (how long
the ears waited) + `asrMs` + `ttftMs` + time to the first sentence + `ttsFirstMs` + `rendererMs`
(the chunk leaving main → the renderer starting it: IPC, MP3 decode, scheduling; normally 20–60 ms).
Each of those has a knob in `docs/TUNING.md`.

**"The text is all there but the voice starts seconds later."** `rendererMs` is large (it reached
3 s after 90 minutes of chat before the transcript was windowed and streaming updates were batched):
the renderer main thread is too busy to run the audio callbacks. `app.log` also has
`renderer:playback: seq 0 scheduled N ms after it arrived`. Check what else is loading the window
(DevTools, a huge tool result, an extension) and `uiFlushMs`.

**"It kept talking over me."** Find your `ear.speech_start` (or the first `ear.partial`) and the
`ear.bargein stage=cut` before it: with `bargeInInstant` the cut lands ~100 ms after your first
voiced frame and `turn.cancel{reason: barge-in}` follows within a few ms, and there is no `duck`
stage at all. A `duck` means the staged mode is on; a cut that comes late means `bargeInThreshold`
is above what your mic delivers (`ear.level` is not traced, but the partial's `earT` vs the cut's
timestamp show the delay).

**"I said 'go on' and it started over / asked the model."** Look for `turn.resume` after your
utterance. Missing → the window had closed (`resumeWindowMs` from `interruptedAt`), the transcript had
a `?` or extra words (`turn.start` shows what the model got), or the phrase is not in
`resumePhrases`. Present with `kind=backchannel` when you meant a new turn → remove the word from
`backchannelWords` or turn `resumeOnBackchannel` off.

## Tokens and cost

Every reply records what it spent, and the console adds it up (the strip above the rows; click it for the
split by model, by tool and by Claude Code session, a bar per reply with what its prompt was made of, and cost per day from the kept session logs).

- `turn.context` (start of a reply): the size of the prompt about to be sent, split into `stableChars`
  (rules and tool guidance, cached), `liveChars` (clock, memory, what Claude Code is doing),
  `historyChars` (the conversation), the number of `tools` and `toolTokens` (their definitions: about 270 tokens each plus 330 once, measured; often the biggest part of the prompt). Four characters is about a token. The console strip shows the total across replies, which grows by about one prompt per reply; the per-reply figure next to it is the one to watch.
  It also carries the finer split the console's "What was sent" breakdown uses (hover a reply's bar): `sections` (each labelled block of the system prompt: persona and style, tool rules, Linear rules, memory, Claude Code sessions, ...), `toolGroups` (tool definitions by family, `linear`, `pc`, `MCP <server>`, with their description and schema size; the measured tool total is shared between them by that size) and `historyToolChars` (the part of the resent conversation that is tool calls and results).
- `turn.usage` (one per model call; Verbose in the console): `inputTokens` (whole prompt),
  `cacheReadTokens`, `cacheWriteTokens`, `outputTokens`, `reasoningTokens`, `costUsd`. A reply that calls
  a tool makes two model calls, so its input is roughly double.
- `turn.tool_end` carries `resultChars`: what the tool's result adds to the next prompt.
- `turn.end` / `turn.cancel` `metrics` hold the totals for the reply, `costUsd` included.
- `cc.status` carries a Claude Code session's `tokensIn`, `tokensOut` and `costUsd` so far.
- `cc.context{session, percent, tokens, max}` when a session's context passes another tenth of its window, `cc.compacted{session, how: auto|manual, before, after}` when its conversation was compacted, `cc.error{session, error}` when a run fails.

Prices live in `src/shared/pricing.ts` (list prices per million tokens). A model without an entry shows
"no price" rather than a guess. `cacheReadTokens` near zero on every reply means the cached part of the
prompt is changing between turns: compare `stableChars` across `turn.context` rows.

## Three complaints

**"I said hello and nothing happened."** Look for the last `ear.*` events.
- No `ear.speech_start` at all → the mic never reached the ears. Check `sidecar.spawn`/`ready` and
  `sidecar.buffer_flushed` (frames captured while loading are replayed). `app.log` scope
  `renderer:capture` shows the device that was opened.
- `speech_start` but no `speech_end` → the turn never closed: `minSpeechMs` not reached (blip) or
  `maxSilenceMs` not reached yet. See the `checks[]` on the next `speech_end`.
- `ear.final` with empty `text` → `turn.dropped reason=empty-transcript`; the ASR heard nothing usable.
- A tool pill that never finished, or "I'll send it" with nothing sent → `turn.length_limit`: the reply reached
  `maxTokens + reserveTokens` while writing a tool input (`cutTools`). The AI SDK drops that call and the results of
  the calls before it, so the runner asks once more for the lost call; `retry: true` means the second try was cut too.
- The voice read out a plan ("need to find the notes, use pc explore") → it should not any more: such notes show as
  `turn.plan_note`. One that got through is worth a case in `lab/eval/cases.ts` and a pattern in `planNote.ts`.
- A session finished and nothing followed → look for `follow.review` after its `cc.finished`. None: the job was never
  tracked (typed into the session directly, or follow-through is Off), so there is only the plain announcement.
  `verdict: suggested` with steps at the limit: `sessions.followMaxSteps` was reached; the step is in the Inbox.
  `verdict: unchecked`: the reviewing model failed or timed out (`error`, `sessions.reviewTimeoutMs`).
- `turn.start` but no `turn.first_token` → the model: look for `turn.attempt_failed`, `turn.stall`
  or `turn.error`. `attempt{reason: fallback}` means the primary was down.

**"It cut me off while I was thinking."** On the `ear.speech_end`: `reason=timeout` and `capMs`
tells you which cap fired (1500 = the model was unsure, 3000 = it said "not done" but you paused longer
than `maxSilenceLowMs`). Then look for `turn.mergeable` → `turn.continuation` → `turn.merged` on the
next turn: if they are there, the app joined your fragment with what you said next and only the merged
text got a reply.

**"It cut me off."** On the `ear.speech_end` that ended the turn, read `checks[]`:
- last `p` between `turnThreshold` and `turnHighThreshold` with `heldOnFiller=false` → the tiers
  worked as designed but the score was borderline: raise `turnThreshold` a notch.
- `p ≥ 0.9` → the model was confident; you probably paused. Raise `turnHighThreshold` or lengthen
  `minSilenceMs`.
- `reason=timeout` → not a cut; the hard cap fired.

**"It talked over me / interrupted itself."** Look at `ear.bargein`:
- `duck` then `release` → correct handling of a backchannel ("mhm"); nothing to fix.
- `cut` followed by `turn.self_cut_suspect` → the agent heard its own speaker output (empty transcript
  or high word overlap with what it was saying). `ear.stats.cutsEmptyFinal` counts these. Raise
  `bargeInThreshold`; with speakers on, headphones or a lower speaker volume are the real fix (the app relies on Chromium's echo cancellation and counts self-cut suspects in Diagnostics).
- `cut` with a real transcript → a genuine interruption; check `turn.cancel` shows `spokenText` /
  `unspokenText` split sensibly, and that the next `turn.start` follows.

**"It stopped understanding me / every transcript came back empty."** `ear.error` lines with
`decode failed: … CUBLAS failure` or `Failed to allocate memory` mean the GPU ran out of memory
(another app took the VRAM; `ear.stats.gpuMiB` shows the trend). After `asrFailureLimit` failures
the ears reload the model (`error: speech recognition was reloaded…`), and if that does not help they
exit with code 4 (`sidecar.exit{code:4}` → `sidecar.restart{reason:'asr_broken'}`) and the app shows a
toast. If the restart loops, free the GPU or switch STT to CPU in Settings.

**"It answered in the transcript but I heard nothing."** `tts.sentence` lines exist but no
`playback.started` follows, and `turn.drain_timeout` closes the turn → the renderer could not play:
`app.log` shows `renderer: The AudioContext encountered an error from the audio device`. Usually another
app (or a second copy of this one) holds the output device, or the selected output device is gone.

**"It goes quiet during searches."** Between `turn.tool_start` and `turn.tool_end` there should be a
`turn.filler kind=lead-in` and, past `speech.fillerAfterMs`, `kind=continuation`. If there is none,
fillers are off in Behaviour or `fillerMinGapMs` suppressed the lead-in.

## Whole-PC freezes

"The mouse sticks for a couple of frames while voice is on." One app's UI thread cannot freeze the whole
machine; GPU memory, RAM, the disk or a driver can. Run the freeze logger
([scripts/freezelog/README.md](../scripts/freezelog/README.md)): `scripts\freezelog\start.ps1`, reproduce,
`scripts\freezelog\stop.ps1`, then read `.freezelog\<time>\report.md`. It lines each stall (a desktop frame
gap of 50 ms or more, a late timer, a late sample) up with VRAM, RAM, paging, disk, per-process GPU use, the
app's own trace and Windows' driver/hardware events.

- `ear.stats.gpuMiB` is the whole card's VRAM in use. If it climbs turn after turn to the card's size, the ears'
  GPU memory pool is growing (the report's `ear[vram=…]` column shows the ears' own share). Seen 2026-11-29:
  ONNX Runtime's CUDA provider keeps GPU memory per calling thread, and every partial ran on a fresh thread,
  so the ears grew ~1 GB every few turns to 20 GB and the full card made the desktop stutter. `OneThread` in
  `sidecar/ear/asr.py` now runs every decode on one thread; anything new that calls the model must go through it.
- The app's main process at ~100% of a core while the CPU profile says `(idle)`: the work is in Chromium's C++.
  The guard's native stacks (`stacks-main-*.txt`) name it. Seen 2026-11-29 after a Claude Code session finished:
  `NotifyWinEvent <- BrowserAccessibilityManagerWin::FireWinAccessibilityEvent <- SendLocationChangeEvents`. Once
  any program listens through UI Automation, Chromium sends a Windows-wide event per element that moves, and
  Windows makes every listener take it, so the whole desktop stutters. Accessibility is now off unless
  `VA_ACCESSIBILITY=1`; `perf.accessibility` only reports Chromium's *complete* mode, so it said `false` throughout.
- `renderer:playback seq N scheduled … ms after it arrived` now says why: `queued behind the Windows voice`
  (it waited while the fallback voice spoke, e.g. while Kokoro loaded), `decoding was slow`, or `the UI thread is
  busy`. Only the last one is a starved renderer.

## Turn-taking analysis and the tuning advisor

The Diagnostics view's **Turn-taking analysis** section is `analyzeSession()` (`src/core/diagnostics.ts`)
run over the current session's trace: turn ends by Smart Turn vs hard cap (and which cap), the score
histogram at the end, the last word at each timeout, fragments/continuations/merges, cancels, barge-in
stages, self-cut suspects, and the trouble counters (drops, stalls, fallbacks, ASR failures, crashes,
VRAM). The same numbers are in the **Copy diagnostics** report, so a bug report carries them.

**Suggest tuning** sends the parameter catalogue (every tunable with its doc, range and current value)
plus that analysis to the current chat model and asks for at most six single-parameter changes with a
reason each. Nothing changes until you press Apply; values are clamped to the parameter's range and no-op
suggestions are dropped (`parseSuggestions`). The run is traced as `tuning.suggested{model, suggestions}`
and the applied change as the usual `settings.changed`. Rough rules the advisor follows: hard-cap ends
with a low score → `maxSilenceLowMs` / `turnLowThreshold`; normal-cap ends with a mid score →
`maxSilenceMs` / `turnThreshold`; done-at-first-check plus continuations → filler words / hold; self-cut
suspects → `bargeInThreshold`; slow speech end → audio → `firstMinWords` / `maxTokens`.

## Scripted reproduction

```powershell
$env:VA_WAV = 'utterance.wav'; $env:VA_WAV2 = 'bargein.wav'; $env:VA_TRACE = '1'; pnpm dev
```

starts the ears (no need for listen-on-launch), replays a 16 kHz mono wav through them, injects a second one while the agent speaks, and prints
the trace path on quit. Expect, in order: `ear.speech_end` with `checks`, `turn.start`,
`turn.first_audio` with `speechEndToAudioMs`, `ear.bargein stage=cut`, `turn.cancel` with
`spokenText`/`unspokenText`, `turn.spoken_split`, a second `turn.start` whose model history carries
the interruption note, and `ear.stats`. No `ear.level` lines should exist in the file.
