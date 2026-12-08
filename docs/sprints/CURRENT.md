# Sprint 23 — The web keeps up with you: a gate drawn at once, a grid where you left it, a page change you can see

**Status: ACTIVE — opened 2026-12-08.** Scope chosen by Javear at "start sprint": the gate-delay fix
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
| **1** | **A question drawn whole when it arrives** — `useRunThread` reads again at once when its newest message is a question it has not read from `/gates` and the run was read before it waited. A test replays run 1143's order through the real hook's read logic |
| **2** | **Novia's page change drawn in her gate** (backlog, decision AP) — on the web, her `propose_page_change` gate draws the proposed page — its panels laid out as they would be, the changed ones marked — with or in place of the lines; Slack keeps the text (`pageChangeLines`). Design and mock-up before code |
| **3** | **Back from a document to the same place in the grid** (backlog, Javear 2026-12-06) — the grid's read so far (its pages, the viewer's sort and filter) and its scroll held by the panel while the document is open; on going back the opened row is brought into view and marked. A table's record drawer is unaffected. Mock-up before code |

## Acceptance Criteria

| # | Status | Criterion | Scope | Threshold |
|---|---|---|---|---|
| **AC1** | ⬜ | The designs and mock-ups for items 2 and 3 approved by Javear before either is built; each mock-up names what the platform controls | 2, 3 | Javear's approval |
| **AC2** | ⬜ | Javear starts `process_receipt` on the web; its first gate's receipt box and payment method are drawn with its text, without a wait | 1 | Shown live; the web API's request times read back for the run |
| **AC3** | ⬜ | A thread that reads the run before it waits, and its question after, reads `/gates` at once | 1 | Tested through the real read logic in run 1143's order |
| **AC4** | ⬜ | On the web Javear asks Novia to change a page; her gate draws the proposed page with the changed panels marked; in Slack the gate is the text as before | 2 | Shown live, web and Slack |
| **AC5** | ⬜ | Javear opens a row's document from a scrolled, sorted or filtered entity grid and goes back; the grid stands where it was, the row he opened in view and marked | 3 | Shown live, desktop and iPhone; a test on a live entity read |
| **AC6** | ⬜ | Spec before code for every contract change, its own commit; every view test fed a live capture; every commit that changes data the tests read runs the suite first | all | Review as each lands, and tests |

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

## Session notes

**Session 1 — 2026-12-08.** Database size checked (122 MB; 18.2 GB free on `sysrdsevomind`); no
cleanup needed for space. The gate delay traced to the thread's read order (above). Sprint opened.
