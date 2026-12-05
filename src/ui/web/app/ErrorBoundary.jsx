// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/ErrorBoundary.jsx
//
// An error while part of the site draws stays in that part (docs/arch-web-app.md §9): caught here and
// drawn by the part's own `fallback`, with the error's message and a retry, while the rest draws on.
// Without one React unmounts the whole site and the screen goes blank. Used for a panel
// (PanelBoundary), an editor's sheet, a page's body and the app itself. The error goes to the console
// too, with the component stack, for whoever reads it.

import { Component } from 'react';

/** What failed, in the person's words, then the error's own message; the way on beneath it. */
export function Failed({ lead, message, children }) {
  return (
    <div className="failed" role="alert">
      <p className="msg error">{lead} <code>{message}</code></p>
      {children}
    </div>
  );
}

/**
 * @param {object} props
 * @param {string} props.name   What failed, for the console
 * @param {(message: string, retry: () => void) => import('react').ReactNode} props.fallback
 */
export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error(`${this.props.name} failed`, { error, stack: info?.componentStack });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return this.props.fallback(String(this.state.error?.message ?? this.state.error), () => this.setState({ error: null }));
  }
}
