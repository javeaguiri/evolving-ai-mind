// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/panels/PanelBoundary.jsx
//
// One panel's failure stays in its frame (docs/arch-web-app.md §4.2, §9): an error while a panel
// draws is caught by ErrorBoundary, and the panel draws its frame with the error's message, while the
// rest of the page draws normally.

import { useTranslation }     from 'react-i18next';
import { ErrorBoundary }      from '../ErrorBoundary.jsx';
import { PanelFrame }         from './PanelFrame.jsx';

export function PanelFailed({ title, width, message, onRetry }) {
  const { t } = useTranslation();
  return (
    <PanelFrame title={title} width={width}>
      <p className="msg error" role="alert">{t('panel.failed')} <code>{message}</code></p>
      <button type="button" className="btn sm" onClick={onRetry}>{t('panel.retry')}</button>
    </PanelFrame>
  );
}

export function PanelBoundary({ title, width, children }) {
  return (
    <ErrorBoundary name={`panel ${title}`}
      fallback={(message, retry) => <PanelFailed title={title} width={width} message={message} onRetry={retry} />}>
      {children}
    </ErrorBoundary>
  );
}
