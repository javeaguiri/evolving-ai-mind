// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/records/ColumnGrip.jsx
//
// The handle on a grid heading's end edge (docs/arch-web-app.md §6.2.2): dragged, or moved by
// the left and right arrow keys, it widens or narrows its column. Desktop only — styles.css
// draws none on a phone. Each heading of the row carries its column's name in `data-col`, so the
// widths the columns were drawn at are read when the drag begins (widths.mjs).

import { useTranslation } from 'react-i18next';
import { dragWidth, KEY_STEP } from './widths.mjs';

/** Every column's drawn width in the heading's row, by name. */
function drawnWidths(th) {
  return Object.fromEntries([...th.parentElement.children].filter(h => h.dataset.col).map(h => [h.dataset.col, h.getBoundingClientRect().width]));
}

const isRtl = th => getComputedStyle(th).direction === 'rtl';

/**
 * @param {object} props
 * @param {string} props.column  The column's name
 * @param {string} props.label   Its heading, as shown
 * @param {(column: string, width: number, drawn: Record<string, number>) => void} props.onResize
 */
export function ColumnGrip({ column, label, onResize }) {
  const { t } = useTranslation();

  const onPointerDown = e => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const grip  = e.currentTarget;
    const th    = grip.closest('th');
    const drawn = drawnWidths(th);
    const from  = drawn[column];
    const start = e.clientX;
    const rtl   = isRtl(th);
    grip.setPointerCapture?.(e.pointerId);
    grip.classList.add('dragging');
    const move = ev => onResize(column, dragWidth(from, ev.clientX - start, rtl), drawn);
    const end  = () => {
      grip.classList.remove('dragging');
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', end);
      grip.removeEventListener('pointercancel', end);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
  };

  const onKeyDown = e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const th    = e.currentTarget.closest('th');
    const drawn = drawnWidths(th);
    const wider = (e.key === 'ArrowRight') !== isRtl(th);
    onResize(column, dragWidth(drawn[column], wider ? KEY_STEP : -KEY_STEP), drawn);
  };

  return (
    <span className="grip" role="separator" aria-orientation="vertical" tabIndex={0} aria-label={t('records.widen', { column: label })}
      onPointerDown={onPointerDown} onKeyDown={onKeyDown} onClick={e => e.stopPropagation()} />
  );
}
