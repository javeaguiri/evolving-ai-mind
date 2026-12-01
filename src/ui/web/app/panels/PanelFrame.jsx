// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/panels/PanelFrame.jsx
//
// A panel's frame (docs/arch-web-app.md §4.2): its title, its width on the page's grid, the tools
// in its header, and its kind inside. While its page is being edited (§4.2.1) the page editor
// hands the frame, through PanelEditContext, the controls that arrange it and the problems a
// refused save named on it; the panel goes on drawing its data, but its own controls rest — a
// disabled fieldset — so nothing on it writes until the page is saved or discarded.

import { createContext, useContext } from 'react';

/** { controls, problems } while the page is edited; null otherwise. */
export const PanelEditContext = createContext(null);

const WIDTH_CLASS = { '1/3': 'w-third', '1/2': 'w-half', '2/3': 'w-two-thirds', full: 'w-full' };

/**
 * The frame. `tools` sit in the header, after the title.
 *
 * @param {object} props
 * @param {string} props.title
 * @param {string} props.width
 */
export function PanelFrame({ title, width, tools, children }) {
  const edit = useContext(PanelEditContext);
  const problems = edit?.problems ?? [];
  return (
    <section className={`panel ${WIDTH_CLASS[width] ?? 'w-full'}${edit ? ' editing' : ''}${problems.length ? ' refused' : ''}`} aria-label={title || undefined}>
      <div className="phead">
        <h2>{title}</h2>
        {edit ? tools && <fieldset className="rest" disabled>{tools}</fieldset> : tools}
        {edit?.controls}
      </div>
      {problems.length > 0 && <ul className="msg error problems" role="alert">{problems.map(m => <li key={m}>{m}</li>)}</ul>}
      {edit ? <fieldset className="rest body" disabled>{children}</fieldset> : children}
    </section>
  );
}
