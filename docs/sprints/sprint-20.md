# Sprint 20 — Website usability

**Status: CLOSED — 2026-11-22 to 2026-11-30, four sessions.** Scope and ACs agreed with Javear at
"start sprint", from his usability list after Sprint 19. The prior sprint's retro is
`docs/sprints/sprint-19.md`.

**Branch:** `sprint/20-web-usability`

---

## Sprint Goal

**The web is comfortable for everyday editing.** Long text is edited in comfort, on a phone too;
each column shows the label and number format the household chose, set once for every view; most
domain tables — flashcards first — are editable where the household says, a deck moved under
another, a category added and then picked.

---

## Decided at scoping

| Question | Decision |
|---|---|
| **AC — configuring columns** (Javear, 2026-11-22) | Household files now, a web screen later with the page editor. `PGC_Schema.display` — per column `label`, `format`, `hidden` — from `household/display.json` and its upsert script (`--check`, a rerun "no changes"), as `edit-policy.json` is; `GET /sources/{source}/schema` returns it and every view reads it. A panel's own `label`/`format` stays an override. What is editable stays the edit policy |
| **AD — rows of a reference table** (Javear) | Added in that table's own grid, opened by the edit policy (`add_rows`); a drop-down then offers the new row. Decision Y stands: a save never writes a second table |
| **AE — flashcards** (Javear) | Content only. Decks: `title`, `description`, `parent_id`, add and delete. Cards: `deck_id`, `front`, `back`, `tags`, `category`, `source`, add and delete. The review schedule (`interval`, `easiness_factor`, `next_review_date`), the deck counts, `last_review_date` and `PGD_ReviewLog` stay the quiz's; image and audio paths wait for uploads |
| **AG — a new row's values** (Javear, 2026-11-28) | From the edit policy, not a schema default: `PGC_EditPolicy.defaults`, filled by PROC on every direct insert for a column the row does not send; a hidden or closed required column needs one where rows may be added. Workflows keep the database's own defaults (`arch-web-app.md` §6.4.1) |
| **AF — long text** (Javear) | Expanded in place: a text cell shows one line; focused, it opens a larger text area anchored to the cell (Enter a new line, Escape or leaving closes it); a phone gets it full width |

## Scope

| # | Item |
|---|---|
| **1** | ✅ DONE **Long text expanded in place** (AF) in the grid and a child grid of a document |
| **2** | ✅ DONE **The registry's column display** (AC): `PGC_Schema.display` — template, registry seed, `addColumn` (never bootstrap); `household/display.json` and its upsert script; `GET /sources/{source}/schema` returns each column's `label`, `format`, `hidden`; the grid, the document and the record drawer read it, a panel's own an override. Spec first |
| **3** | ✅ DONE **Number formats** (with 2): `currency` (the row's `currency_column`, or a fixed code), `percent`, a number with fixed `decimals`, `date` — `arch-web-app.md` §6.3 settled at the spec |
| **4** | ✅ DONE **An entity's grid edits its root table**: an entity's panel (Decks, Spending categories) offers Edit on its grid, saved as its root table's rows, where the policy opens it — needed to move decks and add categories in a grid |
| **5** | ✅ DONE **A record never becomes its own ancestor**: a table whose foreign key references itself (`PGD_Decks.parent_id`) refuses a parent that is the row or one of its descendants — on the server, for any such table, tested through the route |
| **6** | ✅ DONE **Most tables editable** (AE): `household/edit-policy.json` extended — flashcards (AE), spending categories, budgets, recurring expenses, inventory and its categories and aliases, ingredients — each table's columns confirmed with Javear at the build. Cards moved between decks from a Cards grid on a household Flashcards page (`household/pages.json`) |
| **7** | ~~**Phone scrolling**: on a phone a panel has one vertical scroll — the page's — and a grid scrolls only sideways, so a finger never catches the wrong one~~ — withdrawn 2026-11-30 (Javear): no defect; the side of the page scrolls the page and a grid scrolls itself, and the change would have cost a grid its sticky headings on a phone |
| **8** | ✅ DONE **A pick-several field shows each choice whole** (added 2026-11-28, Javear): on the web a `multi_select` gate field is a list of tick boxes, each label wrapping, the list scrolling only vertically — not a native `<select multiple>`, which cuts a long label with no way to scroll to it (`process_receipt`'s alias picker: `T.VERANO LIMON PACK6 →…`). Web renderer only (`gates/Input.jsx`); no workflow or `/proc` change |
| **9** | ~~**Every workflow of a domain within reach** (added 2026-11-28, Javear): on a domain page (Inventory), a workflow panel's *Start* buttons and its runs share one inner scroll box capped at 28rem (`.pbody`), so workflows past it are hard or impossible to reach. Every workflow button reachable on desktop and phone — the page's own scroll, not a box inside it (with item 7)~~ — withdrawn 2026-11-30 (Javear): no defect; every workflow is reached once the page is scrolled from its side, not from inside a grid (Inventory has two) |
| **10** | ✅ DONE **Sort and filter a grid** (added 2026-11-28, Javear): the person sorts a records panel's grid by a column and filters it to a subset (`arch-web-app.md` §6.2 already gives the grid sort and filter). Done on the server, through the rows read's existing `order_by` and `filter`, never in the browser — a grid holds one page of rows, so sorting what is loaded would misstate the rest. The viewer's choice, not the page's: it writes no page version, and the panel's own `order_by`/`filter` is where it starts. Which filters each column type offers — settled at its spec |

## Acceptance Criteria

| # | Status | Criterion | Scope | Threshold |
|---|---|---|---|---|
| **AC1** | ✅ | Javear edits a long text in a grid cell, on desktop and on his iPhone, and saves | 1 | Shown live |
| **AC2** | ✅ | `household/display.json` gives a column a label, a format and hides another; the grid, the document and the drawer all show it; a rerun of its script writes nothing | 2, 3 | Shown live, and tests |
| **AC3** | ✅ | A currency, a percent and a fixed-decimal number each show as formatted, in the user's locale | 3 | Shown live, and tests |
| **AC4** | ✅ | Javear moves a deck under another from the web; making a deck its own ancestor is refused on the server | 4, 5, 6 | Shown live; the refusal tested through the route |
| **AC5** | ✅ | Javear edits cards' front and back, adds a card and moves one to another deck; no schedule column is offered | 6 | Shown live |
| **AC6** | ✅ | Javear adds a spending category in its grid, then picks it in an expense's Category drop-down | 4, 6 | Shown live |
| **AC7** | ~~withdrawn~~ | ~~On his iPhone, scrolling a grid never fights the page~~ — with item 7 | ~~7~~ | ~~Shown live~~ |
| **AC8** | ✅ | Each new endpoint or contract change is in `openapi.yaml` first, its own commit, bumping the version; every refusal is tested through its route; every view test is fed a read shaped by a real panel config | all | Review as each lands, and tests |
| **AC9** | 🟡 built, live check pending | Javear reads every alias choice whole in `process_receipt`'s alias gate, on desktop and on his iPhone, and ticks the right ones | 8 | Shown live, and tests |
| **AC10** | ~~withdrawn~~ | ~~On the Inventory domain page Javear reaches and starts every inventory workflow, on desktop and on his iPhone~~ — with item 9 | ~~9, 7~~ | ~~Shown live~~ |
| **AC11** | ✅ | Javear sorts the expenses grid by amount and filters it to one category and a date range; the rows shown are every matching row, across pages | 10 | Shown live, and tests |

## Retro lessons to apply (sprint-19)

- **A view's tests are fed a read shaped by a real panel config**, and the order of events a person
  can cause; a read that can be superseded carries its own identity in what it hands on.
- **A layout rule is judged on the household's main domain rendered** before it is recommended, and
  a recommendation states what it costs the sprint's main case.
- **A failure behaviour the design states is built with the first component it covers.**
- **When a design's guarantee rests on infrastructure, the spec names the fact** and it is checked
  before the spec is agreed.

## Out of scope

| Item | Why |
|---|---|
| A web screen to configure columns and the policy; the page editor | Decided (AC): household files this sprint |
| "+ New" inside a drop-down | Decided (AD): a reference table's own grid |
| A card's schedule, image and audio | Decided (AE) |
| An ordered child list (steps) and `display.order_by` | Not on the usability list; `display` makes room for it |
| Logging workflow writes to `PGC_ChangeLog`; soft delete | Sprint 19's decisions stand |

## Session notes

**2026-11-22 (session 1).** Sprint scoped with Javear from his usability list: decisions AC (household
files for column display), AD (reference rows in their own grid), AE (flashcards' content only), AF
(long text expanded in place). Old branches removed — all but main; `cleanup/dead-creation-path`'s
inventory kept on main (`docs/cleanup-creation-path-inventory.md`). Safari's blank screen on Edit,
very likely fixed in Sprint 19 (`7f2bd08`), awaits Javear's check.

**Next (session 2):** item 2's spec first — `PGC_Schema.display` and the formats (item 3), with
`arch-web-app.md` §6.3; then the column, the household file and its script.

**2026-11-28 (session 2).** Safari confirmed fixed (Javear). Expense 384's currency trimmed to `EUR`. Item 8 added (`process_receipt`'s alias picker on the web, AC9). Decision AG: a new row's values from the edit policy. Item 2's spec written — `arch-web-app.md` v0.11 §6.3.1–§6.3.3, §6.4.1; approved by Javear; `openapi.yaml` 3.15.0 (`6e46222`). The two columns live (`e6b6cef`): `PGC_Schema.display`, `PGC_EditPolicy.defaults` — template and `seed_PGC_Schema`, `addColumn` from the templates, checked against `information_schema`, `upsert-schema-registry.mjs --check` 20 of 20 ok. PROC built (not yet deployed): `table-display.mjs` `describeColumn` behind both source reads; the edit policy's defaults filled on every direct insert after the check; `upsert-table-display.mjs`, and `upsert-edit-policy.mjs` checking defaults — both `--check` clean against the live registry. Deployed (`sam deploy`). Expenses (`6a20938`): `household/display.json` — amount in its row's currency, currency and payment method hidden; the edit policy gives them `EUR` and `cash`; the Money panel no longer names them (v6); live schema read checked. Labels and other hidden columns Javear sets later, with the page editor. Item 9 added (AC10). Next: the web's views reading the description (grid, document, drawer) and the formats (item 3).

Item 10 added (sort and filter a grid, AC11). Scope still open to Javear's usability list. **Next (session 3):** the web's views reading the column description and the formats (items 2, 3); then item 10's spec.

**2026-11-29 (session 3).** Defaults checked live: expenses 401 and 402, added on the web, got `EUR` and `cash` from the policy; 375's edit left its `credit` alone (`PGC_ChangeLog` 16–18, one batch). The views read the description (`d210422`, deployed): grid, edit grid, document and drawer leave out a hidden column unless the panel names it, a panel's keys over the description's; `decimals` on currency, percent and number, a plain number with its stored decimals; a new row opens with the policy's `initial`. PROC adding a format's `currency_column` to the read was proposed and declined (Javear): the view layer decides what it reads and how it formats; PROC carries the description only. So a panel naming its columns waits for its schema and asks for the currency column itself (`b15ed86`, deployed); an amount in a currency is edited as the number alone, a typed currency sign dropped. The Money panel lost its own amount format (v7, `b698b6d`). AC2 and AC3 shown live (Javear); the display script's rerun prints "no changes". Item 10's spec approved (Javear): `arch-web-app.md` v0.12 §6.2.1, mock-up `docs/web-app-mockup/grid-sort-filter-v0.12.html` (`e2e9d49`); Settings › Views, a person's presets, added to §4.7 and the backlog. `openapi.yaml` 3.16.0 (`25ea37d`): `ilike`, `NULLS FIRST/LAST`. SERV's two additions built and deployed (`d1b3870`): `ilike`, `NULLS FIRST/LAST`; checked live, `%amazon%` matching all seven Amazon expenses whatever their case, largest first. The column menus built and deployed: `openapi.yaml` 3.17.0 (`997afce`) — a source column's check `values`; PROC sends them (`20d7f72`); the web's column menus, chips and server-side read (`c9c76d4`), a check's values also the editor's drop-down. Live read checked: Shopping in November, largest first — three rows. Sort and filter work on Javear's iPhone (Expenses); AC11's desktop check remains. **Observed defect, to fix with item 4 (Javear):** a document with nothing the edit policy opens — a flashcard deck — still shows Discard and Save (`DocumentView.jsx` draws `.docsave` whatever the schema opens); they belong only where something can be edited. Other panels are read-only by design until items 4 and 6 open them.

**Next (session 4):** item 4 (an entity's grid edits its root table) with the Save/Discard fix, then item 5, then item 6 table by table with Javear.

**2026-11-30 (session 4).** AC11 checked on desktop (Javear) — item 10 done. Item 4 built (web only, no contract change): `canEdit` takes an entity's root table, and the grid saves to `gridTable(schema)` — the root table, as its own rows under its own policy (`POST /sources/{root table}/rows`); PROC's `not_a_table` for an entity stands. The Save/Discard defect fixed (Execution, web renderer): `documentEditable(schema)` — a document draws `.docsave` only where its root or a child opens something. Tests fed the live `GET /sources/{Flashcard,Spendingcategorie}/schema` reads (`tests/fixtures/source-schema-*.json`). Web deployed. Nothing else shows live until item 6 opens the root tables' policies (AC4, AC6). Noted for item 6: `fk_decks_decks` is `ON DELETE CASCADE` — a deck removed takes its sub-decks.

Javear: the Spending categories document makes no sense — a simple reference table, yet registered as an entity (`Spendingcategorie`, its budgets, expenses and recurring expenses joined as children); to settle with item 6. Item 5 built: `openapi.yaml` 3.18.0 (`422 ancestor_cycle`, `AncestorCycle`); SERV `row-writes.mjs` — `selfKeyMoves` (a key registered as referencing its own table), an advisory lock per such table before the rows are locked, `findAncestorCycles` after the writes (a recursive read of the rows above the new parents, walked by the pure `ancestorCycles`), in `saveRows` and `saveEntity`; PROC passes it on; the web names the rows and keeps the edits. The refusal tested through both SERV routes and PROC's. Deployed (`sam deploy`, web); a read of the decks through PROC checked after. The refusal is shown live with item 6, once `parent_id` is open (AC4).

Item 6, flashcards (decision AE; Javear allowed deck delete): `household/edit-policy.json` opens `PGD_Decks` (`title`, `description`, `parent_id`; add, delete) and `PGD_Cards` (`deck_id`, `front`, `back`, `tags`, `category`, `source`; add, delete) — written, the rerun "no changes"; the live schema reads confirm it, no schedule column open, `deck_id` closed inside a deck's document (the parent key) and open in the Cards grid. Both table gates (`PGC_TableMap`) already allowed every write. Every flashcard key cascades: a deck deleted takes its sub-decks, their cards and those cards' `PGD_ReviewLog`; `PGC_ChangeLog` records only the deck. Household Flashcards page (`household/pages.json`, v1): the domain's workflows, Decks (the `Flashcard` entity — a records panel names an entity with `entity`, not `source`), Cards. AC4 and AC5 await Javear's live check.

AC4 shown live (Javear): *Nov 19, 2024* (#2) moved from *Spanish Vocabulary* to *Spanish Grammar* in the Decks grid — `PGC_ChangeLog` 27, `parent_id` 1 → 4, via web; the refusal is tested through the routes, and seen live too: *Nov 19, 2024* set as its own parent in its document, refused (`422 ancestor_cycle`, SERV log 13:04:56), nothing written. AC5: two card edits saved (`PGC_ChangeLog` 30, 31, with the deck's own move, 29, in one document save); a card moved between decks and a card added still to show. AC5 shown live (Javear), on the household Flashcards page's Cards grid: card 22 moved from deck 2 to 3 (`PGC_ChangeLog` 34), *Hola* added (35); a new card takes the database's schedule defaults, no schedule column open. In a deck document at 13:08, *Ruedo* added (32) and card 5 *Freno* deleted (33) — asked Javear whether the delete was meant. The domain page (`/d/flashcards`) has no Cards grid by design (cards are the deck's child table); the household page has.

Spending categories (Javear chose A): the registry's `Spendingcategorie` entity stays — Slack's generic CRUD takes a domain's first `PGC_EntitySchema` row as its record type (`classify-intent.mjs`), and `PGC_DomainHelp` 49 names it — so the domain page still opens a category as a document. Instead the Money page (v8) has a *Spending categories* grid on the table itself (`deleted_at` null, by name), and the edit policy opens `name`, `type` (its check's drop-down), `description`, add — no delete. No backlog item for `create_domain`'s reference-table-as-entity: Novia takes over domain creation (Javear). AC6 awaits Javear's live check.

AC6's first try (Javear): *IBI* (#29, non-discretionary, `PGC_ChangeLog` 36) added in the categories grid, but not offered in the Expenses panel's Category drop-down — a records panel read its foreign keys' rows once, when it loaded (Execution, web page). Fixed for every foreign key, never one table: the choices are read again at each Edit, and a document's each time it opens a record (`readReferences` in `edits.mjs`, `shownReferences` in `query.mjs`); the options shown stay while read again. Tested with the Money › Expenses config and the live schema and categories reads.
AC6 shown live (Javear), after the fix deployed: expense 408 *Spanish Property Tax*, 2 Nov, €68, category *IBI* (29) picked in the Expenses grid — `PGC_ChangeLog` 37; `EUR` and `cash` from the policy's defaults.

Phone items proposed (Javear: phone items before the rest of item 6). Items 7 and 9 withdrawn (Javear): the scrolling was learned, not broken — the page scrolls from its side, a grid from inside. Order: item 8, then item 1.

Item 8 built: a `multi_select` field is a list of tick boxes (`gates/Input.jsx`, `.picks`), each label wrapping, the list scrolling only downwards past 16rem; the answer is unchanged. Tested by drawing `process_receipt`'s real alias gate (`PGC_UiMessage` 681, `tests/fixtures/gate-process-receipt-aliases.json`) through `Gate`. AC9 awaits Javear's check on desktop and iPhone, at the next receipt.

Item 1 built (decision AF): a `text` column in an edit grid — a table's or a document's child grid — is one text area showing one line; focused, the same element opens over the page anchored to its cell (`records/LongText.jsx`, `longTextPlace` in `edits.mjs`), at least 22rem wide, a phone's full width; Enter a new line, Escape or leaving closes it. One element, so a phone's keyboard stays up; reached by the grid's keys, its text is not selected whole. Tested with the live Cards schema read and the Cards panel. AC1 awaits Javear on desktop and iPhone. iPhone shown (Javear): card 4's back lengthened and saved — `PGC_ChangeLog` 38; desktop remains.

Item 6, budgets and recurring expenses (Javear: no budget adds, recurring delete allowed, Money panels). `PGD_Budgets`: `planned_amount`, `notes` open; `year`, `month`, `category_id` closed — the key `edit_budget`, `import_budget_spreadsheet` and the report upsert on, with no unique constraint behind it, so no web adds (`edit_budget` creates months); no delete (soft-delete table). `PGD_RecurringExpenses` (written by no workflow; the report reads it): `title`, `amount`, `category_id`, `frequency`, `next_due_date`, `payment_method`, `description` open; `currency` closed with the policy default `EUR` (the database's is `USD`); add and delete. `household/display.json`: both currencies hidden, amounts in their row's currency, labels Planned, Category, Next due. Money page v9: Recurring expenses and Budgets grids. All three scripts `--check` clean, written, reruns "no changes"; the live schema reads confirm.

Inventory (item 6): Javear allowed `quantity` changes. `review_inventory`'s decay is quantity − rate × days since `quantity_as_of`, and its own edit resets the anchor — so a web edit of `quantity` must too. Built generically, spec first (`arch-web-app.md` §6.4.2, arch-home-brain §4.8, arch-data): a policy column's entry may be `{ "stamp": "<timestamptz column>" }` — open, and the stamp set to the save's time by PROC after the check, on every update and new row that sets the column (grid, document root, child rows); the browser may not send it. `edit-policy.mjs` `stampsOf`, `withStamps`, `filledWrites`; `upsert-edit-policy.mjs` checks each stamp against the live registry (a timestamptz of the table, not the system's, not open, not itself, not a parent key). Tested against the live `PGD_Inventory` registry row and through PROC's save routes.
Deployed (`sam deploy`). Inventory policy written: items — `name`, `description`, `quantity` (stamping `quantity_as_of`), `category_id`, `item_type`, `target_quantity`, `location`, `expiry_date`, `condition`, `notes`, add and delete; `unit` and the learned columns closed; aliases (the item's child table, in its document) — `alias_name`, add, delete; inventory categories — `name`, `description`, add, delete. Inventory page v4: *Items* reads the `Inventory` entity, so an item opens as a document with its aliases; an *Inventory categories* grid. Scripts `--check` clean, written, rerun "no changes"; live schema reads confirm.
The stamp shown live (Javear): popcorn (#13) quantity 0 → 1 in the Items grid, `quantity_as_of` 19 Nov → the save's time, one save — `PGC_ChangeLog` 41.

Ingredients (Javear): `PGD_Ingredients.name` open, add — no delete (recipe lines cascade on it), no household page (a grid on Domains › Recipes). Written, rerun "no changes", live schema confirms. Item 6 done: flashcards, spending categories, budgets, recurring expenses, inventory with its aliases and categories, ingredients.

AC1 confirmed on the PC (Javear), with the iPhone edit (`PGC_ChangeLog` 38) before it; the log holds no text change from the PC — its only save since, 42–48, set seven inventory items untracked — so the desktop check rests on Javear's word.

## Outcome — closed 2026-11-30

**The web is comfortable for everyday editing.** Javear edits his flashcards, money tables and
inventory from the browser, on his PC and his iPhone. A long text opens larger where he taps it. Each
column shows the label and format the household set once for every view. A grid sorts and filters on
the server across every page. A deck moves under another, and a deck made its own ancestor is refused.
A category added in its own grid is offered at once in an expense's drop-down. An inventory quantity
corrected on the web keeps the stock decay counting from the correction.

**ACs:** AC1–AC6, AC8, AC11 met, every live one shown by Javear and read back from `PGC_ChangeLog`
(AC1's desktop half on his word). **AC9 is built and tested against a real alias gate, its live check
waiting for the next receipt.** AC7 and AC10 withdrawn with items 7 and 9: no defect, the scrolling
learned rather than broken.

**Built:** `PGC_Schema.display` and `PGC_EditPolicy.defaults` (`addColumn`), `household/display.json`
and its upsert script, `describeColumn` behind both source reads, and the formats (currency with its
row's currency column, percent, number, date). Sort and filter from a grid's column menus, on the
server (`ilike`, `NULLS FIRST/LAST`, a column's check `values`). An entity's grid edits its root
table. SERV refuses a row made its own ancestor in a self-referencing table (`422 ancestor_cycle`, a
table lock and a walk after the writes). A foreign key's choices are read again at each Edit and each
document opened. A pick-several field is a list of tick boxes. A long text is one line that opens over
its cell (`LongText.jsx`). The edit policy's **stamp**: a column opened as
`{ "stamp": "<timestamptz column>" }` has that column set to the save's time by PROC (§6.4.2). Save
and Discard drawn only where a document opens something. The household's policy now opens decks,
cards, spending categories, budgets, recurring expenses, inventory items with their aliases and
categories, and ingredients; Flashcards page v1, Money v9, Inventory v4. Spec 3.14.2 → 3.18.0. Unit
tests 2178 → 2350.

**Stays out:** the registry's `Spendingcategorie` entity (Slack's generic CRUD takes a domain's first
entity row as its record type; changing it is a deliberate artifact change, not this sprint's);
`create_domain`'s reference-table-as-entity (Novia takes over domain creation); budgets added on the
web (their year/month/category key has no unique constraint behind it).

## Retro

**What went right.**

*Every live check was read back from the change log, not taken from the screen.* Twice that caught
what the screen did not say: the "moved card" that was a deck moving twice inside one document save,
and an IBI expense picked but never saved. The second exposed a real defect (below).

*Decisions came with their cost, and the costs moved them.* Items 7 and 9 were dropped rather than
built once the change was shown to cost the phone grid its sticky headings and Javear found nothing
broken. Quantity was opened only after reading `review_inventory`'s decay, which showed a web edit
would have silently corrupted the next decay; the stamp exists because that was checked first.

*Last sprint's lesson on tests held.* View tests were fed live reads — the Money panel's config, the
Flashcard, Expenses, Cards and Inventory schema reads, the spending categories rows, `process_receipt`'s
real alias gate. Every refusal (`ancestor_cycle`, the stamp sent by the browser) was tested through
its route.

*The page contract's validator was right.* A Decks panel written with `source` for an entity was
refused by `upsert-page.mjs --check`, and the fix was the config, not the check.

**What went wrong, and what it says.**

*A decision promised behaviour across two panels that nothing checked.* Decision AD said a reference
row added in its own grid "is then offered" in another panel's drop-down; each panel read its
foreign keys' rows once, when it loaded, so AC6's first try failed. Sprint 19's lesson was to test
"the order of events a person can cause" — applied within a panel, not across two.
**When a decision promises an effect in another panel, the test is the sequence across both: add here,
then choose there.**

*A registry change was recommended before its readers were listed.* Removing the `Spendingcategorie`
entity was recommended, then withdrawn once `classify-intent.mjs` was found taking a domain's first
entity row as Slack's record type. **Before recommending a change to a registry row, list everything
that reads it, in code and in live data.**

*A scope item named a mechanism instead of the symptom.* Item 9 stated that a workflow panel's buttons
shared a capped `.pbody`; the code had no such box, and the symptom was a scrolling habit.
**A scope item records what the person saw; the mechanism is confirmed in the code before it is written
down.**

*A fixture captured before the state it models went stale.* The Cards schema was captured before the
policy opened any card column, and the first long-text test drew no editors. **Capture a live read for
a test after the state it is meant to show exists.**

