// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// tests/unit/serv-entity-dates.test.mjs
//
// Sprint 22: an Inventory item's document showed Purchase date as [object Object]. SERV's
// stripVectors copied every object in an entity read, and a date column comes back from pg as a
// Date, which has no own keys — so every date and timestamp on an entity's root row read as {}.
// The row is shaped as pg returns PGD_Inventory item 2 (its date columns as Dates, its vector as
// the raw string pg returns without a type parser).

import { describe, it } from 'node:test';
import assert           from 'node:assert/strict';

import { stripVectors } from '../../src/serv/entity.mjs';

describe('stripVectors — an entity read keeps its dates', () => {
  const row = {
    id: 2, name: 'Ground Coffee Natural Roast',
    purchase_date: new Date('2026-11-05T00:00:00.000Z'),
    created_at: new Date('2026-08-10T12:40:02.118Z'),
    quantity_as_of: new Date('2026-11-06T09:28:21.478Z'),
    name_embedding: '[0.0123,-0.0456,0.0789]',
    inventoryalias: [{ alias_name: 'CAFE GRAN NAT', inventory_id: 2, alias_name_embedding: '[0.1,0.2]' }],
  };

  it('a date stays a date, and is written as its ISO text', () => {
    const out = stripVectors(row);
    assert.ok(out.purchase_date instanceof Date);
    assert.deepEqual(JSON.parse(JSON.stringify(out)).purchase_date, '2026-11-05T00:00:00.000Z');
    assert.deepEqual(JSON.parse(JSON.stringify(out)).quantity_as_of, '2026-11-06T09:28:21.478Z');
  });

  it('vectors are still removed, from the root and from its children', () => {
    const out = stripVectors(row);
    assert.equal('name_embedding' in out, false);
    assert.deepEqual(out.inventoryalias, [{ alias_name: 'CAFE GRAN NAT', inventory_id: 2 }]);
  });
});
