# Sprint 22 — Novia changes pages, and troubleshoots what a panel shows

**Status: CLOSED — 2026-12-05 to 2026-12-06, two sessions.** Goal chosen by Javear at "start sprint": Novia's
`propose_page_change` (Sprint 21 decision AI) and minor website usability. The prior sprint's retro is
`docs/sprints/sprint-21.md`.

**Branch:** `sprint/22-novia-pages`

---

## Sprint Goal

**Novia changes the household's pages, and finds out why a panel does not show what it should.**
Javear asks her — on the web or in Slack — to make a page or to add, move, retitle or remove a panel;
she reads the pages, proposes the change behind her action gate, and it is written through the page
editor's own write, so she can store nothing the editor would refuse. When a panel shows less than it
should, she follows an SOP from the page to its panel, its source or entity, and the registry, and
corrects what she finds. And the web's grids read more easily.

---

## Decided at scoping

| Question | Decision |
|---|---|
| **AN — how Novia sees pages** (Javear, 2026-12-05) | A `read_pages` tool: each page's latest version, with its `version`. The panel contract — the kinds and what each config accepts — stated in a `PGC_SystemContext` row as what the engine accepts (bridge, not template), checked by a test against `pageProblems`' kinds so the two cannot drift. Session 1439 is the evidence: with neither, she inferred the contract from rows, could not say how a page is deleted or which version is live, and offered an SOP that inserts rows directly, past the contract |
| **AO — the tool's shape** (Javear, 2026-12-05; revised the same day) | ~~A patch merged by panel `id`~~ — a page is a handful of small panels, not a workflow's steps. **The whole page**: `{ pageKey, baseVersion?, title, after?, panels }`, exactly what the page editor's Save sends; a panel left out is removed. Checked before the gate and again at the write by the editor's own save (`preparePage`, `placedPageProblems` against `readPageRegistry`), and refused by `baseVersion` when the page moved. One approval, *Apply*, and done — no test. Deleting a page stays the person's, in the editor. Written `created_by 'novia'` (already allowed by `chk_page_created_by`; no schema change) |
| **AP — what the gate shows** (Javear, 2026-12-05) | **Text**, the same on the web and in Slack: the page, its version step, and one line per panel added, removed, retitled, resized, moved or reconfigured, compared by panel `id`. Drawing the proposed page itself in the gate is not built |
| **AQ — after an approved write** (Javear, 2026-12-05) | The open page and the Pages menu read again on the web, so the change shows without a reload. `pull-page.mjs` stays manual, as for the editor's saves. No sandbox or test mode for pages |
| **AS — pages and entities by their own tools only** (Javear, 2026-12-05) | Found at design: her data tools could write `PGC_Page` and `PGC_EntitySchema` with no gate and no check (`PGC_TableMap` opens both; `sop_fix_authority` said "any PGC_* config value"). `update_data`, `insert_data`, `upsert_data` and `delete_data` refuse both tables, naming the tool to use; `sop_fix_authority` says so. Entities are corrected by a gated `propose_entity_fix`, checked by `entityJoinProblems` against the registry's foreign keys; `check_entity` reads the same check |
| **AR — the Inventory document** (Javear, 2026-12-05) | Not fixed by hand. Novia is given what she needs to find and correct it herself (item 4), and Javear's question to her is the live test |

## Found at scoping — the Inventory document (2026-12-05)

On the Inventory page, the *Items* panel (`entity: Inventory`) shows no aliases in its Document view.
Cause: **the entity cannot be read at all.** `PGC_EntitySchema` row 47 (`Inventory`, written
2026-08-10) joins `PGD_InventoryCategory` on `inventorycategory.inventory_id = r.id`, but that table
has no `inventory_id` — a category is the item's **parent** (`PGD_Inventory.category_id`,
`fk_inventory_category`), not its child. Every `getEntity` and `listEntities` on `Inventory` fails
(`column inventorycategory.inventory_id does not exist`, SERV logs 2026-12-05), so the document never
reaches its alias rows; the grid works because it reads the root table. The alias join is correct
(`fk_inventoryalias_inventory`).

**A second, found by the new check (2026-12-05):** `Spendingcategorie` (row 40) aggregates a `type`
column from `PGD_Budgets`, which has none — every read of it fails the same way (`column budgets.type
does not exist`, confirmed live). Left for Novia by the same procedure (AR).

**Fault domains:** Generation (the domain's build wrote a child join for a parent table) — corrected
by Novia; and Validation (nothing checks an entity's joins against the registry's foreign keys, at
registration or since).

## Scope

| # | Item |
|---|---|
| **1** | ✅ DONE 2026-12-05 — **The design** — `arch-minds-eye.md` (`read_pages`, `propose_page_change`: params, refusals, the gate's text, memory after approval) and `arch-web-app.md` §2.3/§4.2 (Novia's write); the page-contract context row; and for item 4 the SOP's path and how Novia corrects an entity's joins (which tool reaches `PGC_EntitySchema` today, and the gap if none). Approved before code |
| **2** | ✅ DONE 2026-12-05 — no `openapi.yaml` change (neither tool is a route); the `pageChanged` fact in `arch-web-app.md` §4.5, committed with the design before code — **Spec first** where a contract changes (`openapi.yaml` if any route or body does; the gate's payload), its own commit |
| **3** | ✅ BUILT 2026-12-05 — **Novia's page tools** — `read_pages` and gated `propose_page_change` in `minds-eye.mjs`, written through the page editor's write; her tool schemas and catalogue; the page-contract `PGC_SystemContext` row; on the web, the page and Pages menu read again after her write (AQ) |
| **4** | ✅ BUILT 2026-12-05 — **Troubleshooting what a panel shows** — an SOP row for page and panel data (page → panel config → source or entity → `PGC_EntitySchema` joins → registered foreign keys → the read's error), what she needs to correct an entity's joins, and a check that an entity's joins agree with the registry's foreign keys (Validation) |
| **5** | ✅ BUILT 2026-12-06 — **A long text in a read-only grid** (backlog, 2026-12-05) — clamped, the whole text where it already opens (drawer, document, a tap on a phone). Mock-up on Money and Inventory, desktop and phone, before code |
| **6** | ✅ BUILT 2026-12-06 — **Widening a grid's column on desktop** (backlog, 2026-12-05) — dragging a heading's edge, grid and edit grid alike, ~~the width remembered per panel on the device~~ the width lasting while the panel is on screen (Javear, 2026-12-06) |
| **7** | ✅ BUILT 2026-12-05 — **A long text's column fits its text** (added 2026-12-05, Javear: the document's aliases showed about 15 characters with room to spare). Cause (Execution, web renderer): a long text fills its cell, so it gives the table only its minimum (`.ltwrap` 10rem) and the table, with no width of its own, draws every long text column at that. The column is drawn to fit its longest line (`longTextFit`, up to 40 characters; 60vw on a phone); longer still opens over its cell |
| **8** | ✅ BUILT 2026-12-05 — **An entity's dates read as dates** (added 2026-12-05, Javear: Purchase date showed `[object Object]` in the Inventory document). Cause (Execution, SERV): `stripVectors` (`entity.mjs`) copied every object in an entity read, and a date column comes back as a `Date`, with no own keys — every date and timestamp on an entity's root row read as `{}`, for the web and for workflows alike. A `Date` is kept as it is |
| **9** | ✅ BUILT 2026-12-06 — **A clamped text's hover, narrower** (added 2026-12-06, Javear: the browser's hover box ran the whole text on one long line). The `title` tooltip's width is the browser's; replaced by the grid's own box, 40 characters wide and wrapping, below the cell (above near the screen's foot), shown only when the text is cut |

## Acceptance Criteria

| # | Status | Criterion | Scope | Threshold |
|---|---|---|---|---|
| **AC1** | ✅ design approved by Javear 2026-12-05 (`arch-minds-eye.md` §4.1–§4.2, `arch-web-app.md` v0.15 §2.3, §4.5); the grid mock-up approved 2026-12-06 (`grid-long-text-width-v0.16.html`, `arch-web-app.md` v0.16 §6.2.2) — 1, 2, 3, 5 yes; 4 no: a width is not kept, so it lasts while the panel is on screen | The design (item 1) and the grid mock-up (item 5) approved by Javear before any of it is built | 1, 5 | Javear's approval |
| **AC2** | ✅ confirmed by Javear 2026-12-06 — session 1445 (web, desktop, region open): she made page `javear` (v1, four panels) and trimmed its *Edit flashcards* columns (v2); then on the Flashcards page trimmed *Cards* to Deck, front and back (v2), the panel drawn again without a reload. Each behind her gate, whose text Javear confirmed; `PGC_Page` 44–46 read back, `created_by 'novia'`; notifications 1013, 1019, 1025 carry `pageChanged` | On the web Javear asks Novia to add a panel to a page; the gate describes the change, he approves, the page draws the panel without a reload | 3 | Shown live; `PGC_Page` read back, `created_by 'novia'` |
| **AC3** | ✅ confirmed by Javear 2026-12-06 — session 1446 (Slack): she made page `wren` after `javear`, three panels, behind her gate in Slack; `PGC_Page` 47 read back, `created_by 'novia'`; in the web's Pages menu after a reload (a page written from Slack is not pushed to an open web tab — §4.5; Javear: not worth fixing) | In Slack Javear asks Novia to make a new page; he approves her gate and it is in the web's Pages menu | 3 | Shown live; `PGC_Page` read back |
| **AC4** | ✅ tested 2026-12-05 — `minds-eye-pages-entities.test.mjs`: her real gate and write functions against the household's pages, the live page registry; a contract failure and a page moved between gate and write each refused, nothing written | A proposal failing the page contract, or onto a page that moved since she read it, is refused before the gate and at the write; nothing written | 3 | Tested through the real write, on real pages and a live registry capture |
| **AC5** | ✅ confirmed by Javear 2026-12-05 — session 1443 (2026-12-05): she read `sop_panel_data`, ran `check_entity`, read the foreign keys and columns, proposed dropping the category join, Javear applied; `getEntity` now returns Inventory with its `PGD_InventoryAlias` children (read back). Asked next to check every entity and correct her inventory memories: `check_entity` over all 7, `Spendingcategorie` fixed behind a second gate (only `type` dropped from `budgets`), 0 failing (read back); memories 306, 308, 310, 760 corrected against the registry. Awaits Javear seeing the aliases in the document | Javear asks Novia why the Inventory document shows no aliases; she finds row 47's category join by the SOP, corrects it behind her gate, and the document shows the aliases | 4 | Shown live; her session read back |
| **AC6** | ✅ tested 2026-12-05 — `entityJoinProblems` on the live capture (`tests/fixtures/entity-registry.json`): Inventory and Spendingcategorie fail, Recipe, Flashcard and the rest pass | An entity whose join disagrees with the registry's foreign keys is caught by the new check | 4 | Tests on the live Inventory row (before) and Recipe (passing) |
| **AC7** | ✅ confirmed by Javear 2026-12-06, desktop and iPhone (a tap opens the row's sheet, every field and the whole text); `web-grid-widths.test.mjs` on the live Spending categories rows and schema. The browser's hover box too wide: our own, narrower (item 9), confirmed by Javear 2026-12-06: wraps, shown only on a cut text | A long text in a read-only grid is clamped and read whole, on desktop and iPhone | 5, 9 | Shown live, and a test on a live read |
| **AC8** | ✅ confirmed by Javear 2026-12-06 | Javear widens a column on desktop, in the grid and the edit grid; ~~its width is kept on reload~~ it lasts while the panel is on screen and is gone on reload (Javear, 2026-12-06: widths not kept) | 6 | Shown live |
| **AC10** | ✅ confirmed by Javear 2026-12-05 | In the Inventory document an item's aliases show whole when the panel has the room | 7 | Shown live, and a test on a live alias read |
| **AC11** | ✅ confirmed by Javear 2026-12-05 | In the Inventory document Purchase date shows as a date | 8 | Shown live; `getEntity` read back; a test on the row as pg returns it |
| **AC9** | ✅ reviewed at close — no route or body changed, so no `openapi.yaml` commit; each design or spec commit before its code (`3dd8c69` → `1602943`, `e65e2b3` → `325068f`, `710dc51` → `fda8cd1`); view tests fed live captures — the page and entity registries, the Inventory document's aliases, Spending categories' rows and schema | Spec before code for every contract change, its own commit; every view test fed a live capture taken after the state it shows exists | all | Review as each lands, and tests |

## Retro lessons to apply (sprint-21)

- **A sheet's every step is tested in the draw before its read lands**, and a failure boundary is built with the first view it covers.
- **A filter applied after a bound is a silent bound even when the spec names it** — read on until the page is full, or say what was withheld.
- **Before a rule keys on a column's type, check it against the live registry** — does the distinction carry the meaning the rule needs?
- **Every live check is read back from the database** (`PGC_Page`, her session), not taken from the screen.

## Out of scope

| Item | Why |
|---|---|
| The proposed page drawn in her gate | AP — text this sprint; backlog |
| Novia deleting a page | AO — the person's, in the editor |
| *Ask Novia about this*; `chart`/`metric` panels | Not chosen |
| Novia setting the edit policy, display and stamps | Not chosen (backlog) |
| `create_domain`'s entity design prompts | A dead path (Novia takes over `create_domain`); the row is corrected by her and the gap closed by Validation |

## Session notes

**2026-12-05 (session 1).** Sprint scoped with Javear: decisions AN–AR. Read Novia's session 1439
(no page SOP, contract inferred from rows). Diagnosed the Inventory document (above). Branch
created. 2398 unit tests passing.

Design (item 1): reading her code found decision AS — her data tools could write pages and
entities ungated. AO revised to the whole page (Javear: page changes are one approve and done).
Tools: `read_pages`, `check_entity` (read); `propose_page_change`, `propose_entity_fix` (gated);
`sop_page_config`, `sop_panel_data`; `pageChanged` on her notification after a page write. No
`openapi.yaml` change — neither tool is a route; the notification's fact is in `arch-web-app.md`
§4.5. Approved by Javear ("complete the design and implement").

Items 3 and 4 built: `preparePage` split from `savePage` (the editor's check, shared by her gate and
write; `createdBy`), `pageChangeLines` (the gate's text); `entityJoinProblems` (`schema-utils.mjs`);
in `minds-eye.mjs` `read_pages`, `check_entity`, `propose_page_change`, `propose_entity_fix`,
`directWriteRefusal` (AS), the `pageChanged` notification, memory of both writes; seeds — the four
tool schemas, `sop_page_config`, `sop_panel_data`, `sop_fix_authority` v3, the system prompt's SOP
list (v43); the web region reloads the pages on a newer `pageChanged`. The check found
`Spendingcategorie` broken too (above). The tests caught her refusal losing its explanation to the
save's code. 2398 → 2418 tests; web build checked.

Javear confirmed AC5. Items 7 and 8 from his look at the document (aliases cut short, Purchase date
`[object Object]`), each diagnosed before code (`8fe291a`); 2418 → 2421 tests. Deployed (`sam deploy`,
web); `getEntity` Inventory 2 now reads `purchase_date` 2026-11-25, `created_at`, `quantity_as_of` as dates.

Deployed 2026-12-05: `sam deploy`; `upsert-system-context.mjs` — `sop_fix_authority` v3,
`minds_eye_tool_schemas` v19, `minds_eye_system_prompt` v43 (read back), `sop_page_config` and
`sop_panel_data` inserted; web (`app-RH3ORVIP.js`). **Next:** Javear's live checks AC2, AC3, AC5;
item 5's mock-up.

**Session 1 closed 2026-12-05.** Items 1–4, 7, 8 done and deployed; AC4, AC5, AC6, AC10, AC11 met,
AC1 half (design approved, the grid mock-up to come). **Next session:** Javear's live checks AC2 (a
panel added by Novia on the web, the page drawn again without a reload) and AC3 (a new page from
Slack) — after each, `node dev_scripts/pull-page.mjs` and commit `household/pages.json`; item 5's
mock-up (a long text clamped in a read-only grid, Money and Inventory, desktop and phone — meeting
item 7's fitted column), then item 6. At close: `architecture.md` §1.5 rows for `minds-eye.mjs`,
`pages.mjs`, `schema-utils.mjs`, `entity.mjs`; AC9 by review.

**2026-12-06 (session 2).** Session 1444: Javear corrected the project's name for Novia, and she
could keep it only as memory 764, which overrode her own prompt. Renamed to `evolving-ai-mind` in
`minds_eye_system_prompt` v44, `general_chat_system_prompt` v3 and `single_user_constraint` v4
(upserted, read back), and in the fallbacks in `chat.mjs`, `explain.mjs` and `minds-eye.mjs`
(`961cd4c`, deployed). AWS resource names unchanged. Memory 764's "my system prompt says
otherwise" clause removed.

Session 1445 (web): Novia made page `javear` and changed it once, two gated writes (`PGC_Page` 44,
45, `created_by 'novia'`). `pull-page.mjs`: `javear` added at v2; `home` v10 → v14 and `laurie-s`
v9 → v14 from editor saves since the last pull.
Javear confirmed AC2: the gates' text was right, the new page showed in the Pages menu, and a
retest on the open Flashcards page (`flashcards` v2, `PGC_Page` 46) redrew *Cards* without a
reload. Pulled and committed.
Javear confirmed AC3 (session 1446, Slack): `wren` v1 shown in the Pages menu after a reload. An
open web tab is not told of a page written from Slack; Javear judged it not worth fixing. Pulled
and committed.

Mock-up for items 5 and 6 published (https://claude.ai/artifact/HT1aMxZs3QpJz1Rwy7eMz6) and
approved: clamp every long text at two lines, its column fitted as item 7's; a dragged column
holds its width and any text in it wraps to two lines and ends in …; widths not kept (AC8 reworded);
Inventory's clamp tested once a grid there holds long text. Spec `arch-web-app.md` v0.16 §6.2.2.

Items 5 and 6 built (`325068f`): `ShownLongText` (`LongText.jsx`), `ColumnGrip.jsx`, `widths.mjs`;
the read grid reads its long texts from the schema (`table`), the edit grid shows a long text it
does not edit clamped; widths held by the panel across Grid and Edit. 2421 → 2431 tests. Three
tests read the household's Cards panel and failed after `flashcards` v2 was pulled (`a21d2c8`, not
tested before commit) — brought in line. Web deployed. Backlog: back from a document to the same
place in the grid (Javear). **Next:** Javear's live checks AC7, AC8.
Javear confirmed AC7 (desktop and iPhone) and AC8. Item 9 from his look at the hover (the
browser's tooltip one long line): our own box, 40 characters and wrapping, only when the text is
cut (`hoverTipPlace`); 2432 tests; web deployed. **Next:** Javear's look at the hover box.
Javear confirmed item 9: the hover box wraps and shows only on a cut text. **Next:** AC9 by review,
then sprint close.

---

## Outcome

**All 11 ACs met** — seven shown live by Javear (AC2, AC3, AC5, AC7, AC8, AC10, AC11), AC4 and AC6 by
tests through the real functions on live captures, AC1 and AC9 by review. Items 1–9 done and
deployed (`sam deploy`, seeds upserted and read back, web). 2398 → 2432 unit tests.

Novia changes the household's pages: `javear` (v1, v2) and `flashcards` v2 from the web, `wren` from
Slack, each one approval, `created_by 'novia'`. By the new SOP she found the Inventory entity's
child join on a parent table and `Spendingcategorie`'s missing column, and corrected both behind
her gate. A grid's long text is two lines, fitted, with its own hover box; a column is widened on
desktop. Out of the sprint's goal but in its sessions: an entity's dates (item 8) and the
project's name in her prompts (session 1444).

## Retro

**What worked**
- **Diagnosis before code held every time.** Items 7 and 8 and the AC2 reload question were each
  traced to their cause before any change; the reload turned out to be no defect at all (Javear
  reloaded without looking), and asking instead of guessing saved a fix for a working path.
- **Giving Novia the procedure, not the fix (AR).** The Inventory entity was left broken on purpose;
  with `sop_panel_data` and `check_entity` she found it, fixed it, then audited every entity and
  found the second. The Validation check (`entityJoinProblems`) now guards what the Generation
  defect got past.
- **A mock-up on real rows, and yes/no questions.** Javear answered five questions in one line;
  the one he answered no (a kept width) and the one he questioned (fit against a dragged width)
  were settled before code, and the spec stated them.
- **Live feedback became small items the same day** — items 7, 8 and 9 each from one look.

**What didn't**
- **Three pulls of `household/pages.json` were committed without a test run** — and the one bringing
  Novia's Flashcards v2 broke two tests that read the household's Cards panel, seen only at the
  next code change. A pull is a data change that tests read: gate it like code.
- **An open web tab is not told of a page written from Slack** — found at AC3; judged by Javear
  not worth fixing. The design (§4.5) said only the web conversation is told, but AQ's wording
  ("the Pages menu read again") read wider than that; the AC caught the gap in wording.
- **The browser's tooltip as the hover** — chosen in the mock-up without asking whether its width
  could be set; one look found it too wide. A native control's limits belong in the mock-up review.

**Retro lessons to apply (sprint-23)**
- **Every commit that changes data the tests read runs the suite first** — `household/*.json`
  pulls included (`node --test … && git commit`).
- **A decision's wording names its surface** — which client is told, on which path — so an AC
  cannot read wider than the design.
- **A mock-up names what the platform controls** (a native tooltip, a select's list, a phone's
  keyboard) and whether it can be styled, before the review.
