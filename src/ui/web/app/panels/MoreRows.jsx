// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/panels/MoreRows.jsx
//
// The end of a list read a page at a time — a records panel's rows, a workflow panel's runs: it
// reads on as it comes into view within its panel's body, or when *Show more* is pressed.

import { useEffect, useRef } from 'react';
import { useTranslation }    from 'react-i18next';

/**
 * The end of a read that has more: read on when it scrolls into view (unless the last page was
 * refused — then only the button tries again), or when *Show more* is pressed.
 */
export function MoreRows({ onMore, paging }) {
  const { t } = useTranslation();
  const at = useRef(null);
  useEffect(() => {
    const el = at.current;
    if (!el || paging.failed || typeof IntersectionObserver === 'undefined') return undefined;
    const seen = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) onMore(); },
      { root: el.closest('.pbody'), rootMargin: '0px 0px 200px 0px' });
    seen.observe(el);
    return () => seen.disconnect();
  }, [onMore, paging.failed]);
  return (
    <div ref={at} className="more">
      {paging.busy
        ? <span className="muted">{t('shell.loading')}</span>
        : <button type="button" className="btn" onClick={onMore}>{paging.failed ? t('records.moreFailed') : t('records.more')}</button>}
    </div>
  );
}
