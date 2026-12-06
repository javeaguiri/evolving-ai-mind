// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/records/LongText.jsx
//
// A long text cell of an edit grid (docs/arch-web-app.md §6.1, decision AF): one line in the grid;
// focused when its text does not fit that line, or typed past its edge, the same text area opens
// larger over the page, anchored to its cell — on a phone the width of the screen. Enter is a new line; Escape closes it, leaving the cell focused, and so
// does leaving it. One element throughout, so focus never moves and a phone's keyboard stays up.
// Closed, the grid's keys move between cells as from any other. Shown and not edited, a long text
// is two lines at most (ShownLongText, §6.2.2).

import { useCallback, useEffect, useRef, useState } from 'react';
import { longTextPlace, fitsCell, hoverTipPlace } from './edits.mjs';

const PHONE = '(max-width: 640px)';

/**
 * @param {object} props
 * @param {{ name: string, label: string }} props.field
 * @param {string} props.value
 * @param {number} [props.fit]   The characters its column is drawn to fit (longTextFit)
 * @param {string} [props.problem]
 * @param {boolean} [props.disabled]
 * @param {(text: string) => void} props.onChange
 * @param {{ 'data-cell': string, onKeyDown: (e: object) => void }} props.inputProps  The grid's keys, while closed
 */
export function LongText({ field, value, fit = 0, problem, disabled, onChange, inputProps }) {
  const holder = useRef(null);
  const [at, setAt] = useState(null);   // where the open text area sits; null while closed

  const place = useCallback(() => {
    if (!holder.current) return;
    const phone = typeof window.matchMedia === 'function' && window.matchMedia(PHONE).matches;
    setAt(longTextPlace(holder.current.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, phone));
  }, []);

  const open = at !== null;
  useEffect(() => {
    if (!open) return undefined;
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
  }, [open, place]);

  const onKeyDown = e => {
    if (!open) { inputProps.onKeyDown(e); return; }
    if (e.key === 'Escape') { e.preventDefault(); setAt(null); }
  };

  return (
    <div ref={holder} className="ltwrap" style={{ '--lt-fit': `${fit}ch` }}>
      <textarea id={`f-${field.name}`} name={field.name} aria-label={field.label} aria-invalid={problem ? true : undefined} aria-expanded={open}
        data-cell={inputProps['data-cell']} className={open ? 'cell longtext open' : 'cell longtext'} rows={open ? 8 : 1} value={value}
        disabled={disabled} spellCheck
        style={open ? { insetBlockStart: `${at.top}px`, insetInlineStart: `${at.left}px`, inlineSize: `${at.width}px` } : undefined}
        onFocus={e => { if (!fitsCell(e.target.value, e.target)) place(); }} onBlur={() => setAt(null)} onKeyDown={onKeyDown}
        onChange={e => { onChange(e.target.value); if (!open && !fitsCell(e.target.value, e.target)) place(); }} />
    </div>
  );
}

/**
 * A long text shown, not edited (§6.2.2): at most two lines, ending in … when there is more, its
 * column drawn to fit its text as an edited one is. The whole text is read where the row opens;
 * on desktop, when the text is cut, a mouse resting on it shows it whole in a box of its own,
 * narrower than the browser's and wrapping (hoverTipPlace).
 *
 * @param {object} props
 * @param {string} props.text
 * @param {number} [props.fit]  The characters its column is drawn to fit (longTextFit)
 */
export function ShownLongText({ text, fit = 0 }) {
  const box = useRef(null);
  const [at, setAt] = useState(null);   // where the hover box sits; null while hidden
  const hide = useCallback(() => setAt(null), []);
  useEffect(() => {
    if (!at) return undefined;
    window.addEventListener('scroll', hide, true);
    return () => window.removeEventListener('scroll', hide, true);
  }, [at, hide]);
  if (text === '' || text === null || text === undefined) return null;

  const show = e => {
    const el = box.current;
    if (e.pointerType !== 'mouse' || !el || el.scrollHeight <= el.clientHeight) return;   // a touch opens the row; a whole text needs no box
    setAt(hoverTipPlace(el.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }));
  };
  const place = at && ('top' in at ? { left: `${at.left}px`, top: `${at.top}px` } : { left: `${at.left}px`, bottom: `${at.bottom}px` });
  return (
    <>
      <div ref={box} className="lt" style={{ '--lt-fit': `${fit}ch` }} onPointerEnter={show} onPointerLeave={hide}>{text}</div>
      {at && <div className="lttip" role="tooltip" style={place}>{text}</div>}
    </>
  );
}
