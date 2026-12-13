// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// tests/unit/gate-paging.test.mjs
//
// A long pick-several field paged by Slack itself, its picks kept across pages as the gate's draft
// (docs/arch-web-app.md §5.4). Fed review_inventory's live browse gate (PGC_UiMessage 1168) with its
// field given every Regular item, as the workflow will give it once it pages nothing. The renderer
// and /proc are read through their real functions; nothing here names what the items are.

import { describe, it } from 'node:test';
import assert           from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { dialogToBlocks, gatePageDialog, PICK_BOX_LIMIT, PICK_PAGE_SIZE } from '../../src/ui/slackbot/callback.mjs';
import { collectShownChoices, collectFormValues, FORM_BLOCK_PREFIX, FORM_PAGER_PREFIX } from '../../src/ui/slackbot/form-fields.mjs';
import { pageGateMessage } from '../../src/ui/slackbot/interactive.mjs';
import { withPage } from '../../src/shared/form-changes.mjs';
import { heldValues } from '../../src/proc/run-workflow.mjs';

const LIVE   = JSON.parse(readFileSync(new URL('../fixtures/gate-review-inventory-pick.json', import.meta.url), 'utf8'));
const RUN    = 1151;
const FIELD  = 'selected_ids';
const whole  = () => ({
  ...LIVE.gate.dialog,
  fields: LIVE.gate.dialog.fields.map(f => (f.name === FIELD ? { ...f, options: LIVE.wholeSet } : f)),
});
const box     = blocks => blocks.find(b => b.block_id === `${FORM_BLOCK_PREFIX}${RUN}::${FIELD}`);
const pager   = blocks => blocks.find(b => b.block_id === `${FORM_PAGER_PREFIX}${RUN}::${FIELD}`);
const texts   = blocks => blocks.filter(b => b.type === 'context').map(b => b.elements[0].text);
const N       = LIVE.wholeSet.length;
const LAST    = Math.ceil(N / PICK_PAGE_SIZE) - 1;

// What Slack sends back for a click on a message drawn from these blocks, with these boxes ticked.
function click(blocks, ticked, buttonValue) {
  const values = {};
  for (const b of blocks.filter(x => x.type === 'input')) {
    const name = b.block_id.slice(b.block_id.indexOf('::') + 2);
    values[b.block_id] = { form_value: { type: b.element.type, selected_options: (ticked[name] ?? []).map(v => ({ value: v })) } };
  }
  return { payload: { channel: { id: 'C1' }, user: { id: 'U1' }, container: { message_ts: '111.222' }, message: { blocks }, state: { values } }, buttonValue };
}

describe('Slack pages a pick-several field past its box (§5.4), on review_inventory\'s live gate', () => {

  it('the live gate as sent today, 50 choices, is drawn as it always was: one box, no pager', () => {
    const blocks = dialogToBlocks(LIVE.gate.dialog, RUN, 'form');
    assert.equal(box(blocks).element.options.length, 50);
    assert.equal(pager(blocks), undefined);
    assert.ok(!texts(blocks).some(t => t.startsWith('*Picked')));
  });

  it(`every item in one field: ${PICK_PAGE_SIZE} a page, the box never past ${PICK_BOX_LIMIT}, Next only on the first page and Prev only on the last`, () => {
    assert.ok(N > PICK_BOX_LIMIT, 'the live set is past the box');
    const first = dialogToBlocks(whole(), RUN, 'form');
    assert.deepEqual(box(first).element.options.map(o => o.value), LIVE.wholeSet.slice(0, PICK_PAGE_SIZE).map(o => o.value));
    assert.ok(texts(first).includes(`Items 1–${PICK_PAGE_SIZE} of ${N}`));
    assert.ok(texts(first).includes('*Picked (0):* none yet'));
    assert.deepEqual(pager(first).elements.map(e => e.text.text), ['Next ›']);

    const last = dialogToBlocks(whole(), RUN, 'form', { [FIELD]: LAST });
    assert.equal(box(last).element.options.length, N - LAST * PICK_PAGE_SIZE);
    assert.ok(texts(last).includes(`Items ${LAST * PICK_PAGE_SIZE + 1}–${N} of ${N}`));
    assert.deepEqual(pager(last).elements.map(e => e.text.text), ['‹ Prev']);
    assert.ok(dialogToBlocks(whole(), RUN, 'form', { [FIELD]: 99 }).length, 'a page past the end is drawn as the last');
  });

  it('a pager button carries the gate, the page asked and every paged field\'s page — and no action, so it is never taken for an answer', () => {
    const value = JSON.parse(pager(dialogToBlocks(whole(), RUN, 'form', { [FIELD]: 1 })).elements[1].value);
    assert.deepEqual(value, { workflowRunId: RUN, gateId: LIVE.gate.dialog.gate_id, page: { field: FIELD, to: 2 }, pages: { [FIELD]: 2 } });
    assert.equal(value.action, undefined);
  });

  it('the gate\'s own buttons are drawn as the workflow wrote them, whatever they do with the picks', () => {
    const labels = blocks => blocks.filter(b => b.type === 'actions' && !b.block_id?.startsWith(FORM_PAGER_PREFIX)).flatMap(b => b.elements.map(e => e.text.text));
    assert.deepEqual(labels(dialogToBlocks(whole(), RUN, 'form')), labels(dialogToBlocks(LIVE.gate.dialog, RUN, 'form')));
  });

  it('paged back and forth, every pick is kept: held as the draft, named above the box by its label, ticked on its own page', () => {
    const v = i => LIVE.wholeSet[i].value;
    // The gate opens with nothing picked; the draft starts from what it opened on.
    const frame = { gate_id: LIVE.gate.dialog.gate_id, draft: { gate_id: LIVE.gate.dialog.gate_id, formValues: { [FIELD]: [], remove_ids: [] } } };

    // Page 1: tick two, Next.
    let blocks = dialogToBlocks(whole(), RUN, 'form');
    let { payload, buttonValue } = click(blocks, { [FIELD]: [v(0), v(3)] }, JSON.parse(pager(blocks).elements[0].value));
    let msg = pageGateMessage(buttonValue, payload, 't');
    assert.equal(msg.action, 'page_gate');
    assert.deepEqual(msg.responseData.shown[FIELD], LIVE.wholeSet.slice(0, PICK_PAGE_SIZE).map(o => o.value));
    frame.draft.formValues = withPage(heldValues(frame), msg.responseData.formValues, msg.responseData.shown);
    assert.deepEqual(frame.draft.formValues[FIELD], [v(0), v(3)]);

    // Page 2 drawn from the draft: both named above, neither in this page's box.
    blocks = dialogToBlocks(gatePageDialog(whole(), frame.draft.formValues), RUN, 'form', msg.pages);
    assert.ok(texts(blocks).some(t => t.startsWith('*Picked (2):*') && t.includes(LIVE.wholeSet[0].label.replace(/&/g, '&amp;'))));
    assert.equal(box(blocks).element.initial_options, undefined);
    // Tick one here, then Prev.
    ({ payload, buttonValue } = click(blocks, { [FIELD]: [v(60)] }, JSON.parse(pager(blocks).elements[0].value)));
    msg = pageGateMessage(buttonValue, payload, 't');
    frame.draft.formValues = withPage(heldValues(frame), msg.responseData.formValues, msg.responseData.shown);
    assert.deepEqual(frame.draft.formValues[FIELD], [v(0), v(3), v(60)]);

    // Back on page 1: its two picks open ticked; untick one, then answer from here.
    blocks = dialogToBlocks(gatePageDialog(whole(), frame.draft.formValues), RUN, 'form', msg.pages);
    assert.deepEqual(box(blocks).element.initial_options.map(o => o.value), [v(0), v(3)]);
    ({ payload } = click(blocks, { [FIELD]: [v(3)] }));
    const answer = withPage(heldValues(frame), collectFormValues(payload.state.values), collectShownChoices(payload.message.blocks));
    assert.deepEqual(answer[FIELD], [v(60), v(3)], 'every pick from every page, the one unticked gone');
  });

  it('heldValues: a draft is the gate\'s own only; a draft left by another gate is not read', () => {
    assert.deepEqual(heldValues({ gate_id: 'g2', draft: { gate_id: 'g2', formValues: { a: ['1'] } } }), { a: ['1'] });
    const fresh = heldValues({ gate_id: 'g2', draft: { gate_id: 'g1', formValues: { a: ['1'] } },
      step_ref: { gate_type: 'form', fields: [{ name: 'a', type: 'multi_select', options: [{ label: 'One', value: '1' }] }], options: [] }, local_state: {} });
    assert.deepEqual(fresh, { a: [] });
  });
});

describe('withPage — one page put together with the picks held (§5.4)', () => {
  it('keeps picks from other pages, takes this page\'s ticks for its own choices, and other fields as sent', () => {
    const held = { picks: ['1', '7', '9'], note: 'old' };
    assert.deepEqual(withPage(held, { picks: ['2'], note: 'new' }, { picks: ['1', '2', '3'] }), { picks: ['7', '9', '2'], note: 'new' });
  });
  it('an unpaged form: everything shown, so the answer is what was ticked', () => {
    assert.deepEqual(withPage({ picks: ['1'] }, { picks: ['2'] }, { picks: ['1', '2'] }), { picks: ['2'] });
  });
  it('a tick that is not among this page\'s choices is not taken', () => {
    assert.deepEqual(withPage({}, { picks: ['5'] }, { picks: ['1'] }), { picks: [] });
  });
});

// ---------------------------------------------------------------------------
// A long single-pick list (§5.4): Slack pages each table of a list_selection gate by itself. Fed a
// live list gate (PGC_UiMessage 553, as sent) and the same row shape given all 215 inventory rows.
// ---------------------------------------------------------------------------

describe('Slack pages a long single-pick list itself (§5.4)', async () => {
  const { LIST_PAGE_CHARS, listPageKey } = await import('../../src/ui/slackbot/callback.mjs');
  const { LIST_PAGER_PREFIX }            = await import('../../src/ui/slackbot/form-fields.mjs');
  const { matchListSelection }           = await import('../../src/proc/run-workflow.mjs');
  const ONE    = JSON.parse(readFileSync(new URL('../fixtures/gate-list-pick-one.json', import.meta.url), 'utf8'));
  const RUN1   = 1077;
  const withRows = rows => ({ ...ONE.gate.dialog, fields: ONE.gate.dialog.fields.map(f => (f.type === 'list' ? { ...f, items: rows } : f)) });
  const tables = blocks => blocks.filter(b => b.type === 'markdown' && /^\| /m.test(b.text)).map(b => b.text);
  const ids    = text => text.split('\n').filter(l => /^\| \d/.test(l)).map(l => Number(l.split('|')[1]));
  const lpager = (blocks, table = '') => blocks.find(b => b.block_id === `${LIST_PAGER_PREFIX}${RUN1}::${table}`);
  const KEY    = listPageKey(undefined);

  it('the live list as sent, 61 rows, is drawn whole as it always was: no pager, nothing withheld', () => {
    const blocks = dialogToBlocks(ONE.gate.dialog, RUN1, 'list_selection');
    assert.equal(lpager(blocks), undefined);
    assert.equal(ids(tables(blocks).join('\n')).length, ONE.gate.dialog.fields.find(f => f.type === 'list').items.length);
  });

  it('every row reached across the pages, in order and none twice, each page within its characters, every page with the same columns', () => {
    const all = ONE.wholeSet.map(r => r.id);
    const first = dialogToBlocks(withRows(ONE.wholeSet), RUN1, 'list_selection');
    const last  = JSON.parse(lpager(first).elements.at(-1).value).pages[KEY];
    assert.ok(last === 1, 'Next asks for the second page');
    const seen = [], heads = new Set();
    let page = 0, blocks = first;
    for (;;) {
      const [table] = tables(blocks);
      assert.ok(table.length <= LIST_PAGE_CHARS, `page ${page} is ${table.length} characters`);
      assert.doesNotMatch(blocks.map(b => b.text ?? '').join('\n'), /more rows not shown/);
      heads.add(table.split('\n')[0]);
      const here = ids(table);
      seen.push(...here);
      assert.ok(blocks.some(b => b.type === 'context' && b.elements[0].text === `Rows ${seen.length - here.length + 1}–${seen.length} of ${all.length}`));
      const buttons = lpager(blocks).elements.map(e => e.text.text);
      const next = lpager(blocks).elements.find(e => e.text.text === 'Next ›');
      if (!next) { assert.deepEqual(buttons, ['‹ Prev']); break; }
      assert.deepEqual(buttons, page === 0 ? ['Next ›'] : ['‹ Prev', 'Next ›']);
      page = JSON.parse(next.value).pages[KEY];
      blocks = dialogToBlocks(withRows(ONE.wholeSet), RUN1, 'list_selection', { [KEY]: page });
    }
    assert.deepEqual(seen, all);
    assert.equal(heads.size, 1, 'one header on every page');
    assert.ok(page >= 1, `paged into ${page + 1} pages`);
  });

  it('the pager sits between the table and its ID box, and the gate\'s own buttons are drawn as the workflow wrote them', () => {
    const blocks = dialogToBlocks(withRows(ONE.wholeSet), RUN1, 'list_selection', { [KEY]: 1 });
    const at = id => blocks.findIndex(b => b.block_id === id);
    assert.ok(at(`${LIST_PAGER_PREFIX}${RUN1}::`) < blocks.findIndex(b => b.block_id?.startsWith('list_select_input_')));
    const own = bs => bs.filter(b => b.type === 'actions' && !b.block_id?.startsWith(LIST_PAGER_PREFIX)).flatMap(b => b.elements.map(e => e.text.text));
    assert.deepEqual(own(blocks), own(dialogToBlocks(ONE.gate.dialog, RUN1, 'list_selection')));
  });

  it('a page click carries no action and holds nothing: page_gate with no form values and no choices', () => {
    const blocks = dialogToBlocks(withRows(ONE.wholeSet), RUN1, 'list_selection');
    const value  = JSON.parse(lpager(blocks).elements[0].value);
    assert.deepEqual(value, { workflowRunId: RUN1, gateId: ONE.gate.dialog.gate_id, page: { field: KEY, to: 1 }, pages: { [KEY]: 1 } });
    const msg = pageGateMessage(value, { channel: { id: 'C1' }, user: { id: 'U1' }, container: { message_ts: '1.2' }, message: { blocks }, state: { values: {} } }, 't');
    assert.deepEqual(msg.responseData, { formValues: {}, shown: {} });
  });

  it('an id typed on any page is matched against every row of the gate — the answer an unpaged gate gives', () => {
    const lastRow = ONE.wholeSet.at(-1);
    const { item } = matchListSelection(ONE.wholeSet, String(lastRow.id), '');
    assert.equal(item.id, lastRow.id);
  });

  it('two tables in one list page each by itself, a click on one keeping the other where it is', () => {
    const rows = ['PGD_A', 'PGD_B'].flatMap(table => ONE.wholeSet.map(r => ({ ...r, responseData: { table } })));
    const blocks = dialogToBlocks(withRows(rows), RUN1, 'list_selection', { [listPageKey('PGD_A')]: 1 });
    const b = JSON.parse(lpager(blocks, 'PGD_B').elements[0].value);
    assert.deepEqual(b.pages, { [listPageKey('PGD_A')]: 1, [listPageKey('PGD_B')]: 1 });
    assert.ok(lpager(blocks, 'PGD_A').elements.some(e => e.text.text === '‹ Prev'));
  });
});
