// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/panels/PageBody.jsx
//
// A page's panels (docs/arch-web-app.md §4.2), laid out in a grid by width; a phone stacks them in
// order, full width. Each is its kind inside the frame; a summary's chart and metric widgets are
// Phase 1 and draw the frame alone. A minds_eye panel is her region on its topic. Each panel draws
// inside its own error boundary: one that fails shows its error in its frame, never a blank page.

import { useTranslation }     from 'react-i18next';
import { resolveLanguageMap } from '../../../../shared/language-map.mjs';
import { RecordsPanel }       from './RecordsPanel.jsx';
import { WorkflowPanel }      from './WorkflowPanel.jsx';
import { ReportPanel }        from './ReportPanel.jsx';
import { MindsEyePanel }      from './MindsEyePanel.jsx';
import { PanelFrame }         from './PanelFrame.jsx';
import { PanelBoundary }      from './PanelBoundary.jsx';
import { PanelEditContext }   from './PanelFrame.jsx';

/**
 * @param {object} props
 * @param {string} props.pageKey
 * @param {object[]} props.panels   The page's panels, as GET /pages sends them
 * @param {object} props.context    { api, domains, locale, timeZone, onSignInRequired }
 * @param {(panel: object, index: number) => object} [props.edit]  While the page is edited: each
 *        panel's { controls, problems } (PanelEditContext)
 */
export function PageBody({ pageKey, panels, context, edit }) {
  const { i18n } = useTranslation();
  return (
    <div className="panels">
      {panels.map((panel, index) => {
        const title = resolveLanguageMap(panel.title ?? '', i18n.language);
        // Keyed by its config too: a panel whose settings change draws afresh from them.
        return (
          <PanelEditContext.Provider key={`${panel.id}\n${JSON.stringify(panel.config)}`} value={edit ? edit(panel, index) : null}>
            <PanelBoundary title={title} width={panel.width}>
              {panelOf(pageKey, panel, title, context)}
            </PanelBoundary>
          </PanelEditContext.Provider>
        );
      })}
    </div>
  );
}

/** A panel by its kind; a kind not yet drawn is its frame alone. */
function panelOf(pageKey, panel, title, context) {
  if (panel.kind === 'records') {
    return <RecordsPanel pageKey={pageKey} panel={panel} title={title} context={context} />;
  }
  if (panel.kind === 'workflow') {
    return <WorkflowPanel panel={panel} title={title} context={context} />;
  }
  if (panel.kind === 'summary' && panel.config?.widget === 'report') {
    return <ReportPanel panel={panel} title={title} context={context} />;
  }
  if (panel.kind === 'minds_eye') {
    return <MindsEyePanel panel={panel} title={title} context={context} />;
  }
  return <PanelFrame title={title} width={panel.width} />;
}
