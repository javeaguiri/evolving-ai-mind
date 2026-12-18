# household/

This household's own artifacts: content that names its domains, tables and workflows, and so
must never sit with the system seeds in `src/serv/templates/pgc/seeds/` (`MISTRAL.md`: user domain
data never appears in system artifacts). Committed so it is versioned and reviewable.

| File | Written to | By |
|---|---|---|
| `pages.json` | The record of `PGC_Page` — the web app's household pages (`docs/arch-web-app.md` §2.3, §4.2). The pages live in the database and are made and changed on the web (the page editor, §4.2.1); this file is pulled from it, each page with the `version` it was pulled at | `node dev_scripts/pull-page.mjs` writes it from the database. `node dev_scripts/upsert-page.mjs household/pages.json` writes it back, and refuses a page changed on the web since the pull (`--check` to validate and write nothing) |
| `domains.json` | `PGC_DomainHelp.display` — each domain's name in the web app's *Domains* menu (`docs/arch-web-app.md` §3.1) | `node dev_scripts/upsert-domain-display.mjs household/domains.json` (`--check` to compare with the live rows and write nothing) |
| `edit-policy.json` | `PGC_EditPolicy` — per table, the columns the web may change directly, and whether it may add and delete rows (`docs/arch-home-brain.md` §4.8). A table not listed is read-only | `node dev_scripts/upsert-edit-policy.mjs household/edit-policy.json` (`--check` to validate against the live registry and write nothing) |
