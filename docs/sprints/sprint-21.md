# Sprint 21 — The page editor

**Status: CLOSED — 2026-12-01 to 2026-12-05, three sessions.** Goal chosen by Javear at "start sprint" from the Sprint 20
candidates. The prior sprint's retro is `docs/sprints/sprint-20.md`.

**Branch:** `sprint/21-page-editor`

---

## Sprint Goal

**The household builds its own pages on the web.** Javear makes a new page, adds panels to it — a
domain's records, its workflows, a Novia topic, a workflow's report — and changes the pages he has:
retitled, reordered, resized, a panel removed, a page deleted. Each save is a new version, checked
by the same contract `upsert-page.mjs` applies, and nothing is written from a page that fails it.
`household/pages.json` is no longer where pages are made.

---

## Decided at scoping

| Question | Decision |
|---|---|
| **AH — where a page lives** (Javear, 2026-12-01) | `PGC_Page` is the source of truth. A new `dev_scripts/pull-page.mjs` writes the live pages back to `household/pages.json` as a committed record, as `pull-prompt.mjs` does for prompts; `upsert-page.mjs` refuses to write over a version newer than the one the file was pulled from |
| **AI — Novia's `propose_page_change`** (Javear, 2026-12-01) | A later sprint. This sprint builds the person's editor and the page write; her tool will reuse the same write and check |
| **AJ — how a page is edited** (Javear, 2026-12-01) | Live, in place: *Edit page* turns the page into its own editor — every panel still drawing its data, with ↑ ↓, a width, ✎ settings and ✕ in its header, *+ Add panel* at the end, the title editable, the page moved in the menu. Every change held in the browser until **Save**, one new version; **Discard** drops them. *+ New page* opens an empty page already in edit mode, written only at its first Save |
| **AK — a records panel's ✎** (Javear, 2026-12-01) | Title, width, the view it opens on, which columns show and in what order (from the source's schema), and *Keep the grid's sort and filter* — the viewer's column-menu choice (Sprint 20 item 10) becomes the panel's own. Labels and formats stay the registry's (`display.json`); a panel's existing column overrides are kept |
| **AL — deleting a page** (Javear, 2026-12-01) | Every version of the page is removed; no history kept, nothing to restore, no schema change. Home cannot be deleted |
| **AM — *Copy to a new page*** (Javear, 2026-12-01) | In this sprint: a domain page's panels become an unsaved new page, opened in edit mode, written at Save (`arch-web-app.md` §4.4) |

## Scope

| # | Item |
|---|---|
| **1** | ✅ DONE **The editor's spec and mock-up**: `arch-web-app.md` §4.2 settled for building — *+ New page*, *Edit page*, *+ Add panel* (what each kind asks, in what order, which choices come from which read), reorder with up and down, width, a panel's title, remove, delete a page, the page's title and menu position; what an editor reads to offer sources, entities, workflows and domains; a mock-up with the review. Approved before code |
| **2** | ✅ DONE **The page write, spec first** (`openapi.yaml`, own commit): `PUT /pages/{pageKey}` (create or new version, `baseVersion` → `409` when the page moved, `422` naming every problem from `pageProblems`, `created_by 'user'`), `DELETE /pages/{pageKey}` (never Home; what a delete leaves in a versioned table settled at the spec). PROC checks against the live registry — the registry read moved out of `upsert-page.mjs` into PROC so script and route share it; `WEB_ROUTES` gains both |
| **3** | ✅ DONE — **The editor on the web**: *Edit page* on every page and *+ New page* in the Pages menu, per item 1; a refusal shown against the panel it names, a conflict offering the page read again; desktop and phone; *Copy to a new page* on a domain page (AM). **Fixed 2026-12-01 (session 2):** *+ Add panel* → *A domain's records* → a domain went to a black screen (Javear's iPhone; every device) — the draw after the choice comes before the read begins and drew `null.map`; error boundaries added for the editor's sheets, the page body and the site |
| **4** | ✅ DONE **The file follows the database** (AH): `dev_scripts/pull-page.mjs`; `upsert-page.mjs` refuses a page whose live version is newer than the file's; `household/pages.json` pulled once the editor is live |
| **5** | ✅ DONE — **A turn with one call folds as one with several** (added 2026-12-01, Javear): in Novia's conversation on the web, a turn that called one tool shows its call and detail inline, while a turn of two or more is one collapsed line (*Turn 3 · 2 calls*) opened to list them. Every turn is the collapsed line, one call too (*Turn 3 · 1 call*). Mechanism confirmed: `TurnLine` in `src/ui/web/app/minds-eye/Region.jsx` branches on `calls.length === 1`; the `turnCalls` string already pluralises. Web renderer only — Execution; no `/proc` change |
| **6** | ✅ DONE — ***Copy to a new page* as a copy icon** (added 2026-12-05, Javear): the domain page's text button becomes an icon button beside the title, as ✎ is — two superimposed pages, an inline SVG; its words kept as its label and tooltip. Web renderer only |
| **7** | ✅ DONE — **A workflow panel's runs read on as scrolled** (added 2026-12-05, Javear): today a workflow panel lists its newest `limit` runs (5 unless set) and stops — on Home's *Budget* and a domain page's *Workflows* alike. Its list reads on as its end comes into view, a page of `limit` at a time, from `GET /runs`'s `cursor` and `more`, as a records panel does (*Show more* too). Web renderer only |
| **8** | ✅ DONE — **A runs page lists `limit` runs the principal may see** (added 2026-12-05, Javear: *runs listed* seemed to do nothing on Home's *Inventory Workflows*). Cause (Execution, `/proc`): `toRunsPage` drops Novia's test runs after the bound — Inventory's newest 10 runs hold five of hers (1111–1115, 2026-12-01), so 10 showed five and 5 showed four. `GET /runs` reads on past runs it may not list until `limit` are found or none remain; `more` true only when another listed run remains. Spec first (`openapi.yaml`, own commit) |
| **9** | ✅ DONE — **A long text by its length, not its type** (added 2026-12-05, Javear): decision AF gave the opening box to `text` columns only — but a `varchar` with no length is the same type to Postgres, and which a column got was the table's designer's choice: `PGD_RecipeIngredients.preparation_note` (`varchar`) is one line, while `item_type`, `unit_size`, `tags` (`text`) open a box. Every free-text column — `text` or `varchar`, not a key, not a fixed set of values — is a long text, and it opens larger only when its text does not fit its cell or holds a line break, typing past the edge included (option 1). Web renderer only |

## Acceptance Criteria

| # | Status | Criterion | Scope | Threshold |
|---|---|---|---|---|
| **AC1** | ✅ | The editor's spec and mock-up approved by Javear before any of it is built | 1 | Javear's approval |
| **AC2** | ✅ confirmed by Javear 2026-12-05 — *Laurie’s* made on the web (records, Novia, reports); a *Workflows* panel (all of Inventory's) on Home v7, and *Add Recipe* on *Laurie’s* v7; pulled | Javear creates a page on the web, adds a records panel, a workflow panel and a Novia panel, and saves; it appears in the Pages menu and draws its panels | 2, 3 | Shown live; `PGC_Page` read back |
| **AC3** | ✅ 2026-12-05 — Home v6–v10 on desktop (resized, reordered, panels added, `budget` removed); *Laurie’s* v9 on iPhone (*Ask about Recipes* → *Ask Novia about Recipes*); every version kept, read back from `PGC_Page` | Javear edits an existing household page — a panel reordered, resized, retitled and one removed — on desktop and on his iPhone; each save a new version, the earlier kept | 3 | Shown live; versions read back |
| **AC4** | ✅ | A page failing its contract is refused whole, every problem named against its panel; a save onto a page that moved is refused; Home cannot be deleted; nothing written in any case | 2 | Each refusal tested through its route |
| **AC5** | ✅ confirmed live by Javear 2026-12-05 | Javear deletes a page he made; it leaves the Pages menu | 2, 3 | Shown live |
| **AC6** | ✅ | `pull-page.mjs` writes the live pages to `household/pages.json`; `upsert-page.mjs` then prints "no changes"; run from a file older than the live page, it refuses and writes nothing | 4 | Shown, and tests |
| **AC7** | ✅ reviewed at close — the three spec commits (3.19.0, 3.19.1, 3.19.2) touch only `openapi.yaml` and the design doc, each before its code; every view test fed a live capture | Each new endpoint or contract change is in `openapi.yaml` first, its own commit, bumping the version; every view test is fed a read shaped by a real page and the live registry, captured after the state it shows exists | all | Review as each lands, and tests |
| **AC8** | ✅ confirmed live by Javear 2026-12-05 — the alias choices read whole as tick boxes | Javear reads every alias choice whole in `process_receipt`'s alias gate, on desktop and on his iPhone, and ticks the right ones | Sprint 20 item 8 | Shown live at his next receipt (after his changes in Novia session 1426) |
| **AC9** | ✅ confirmed live by Javear 2026-12-05 | In Novia's conversation on the web, a turn with one tool call shows as a collapsed line like a turn with several, opened to show the call | 5 | Shown live, and a test drawing a real one-call turn |
| **AC10** | ✅ confirmed live by Javear 2026-12-05 | A domain page offers *Copy to a new page* as a copy icon beside its title, named on hover and to a screen reader | 6 | Shown live |
| **AC11** | ✅ confirmed live by Javear 2026-12-05 | A workflow panel with more runs than its `limit` reads the rest as Javear scrolls, on Home's *Budget* and a domain page's *Workflows* | 7 | Shown live, and a test drawing a real runs read with `more` |
| **AC12** | ✅ confirmed live by Javear 2026-12-05; live `GET /proc/runs?domain=inventory` lists 5 at `limit` 5 and 10 at 10, Novia's 1111–1115 skipped | Home's *Inventory Workflows* lists as many runs as *runs listed* says while that many exist, Novia's test runs never among them or counted | 8 | Shown live; tested on Inventory's real run sequence |
| **AC13** | ✅ confirmed live by Javear 2026-12-05 | In an edit grid a long `varchar` (*Preparation note*) opens larger when its text does not fit, and a short `text` (*Unit size*) stays one line when it does | 9 | Shown live, and a test on a live schema read |

## Retro lessons to apply (sprint-20)

- **When a decision promises an effect in another panel, the test is the sequence across both** — a
  panel added here, then drawn there; a page saved, then in the Pages menu.
- **Before recommending a change to a registry row, list everything that reads it**, in code and in
  live data — `PGC_Page` is read by `pages.mjs`, the web's shell and menus, and `upsert-page.mjs`.
- **A scope item records what the person saw; the mechanism is confirmed in the code first.**
- **Capture a live read for a test after the state it is meant to show exists.**

## Out of scope

| Item | Why |
|---|---|
| Novia's `propose_page_change` | Decided (AI) |
| `chart` and `metric` widgets | Not built; the editor offers only widgets that exist (`report`) |
| Drag-and-drop layout | `arch-web-app.md` §4.2: up and down first |
| A person's view presets; `GET /domains` (Phase 1 navigation read) | Not needed by the editor unless item 1 finds otherwise |

## Session notes

**2026-12-01 (session 1).** Sprint scoped with Javear: goal the page editor; decisions AH (the
database is the source of truth, the file pulled) and AI (Novia's tool later). Branch created.
Existing: `PGC_Page` versioned by `page_key`, `pageProblems` (`src/proc/page-config.mjs`) the page
contract, `GET /proc/pages`, `upsert-page.mjs` (its own registry read, a new version whenever the file
differs).

Item 5 added (Javear): a one-call turn folds like a turn of several (AC9). Decisions AJ–AM. Item 1:
`arch-web-app.md` v0.13 §4.2.1 and its mock-up (`docs/web-app-mockup/page-editor-v0.13.html`,
<https://claude.ai/artifact/Nw4s5J6YTqmhKwRekiY1wW>) — approved, AC1 met. Item 2: `openapi.yaml` 3.19.0
(`5ea5282`) and 3.19.1 (`358c811`, DELETE answers `200 { pageKey, versions }` — every web success
carries a JSON body). Built (`a2e79b2`): `PUT`/`DELETE /proc/pages/{pageKey}`, `placedPageProblems`,
`readPageRegistry` shared with `upsert-page.mjs`, `placePage`, the key `new` reserved; the web
allow-list and `WebError`'s `problems`/`latestVersion`. `PGC_Page`'s table-map gate opened for deletes in
the seed; new `dev_scripts/upsert-table-map.mjs`, `--check` showing only that change. Every refusal
tested through the route against the real pages and a capture of the live registry
(`tests/fixtures/page-registry.json`) — AC4 met. 2350 → 2370 tests. Deployed (`sam deploy`); `upsert-table-map.mjs` set `PGC_Page.allow_delete` true, its
rerun "no changes". Read-only check: `GET /proc/pages` serves the four pages (home v5, money v9,
inventory v4, flashcards v1), an unrouted `POST /pages/money` is 404. Item 3 built (`715c5fd`, Javear: *Edit page* a small pencil beside the title, not a button): `pages/page-edit.mjs` (pure), `pages/PageEditor.jsx`; `PanelFrame` takes each panel's controls through `PanelEditContext` and rests the panel's own in a disabled fieldset (all its controls, not only writes — spec §4.2.1 says so); the router's leave guard; *+ New page* in the Pages menu, `/p/new`, *Copy to a new page*; `ApiError`/client `put`, `delete`, `problems`, `latestVersion`. Tests fed the real pages and live reads (`tests/fixtures/web-workflows.json`, `web-domain-inventory.json`), every page the editor makes put through PROC's own check. 2370 → 2385 tests. Web deployed (`deploy-web.mjs`, `app-MRFEROIO.js`). **Next:** Javear's live checks (AC2, AC3, AC5); item 5.

Item 4 done: `dev_scripts/pull-page.mjs` writes the latest version of every page to `household/pages.json`, each with its `version`, one line per panel; `upsert-page.mjs` refuses the whole file when a page's live version is not the file's — edited on the web since, never pulled, or deleted since (`staleFilePages`, `latestRows`, `sameValue` in `pages.mjs`). Shown live: before the pull, `upsert-page.mjs --check` refused all four pages (no version); pulled (home v5, money v9, inventory v4, flashcards v1 — content unchanged, versions added, reformatted); a second pull "no changes"; `upsert-page.mjs` then "no changes" for every page. The refusals tested (`pages.test.mjs`) — AC6 met. A sort-filter test compared a filter as text; the pulled file holds jsonb's key order, so it compares by value now. 2385 → 2389 tests.

Item 5 built: `TurnLine` (`minds-eye/Region.jsx`) draws every turn as one folded line — *Turn 89 · 1 call* — opened to list its calls; `mindsEye.turn` retired from the catalog. No web session yet holds a progress line with `turn` (the newest web session predates it), so the test draws real rows of Slack session 1426 — an inbox row's payload is the same whichever provider — shaped by the route's own `mergeConversation` (`tests/fixtures/minds-eye-turns-1426.json`, turns 86–92). Web deployed (`app-WWELDF2A.js`).

**Session 1 closed 2026-12-01.** Items 1, 2 and 4 done; items 3 and 5 built and deployed. AC1, AC4, AC6 met.
Javear tests offline. **Next session:** read back his live checks from `PGC_Page` — AC2 (a page made with
records, workflow and Novia panels), AC3 (an existing page edited on desktop and iPhone), AC5 (a page
he made deleted) — and AC9 (a one-call turn folded in her region, at his next web session with her);
after any web edit, `node dev_scripts/pull-page.mjs` and commit `household/pages.json`. AC8 (alias tick
boxes) at his next receipt. AC7 by review at close. Then sprint close.

**2026-12-01 (session 2).** Javear's first live check (AC2) hit a black screen on his iPhone: *+ New page*, a
title, *+ Add panel* → *A domain's records* → Inventory. Cause (Execution, web renderer only, nothing
written): `AddPanel`'s step 3 is drawn once after the domain is chosen and before `useSources`'s effect
starts the read — `sources` still `null`, which fell through to `sources.map`; with no boundary above the
editor React unmounted the site. Every device, not the phone's. Fixed: `SourceChoices` draws `null` as
loading, tested on that draw and on the real Inventory read (the test fails on the old code with the same
error). And `ErrorBoundary.jsx`, shared with `PanelBoundary`: an editor sheet that fails closes in a drawer
with its error, the draft kept; a page body that fails keeps the top bar with *Try again*; the site with
*Reload* (`arch-web-app.md` §9 *Failed while drawing*). 2389 → 2392 tests.

After the fix Javear made *Laurie’s* (`laurie-s`, position 40, `created_by 'user'`) on his iPhone: v1 with
an Inventory records panel, a Novia panel (Recipes) and *Process Receipt*'s report, v2 the same with the
report moved above Novia. Read back from `PGC_Page`; pulled into `household/pages.json` (`upsert-page.mjs
--check` passes at the live versions). Three tests counted four household pages; they now derive the Pages
menu from the file, so a page made on the web and pulled moves nothing they expect. AC2 lacks only a
*Workflows* panel (a report panel is a different kind).

**Session 2 closed 2026-12-01.** **Next session:** AC2 — a *Workflows* panel added to a page; AC3 — an
existing household page edited (reordered, resized, retitled, a panel removed) on desktop and iPhone; AC5
— *Laurie’s* or another page of his deleted; AC9 — a one-call turn folded; then `pull-page.mjs` and commit.
AC8 at his next receipt; AC7 by review at close.

Then (Javear): an apostrophe in a new page's title is dropped from its key, not made a hyphen —
*Laurie’s* → `lauries` (`slugOf`, `page-edit.mjs`; panel ids likewise). Web deployed. The existing page
keeps `laurie-s` — a key is never changed by an edit; moving it is a new page and a delete, his call next
session (it can double as AC5).

**2026-12-05 (session 3).** Live checks read back from `PGC_Page`: AC5 and AC9 confirmed (Javear); AC2
— *Laurie’s* gained *Add Recipe*, a Workflows panel (v7), and Home v7 one over all of Inventory's
workflows; AC3 — Home v6–v10 on desktop (resized, reordered, panels added, `budget` removed), *Laurie’s*
v9 on iPhone (a panel retitled); every version kept; pulled each time. AC8 confirmed at his receipt
(Javear). Javear's website notes became items 6–9: the copy icon; a workflow panel's runs read on as
scrolled (`MoreRows.jsx` moved out of `RecordsPanel.jsx` and shared); `GET /runs` listing `limit` runs
— an Execution defect since Sprint 16, the test runs dropped after the bound (spec 3.19.2, `ab82696`,
then `e3c117f`, tested on Inventory's live run sequence, `tests/fixtures/runs-inventory.json`); a long
text by its length, not its type (option 1 of three, Javear). Column widening on desktop to the
backlog. Deployed (`sam deploy`, web); all four confirmed live (Javear). 2392 → 2398 tests.

## Outcome — closed 2026-12-05

**The household builds its own pages on the web.** Javear made *Laurie’s* on his iPhone — an
Inventory records panel, a Novia panel on Recipes, *Process Receipt*'s report, *Add Recipe* — and
reshaped Home on his PC: panels resized, reordered, added and removed, one retitled on the phone. Each
save is a new version, checked by the same contract `upsert-page.mjs` applies; a page he made was
deleted and left the Pages menu. `household/pages.json` is now pulled from the database, no longer where
pages are made.

**ACs:** all thirteen met. AC1–AC6, AC8–AC13 shown live by Javear, the page ones read back from
`PGC_Page`; AC4 and AC6 also by tests through their routes; AC7 by review.

**Built:** `PUT`/`DELETE /proc/pages/{pageKey}` (`baseVersion` → `409`, every problem placed on its
panel → `422`, never Home), the live registry read shared by PROC and `upsert-page.mjs`
(`readPageRegistry`), `placePage`. The editor: the pencil beside a household page's title, *+ New
page*, *+ Add panel* (records, workflows, a report, Novia), each panel's ✎, *Copy to a new page* (a
copy icon), the router's leave guard. `pull-page.mjs`; `upsert-page.mjs` refusing a stale file;
`upsert-table-map.mjs`. `ErrorBoundary.jsx` for an editor's sheet, a page body and the site. A Novia
turn always one folded line. A workflow panel's runs read on as scrolled; `GET /runs` lists `limit` runs
the principal may see. A long text by its length. Spec 3.18.0 → 3.19.2; `arch-web-app.md` v0.14.
Unit tests 2350 → 2398. No schema change.

**Stays out:** Novia's `propose_page_change` (decision AI, backlog); column widening (backlog);
*Laurie’s* keeps its key `laurie-s` — a key is never changed by an edit.

## Retro

**What went right.**

*Every live check was read back from `PGC_Page`, and the read said more than the screen.* It found the
Workflows panel Javear had already put on Home, settled AC3 from five versions without a re-test, and
caught a records panel gone from *Laurie’s* v9 that was worth asking about.

*Spec first held without exception.* Three spec commits, each alone and before its code; the page
contract written once (`pageProblems`) and shared by the route and the script, so the editor could not
save what the file would refuse.

*Javear's usability notes were diagnosed before anything was built.* Of three notes, one turned out a
`/proc` defect, one a web feature and one cosmetic, and each was scoped with its fault domain before a
line was written; the ambiguous one (*scroll to show all*) was asked, not guessed.

**What went wrong, and what it says.**

*A black screen on the first live use.* *+ Add panel*'s step 3 is drawn once between the domain chosen
and its read starting; `null` fell through to `.map`, and nothing above the editor caught it. The tests
drew each step with its read already landed. **A sheet's every step is tested in the draw before its
read lands, not only after** — and a failure boundary is built with the first view it covers (Sprint
19's lesson, applied late).

*A defect was written into the spec as the contract.* `GET /runs` dropped Novia's test runs after the
bound; the spec said "a page can hold fewer than `limit`", and a test asserted it. It went unseen from
Sprint 16 until five of Novia's test runs crowded a panel's newest ten. That is Sprint 11's silent bound again, accepted
because it was documented. **A filter applied after a bound is a silent bound even when the spec names
it: read on until the page is full, or say on the page what was withheld.**

*A rendering rule was keyed on a schema detail with no meaning.* Decision AF opened the long text for
`text` and not `varchar`; the household's schemas were designed by an LLM, and to Postgres an unbounded
`varchar` is `text`. A long `varchar` note was one line while a short `text` unit opened a box. **Before
a rule keys on a column's type, check it against the live registry: does the distinction carry the
meaning the rule needs?**

*Small: a new page's key from an apostrophe.* *Laurie’s* became `laurie-s`; fixed for new pages, the
existing key kept by design.

