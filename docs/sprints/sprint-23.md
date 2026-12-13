# Sprint 23 — The web keeps up with you: a gate drawn at once, a grid where you left it, a long list paged by the surfaces

**Status: CLOSED — 2026-12-08 to 2026-12-13, four sessions.** Scope chosen by Javear at "start sprint": the gate-delay fix
found at session open (2026-12-08), Novia's page change drawn in her gate (Sprint 22 decision AP),
and back from a document to the same place in the grid. The prior sprint's retro is
`docs/sprints/sprint-22.md`.

**Branch:** `sprint/23-web-flow`

---

## Sprint Goal

**On the web, nothing makes Javear wait or lose his place.** A question a run waits at is drawn whole
as soon as it arrives. Going back from a record's document lands on the row he opened, where it was.
And Novia's proposed page change is drawn as the page it would make, so he approves what he sees.

---

## Found at scoping — the gate drawn late (2026-12-08)

On the web, `process_receipt`'s first gate drew its instruction text, then *Working…*, and only
seconds later the receipt box and the payment method drop-down. Run 1143 (2026-12-07, web API
logs): the thread read the run at 15:26:43.213 while it was still `running`; PROC set
`awaiting_human_gate` and then wrote the gate message at 43.297; the thread read its messages at
43.716 and got the message. With the run read as running, it did not ask `GET /gates/{runId}` for
the question, so `ThreadView` drew the message's text alone. The form came with the next read
(51.8 → 52.98), about 9 s later.

**Fault domain: Execution** (web client, `useRunThread` in `src/ui/web/app/runs/RunThread.jsx`).
PROC's order — status, then message — is right. The thread's order (run, then messages) is kept so a
finished run never stops reading before its last message. The fix: when the newest message is a
question the thread has not read from `/gates`, read again at once, not after the poll delay.

## Scope

| # | Item |
|---|---|
| **1** | **A question drawn whole when it arrives** — `useRunThread` reads again at once when its newest message is a question it has not read from `/gates` and the run was read before it waited. A test replays run 1143's order through the real hook's read logic. ✅ DONE 2026-12-13: the read moved into `readThread` (`runs.mjs`), which the hook calls; `questionBeforeWait` decides the read-again, for a question new to that read only, so it happens once. Built, tests pass; web app deployed 2026-12-13 (`app-R2ZPWV7A.js`); AC2 shown live 2026-12-13, run 1162: the gate message written at 09:15:22.107, the web API's calls ending at 22.134, 22.602, 23.212, 23.766 and 24.266, then none until Javear answered at 35.3; 24.3 + 15 s would be 39.3, so the thread was at the waiting pace and held the question from about 2.2 s after it was written (run 1143: about 9 s). Javear: the fields loaded faster. The web API logs no paths, so these are its invocation times |
| **2** | ~~**Novia's page change drawn in her gate** (backlog, decision AP) — on the web, her `propose_page_change` gate draws the proposed page — its panels laid out as they would be, the changed ones marked — with or in place of the lines; Slack keeps the text (`pageChangeLines`). Design and mock-up before code~~ **Dropped 2026-12-13 (Javear): overkill — the household confirms the page after Novia makes the change.** Removed from the backlog too |
| **3** | **Back from a document to the same place in the grid** (backlog, Javear 2026-12-06) — the grid's read so far (its pages, the viewer's sort and filter) and its scroll held by the panel while the document is open; on going back the opened row is brought into view and marked. A table's record drawer is unaffected. Mock-up before code ✅ BUILT 2026-12-13 at Javear's minimum: the scroll restored and the opened row brought into view and marked (`scrollToShow`, `RecordsPanel.jsx`); an entity panel's read always carries `id`, without which a panel naming its columns (the Inventory page's) opened its row in the drawer, not the document (Execution). The browser's Back, a saved row read again and the document's record picker left as they are. Web app deployed 2026-12-13 (`app-PAYP2ERR.js`); live check (AC5) next **✅ DONE 2026-12-13** — confirmed live by Javear (AC5) |
| **4** | **Ceilings belong to the renderer — paging leaves the workflow** (added 2026-12-08, Javear; `arch-web-app.md` §5.4, approved 2026-10-31, never built). The web draws a gate's whole set; **Slack pages the gate itself** (*‹ Prev* / *Next ›*, each page redrawn from `GET /proc/gates/{runId}`); L1's gate-size check stops applying to lists and gridded forms (Validation, `simulation-engine.mjs`); the `human_gate` contract says a workflow never pages (Instruction). §5.4 does not yet cover a `multi_select` field past Slack's 100 choices (`review_inventory` step 3, 216 items) — decided in the design before code. Then Javear asks Novia to remove `review_inventory`'s pager (v15 steps 2–4: the 50-item slice, Previous/Next, the cross-page selection) — Generation, hers. `manage_expenses` (v11) does not page (a vestigial `page_offset` only) **✅ DONE 2026-12-13 — pick-several built and deployed** (option A, queue): Slack pages a `multi_select` past 100 choices, 50 a page, the picks named above the box and held by `/proc` as the gate's draft (`page_gate` → `GATE_PAGE`); `resumeGate` puts the draft and the last page together (`withPage`); the web shows the picks above a list past 10; L1 and the `human_gate` contract drop the pick-several cap. What the picks are *for* — merge, delete, aggregate — stays the workflow's, in its own buttons. **Single-pick lists built 2026-12-13** (Javear: "single-pick records as well"): Slack pages a `list_selection` table past 8,000 characters itself, on the same `page_gate` / `GATE_PAGE`, holding nothing; the contract says a workflow never pages either. The gridded form's row modal not built |

## Acceptance Criteria

| # | Status | Criterion | Scope | Threshold |
|---|---|---|---|---|
| **AC1** | ✅ item 3 approved 2026-12-13 at its minimum, scroll restored and the opened row marked (`arch-web-app.md` §6.2.3, `grid-back-to-row-v0.17.html`); item 4 approved 2026-12-13 with Javear's notes — Slack pages a long pick-several field itself and keeps the picks across pages, the web lists it whole with the picks above the list, and the renderers read nothing of any workflow: any long `multi_select`, by the renderers' own constants (`arch-web-app.md` §5.4, `gate-long-pick-v0.17.html`, https://claude.ai/artifact/C8QuEdCNCDACeFiMLykonB) | The designs and mock-ups for items 3 and 4 (item 2 dropped) approved by Javear before any is built; each mock-up names what the platform controls | 3, 4 | Javear's approval |
| **AC2** | ✅ | Javear starts `process_receipt` on the web; its first gate's receipt box and payment method are drawn with its text, without a wait | 1 | Shown live; the web API's request times read back for the run |
| **AC3** | ✅ | A thread that reads the run before it waits, and its question after, reads `/gates` at once | 1 | Tested through the real read logic in run 1143's order |
| ~~**AC4**~~ | ~~⬜~~ | ~~On the web Javear asks Novia to change a page; her gate draws the proposed page with the changed panels marked; in Slack the gate is the text as before~~ — withdrawn 2026-12-13, item 2 dropped | 2 | — |
| **AC5** | ✅ confirmed live by Javear 2026-12-13 | Javear opens a row's document from a scrolled, sorted or filtered entity grid and goes back; the grid stands where it was, the row he opened in view and marked | 3 | Shown live, desktop and iPhone; a test on a live entity read |
| **AC7** | ✅ confirmed live in Slack by Javear 2026-12-13; built and tested on `review_inventory`'s live gate (PGC_UiMessage 1168) given all 173 Regular items, through the real `callback.mjs`, `interactive.mjs`, `withPage` and `heldValues` (`gate-paging.test.mjs`); a single-pick list on live list gate PGC_UiMessage 553 and all 215 inventory rows, every row reached across its pages; deployed 2026-12-13 | In Slack, a gate longer than Slack's ceiling is paged by Slack itself, its answer the one an unpaged gate sends; a whole-set gate passes L1 | 4 | Shown live in Slack; tests through the real `callback.mjs`/`interactive.mjs` on a live gate capture |
| **AC8** | ✅ accepted by Javear 2026-12-13 on Wren's read-back of v16 and his live Slack run for AC7: pager removed by Novia 2026-12-13 (session 1466): v16 read back — one `multi_select` of the whole filtered set, steps 5a/5b/5d gone, no paging key left, L1+L2 pass, her sandbox run 1163 through every path; her review of the contract's older passages applied (22c13ec). | `review_inventory`, its pager removed by Novia at Javear's request, shows every item on the web in one scrolling list with no page buttons, and is paged by Slack in Slack | 4 | Shown live on web and Slack; the new version read back |
| **AC6** | ✅ met 2026-12-13 by review — every contract change specced in its own commit before its code; every view test fed a live capture. One miss for the retro: 9502da6 committed with a failing conformance test (a `grep | head &&` chain), restored in d0994db, the gating rule since in memory | Spec before code for every contract change, its own commit; every view test fed a live capture; every commit that changes data the tests read runs the suite first | all | Review as each lands, and tests |

## Retro lessons to apply (sprint-22)

- **Every commit that changes data the tests read runs the suite first** — `household/*.json` pulls
  included (`node --test … && git commit`).
- **A decision's wording names its surface** — which client is told, on which path — so an AC
  cannot read wider than the design.
- **A mock-up names what the platform controls** (a native tooltip, a select's list, a phone's
  keyboard) and whether it can be styled, before the review.

## Out of scope

| Item | Why |
|---|---|
| Novia's storage report and purge of old runs and transcripts | Not chosen; 122 MB of 20 GB on 2026-12-08 (backlog) |
| *Ask Novia about this*; `chart`/`metric` panels | Not chosen |
| Novia setting the edit policy, display and stamps; a person's view presets | Not chosen (backlog) |
| An open web tab told of a page written from Slack | Judged not worth fixing (Sprint 22, AC3) |
| *Continue in a new session* — the harness offers a fresh session when Novia's turns grow long, and writes the handoff | Designed 2026-12-13 from sessions 1467 and 1468; to the backlog at Javear's request (`backlog.md` §2.5) |

## Session notes

**Session 1 — 2026-12-08.** Database size checked (122 MB; 18.2 GB free on `sysrdsevomind`); no
cleanup needed for space. The gate delay traced to the thread's read order (above). Sprint opened.
Item 4 added: §5.4 found designed and approved but unbuilt; only `review_inventory` pages.

**Session 2 — 2026-12-10.** No sprint work; docs for Javear's AI interest group presentation, each
merged straight to `main` on his instruction and merged back here. README rewritten: who benefits,
Slack and the website (PC and phone), troubleshooting tools (replay, `/explain`, sandbox tests),
running costs ($22–$50/month today, goal under $15, multi-tenant $10), roadmap (domain creation into
the agent; an MCP server for Home Assistant, Matter, ONVIF and S3). The left/right-brain wording
retired from `CLAUDE.md`, the arch and design docs and the backlog; code comments backlogged (Low);
seeds left until `create_domain` moves into the agent. `arch-replay.md` status: built.

**Session 3 — 2026-12-10.** No sprint work. Bitdefender flagged `overbridgenet.com/jsv8/offer` on
opening the web app. Repo, git history, `node_modules`, the build, the S3 bucket, every file
CloudFront serves and every row in `evo_mind` searched: clean. The request came from
`easypoller.com/s/…/base.min.js`, which the site never loads. The cause was the browser extension
Foxified, which Javear removed; the site runs clean.

**Session 4 — 2026-12-13.** Backlog §2.3 (files and OCR) and §2.4 (OVHcloud, open-weight models)
added from Javear's AI interest group presentation. Item 1 built and shown live (AC2). Item 2
dropped. Item 3 built at Javear's minimum and confirmed live (AC5). Item 4 designed, approved with
Javear's notes (any long pick-several list; no workflow attribute in the experience layer), and
built for pick-several fields and, at his request, single-pick lists, on the workflow queue
(option A: `page_gate`, `GATE_PAGE`); confirmed live in Slack (AC7). Novia removed
`review_inventory`'s pager (session 1466, v16) and reviewed the contract; her three corrections and a
fourth applied. `propose_workflow_fix` takes a `description` (her change tool could not keep one
true); she used it the same day on `process_receipt`. Session 1467 (Electrolytes at 0): her
diagnosis, the stock fixed, and a restock/price redesign of `process_receipt` built in her sandbox
over two sessions and live as v28 after a replay test (session 1468). From 1467: a continue gate
after a cut-off says so (`cut_off`); a constraint is probed in the sandbox (`sop_schema_change`).
*Continue in a new session* designed from 1467/1468's token counts and backlogged (§2.5).

## Outcome

**All ACs met or withdrawn** — AC2, AC5 and AC7 shown live by Javear; AC8 accepted on the read-back
of `review_inventory` v16 and the live Slack run; AC3 by tests through the real read logic; AC1 and
AC6 by review; AC4 withdrawn with item 2. Items 1, 3 and 4 done and deployed (`sam deploy`,
`deploy-web.mjs`, `PGC_StepType` and `PGC_SystemContext` upserted and read back). 2432 → 2460 unit
tests.

A question a run waits at is drawn whole when it arrives. Back from a document, the grid stands
where it was with the opened row marked. A long list is the surfaces' to page, never the
workflow's: Slack pages a pick-several field past 100 choices (50 a page, the picks named above the
box and held by `/proc` as the gate's draft) and a single-pick list past 8,000 characters; the web
lists a long pick-several field whole with its picks above it. `review_inventory` gives one field
every item. Out of the goal but in the sessions: Novia's description on a workflow fix, the
cut-off continue gate, the sandbox probe, and `process_receipt` v28 (hers).

## Retro

**What worked**
- **Javear's notes reshaped item 4 before code.** "Any long multi-select list", "no evolving
  artifact attribute in the experience layer" and "what to do with the picks is the workflow's" set
  the renderers' constants and kept every workflow word out of `callback.mjs`, `interactive.mjs`
  and the web's `gates/`; single-pick lists came later on the same path at no design cost.
- **Tests on live captures through the real functions** — `review_inventory`'s gate given every
  item, a live list gate and every inventory row — exercised paging back and forth, unticking and
  answering before any deploy; AC7 passed live first time.
- **Novia's review of the contract** found three passages that still taught workflow paging; the
  harness was extended so she could keep a description true, and she used it the same day.
- **A fresh session with a written handoff** finished in six minutes what the long one had slowed on.

**What didn't**
- **A failing test committed** — 9502da6 chained `grep | head &&` between the tests and the commit,
  so the pipe's exit status, not the tests', gated it; and the contract change landed apart from the
  renderer its conformance test reads. Restored in d0994db; the rule is in memory.
- **A diagnosis stated before the live data was read** — session 1467's "loop" was two recovered
  cut-offs; the carry-over already worked, and the follow-up suggested to Javear rested on the wrong
  reading. Corrected openly once the gates and entries were read; the fix narrowed to what the data
  showed.
- **An SOP that probed a household table** — `sop_schema_change` told Novia to insert an invalid row
  into the real table to prove a CHECK; the case the probe exists to catch is the case that writes
  the row. Found only by reading her session.

**Retro lessons to apply (sprint-24)**
- **Gate a commit on the test command itself** — `node --test … > log && grep -q "^# fail 0" log &&
  git commit`; never a pipe between the tests and `&&`. A contract read by a conformance test lands
  in the same commit as its code.
- **Read the session's entries, gates and logs before naming a cause** in Novia's behaviour — and
  before suggesting what the person should tell her.
- **Any instruction that tests by writing names where it writes** — the sandbox, never a household
  table.
