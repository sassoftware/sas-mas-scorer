// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useRef, useState } from 'react';
import { Module } from '../../types';
import { UIDefinitionSummary } from '../../types/uiBuilder';

export type ViewType = 'modules' | 'module-details' | 'score' | 'ui-apps' | 'ui-app-run' | 'ui-app-edit' | 'ui-app-new' | 'flows' | 'flow-detail' | 'segtrees' | 'segtree-detail' | 'coverage' | 'publishing-overview' | 'job-monitoring' | 'job-detail' | 'schema-builder' | 'rules-import' | 'scr' | 'scr-detail' | 'tables';

interface SidebarProps {
  activeView: ViewType;
  onNavigate: (view: ViewType) => void;
  /** The module open now, or the last one opened; the section shows only once there is one. */
  lastModule?: Module | null;
  /** Saved UI apps on that module. */
  lastModuleApps?: number;
  /** The saved UI app last run or edited; the section shows only once there is one. */
  lastUIApp?: UIDefinitionSummary | null;
  onRunUIApp?: (id: string) => void;
  onEditUIApp?: (id: string) => void;
  /** id referenced by the header's nav toggle (aria-controls). */
  id?: string;
  /** Off-canvas state on narrow viewports; ignored above the layout breakpoint. */
  open?: boolean;
  /** Icon-only rail on wide viewports; ignored below the layout breakpoint. */
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
}

export const Sidebar = React.forwardRef<HTMLElement, SidebarProps>(function Sidebar(
  {
    activeView,
    onNavigate,
    lastModule,
    lastModuleApps = 0,
    lastUIApp,
    onRunUIApp,
    onEditUIApp,
    id,
    open = false,
    collapsed = false,
    onToggleCollapsed,
  },
  ref
) {
  const isUIView = activeView.startsWith('ui-app');
  // The kept module or app is "current" while its own page is open.
  const onModulePage = activeView === 'module-details' || activeView === 'score';
  const onUIAppPage = activeView === 'ui-app-run' || activeView === 'ui-app-edit';
  // The collapse button's hover/focus label, until Escape hides it.
  const [tipDismissed, setTipDismissed] = useState(false);

  // While the width animates, labels would wrap in the narrow space and make
  // every row jump in height; this class keeps them on one line until the
  // transition ends (or a fallback timer, when motion is reduced).
  const [resizing, setResizing] = useState(false);
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    setResizing(true);
    const timer = setTimeout(() => setResizing(false), 400);
    return () => clearTimeout(timer);
  }, [collapsed]);

  return (
    <aside
      ref={ref}
      id={id}
      className={`sas-sidebar ${open ? 'sas-sidebar--open' : ''} ${collapsed ? 'sas-sidebar--collapsed' : ''}${resizing ? ' sas-sidebar--resizing' : ''}`}
      tabIndex={-1}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget && e.propertyName === 'width') setResizing(false);
      }}
    >
      <nav className="sas-sidebar__nav" aria-label="Main">
        <div className="sas-sidebar__section">
          {/* The menu needs no visible caption (Figma 11/13); screen readers keep it. */}
          <h3 className="sas-sidebar__section-title sr-only">Navigation</h3>
          <ul className="sas-sidebar__menu">
            <li>
              <button
                type="button"
                className={`sas-sidebar__menu-item ${
                  activeView === 'modules' ? 'sas-sidebar__menu-item--active' : ''
                }`}
                onClick={() => onNavigate('modules')}
              title={collapsed ? 'All Modules' : undefined}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M4 6h16M4 12h16M4 18h16" />
                </svg>
                <span>All Modules</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`sas-sidebar__menu-item ${
                  activeView === 'scr' || activeView === 'scr-detail' ? 'sas-sidebar__menu-item--active' : ''
                }`}
                onClick={() => onNavigate('scr')}
              title={collapsed ? 'SCR Endpoints' : undefined}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 8l-9-5-9 5 9 5 9-5z" />
                  <path d="M3 8v8l9 5 9-5V8" />
                  <path d="M12 13v8" />
                </svg>
                <span>SCR Endpoints</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`sas-sidebar__menu-item ${
                  isUIView || activeView === 'ui-apps' ? 'sas-sidebar__menu-item--active' : ''
                }`}
                onClick={() => onNavigate('ui-apps')}
              title={collapsed ? 'UI Apps' : undefined}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="3" y="3" width="7" height="7" rx="1" />
                  <rect x="14" y="3" width="7" height="7" rx="1" />
                  <rect x="3" y="14" width="7" height="7" rx="1" />
                  <rect x="14" y="14" width="7" height="7" rx="1" />
                </svg>
                <span>UI Apps</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`sas-sidebar__menu-item ${
                  activeView === 'flows' || activeView === 'flow-detail' ? 'sas-sidebar__menu-item--active' : ''
                }`}
                onClick={() => onNavigate('flows')}
              title={collapsed ? 'View Flows' : undefined}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="5" r="2" />
                  <circle cx="6" cy="19" r="2" />
                  <circle cx="18" cy="19" r="2" />
                  <path d="M12 7v4M12 11l-6 6M12 11l6 6" />
                </svg>
                <span>View Flows</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`sas-sidebar__menu-item ${
                  activeView === 'segtrees' || activeView === 'segtree-detail' ? 'sas-sidebar__menu-item--active' : ''
                }`}
                onClick={() => onNavigate('segtrees')}
              title={collapsed ? 'Segmentation Trees' : undefined}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M4 4h6v4H4zM14 10h6v4h-6zM14 18h6v3h-6z" />
                  <path d="M7 8v8h7M7 12h7" />
                </svg>
                <span>Segmentation Trees</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`sas-sidebar__menu-item ${
                  activeView === 'tables' ? 'sas-sidebar__menu-item--active' : ''
                }`}
                onClick={() => onNavigate('tables')}
              title={collapsed ? 'Tables' : undefined}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="3" y="4" width="18" height="16" rx="1.5" />
                  <path d="M3 9h18M3 14h18M9 9v11" />
                </svg>
                <span>Tables</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`sas-sidebar__menu-item ${
                  activeView === 'coverage' ? 'sas-sidebar__menu-item--active' : ''
                }`}
                onClick={() => onNavigate('coverage')}
              title={collapsed ? 'Test Coverage' : undefined}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                </svg>
                <span>Test Coverage</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`sas-sidebar__menu-item ${
                  activeView === 'publishing-overview' ? 'sas-sidebar__menu-item--active' : ''
                }`}
                onClick={() => onNavigate('publishing-overview')}
              title={collapsed ? 'Publishing Overview' : undefined}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M12 3v12" />
                  <path d="M7 8l5-5 5 5" />
                  <path d="M5 21h14a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2z" />
                </svg>
                <span>Publishing Overview</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`sas-sidebar__menu-item ${
                  activeView === 'schema-builder' ? 'sas-sidebar__menu-item--active' : ''
                }`}
                onClick={() => onNavigate('schema-builder')}
              title={collapsed ? 'Schema → Code' : undefined}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M16 18l6-6-6-6M8 6l-6 6 6 6" />
                </svg>
                <span>Schema → Code</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`sas-sidebar__menu-item ${
                  activeView === 'rules-import' ? 'sas-sidebar__menu-item--active' : ''
                }`}
                onClick={() => onNavigate('rules-import')}
              title={collapsed ? 'Rules Import' : undefined}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M12 16V4" />
                  <path d="M7 9l5-5 5 5" />
                  <path d="M4 20h16" />
                </svg>
                <span>Rules Import</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`sas-sidebar__menu-item ${
                  activeView === 'job-monitoring' || activeView === 'job-detail'
                    ? 'sas-sidebar__menu-item--active'
                    : ''
                }`}
                onClick={() => onNavigate('job-monitoring')}
              title={collapsed ? 'Job Monitoring' : undefined}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 7v5l3 2" />
                </svg>
                <span>Job Monitoring</span>
              </button>
            </li>
          </ul>
        </div>

        {lastModule && (
          <div className="sas-sidebar__section">
            <h3 className="sas-sidebar__section-title">{onModulePage ? 'Current Module' : 'Last Module'}</h3>
            <div className="sas-sidebar__current-module">
              <div className="sas-sidebar__module-head">
                <div className="sas-sidebar__module-name" title={lastModule.id}>{lastModule.name}</div>
                {lastModuleApps > 0 && (
                  <span className="sas-sidebar__module-apps" title={`${lastModuleApps} saved UI app${lastModuleApps === 1 ? '' : 's'} use this module`}>
                    {lastModuleApps} {lastModuleApps === 1 ? 'app' : 'apps'}
                  </span>
                )}
              </div>
              <ul className="sas-sidebar__menu sas-sidebar__kept-links">
                <li>
                  <button
                    type="button"
                    className={`sas-sidebar__menu-item sas-sidebar__kept-link ${
                      activeView === 'module-details' ? 'sas-sidebar__menu-item--active' : ''
                    }`}
                    onClick={() => onNavigate('module-details')}
                    aria-label={collapsed ? `Details of ${lastModule.name}` : undefined}
                    title={collapsed ? 'Details' : undefined}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                      <path d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <span>Details</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    className={`sas-sidebar__menu-item sas-sidebar__kept-link ${
                      activeView === 'score' ? 'sas-sidebar__menu-item--active' : ''
                    }`}
                    onClick={() => onNavigate('score')}
                    aria-label={collapsed ? `Execute Score in ${lastModule.name}` : undefined}
                    title={collapsed ? 'Execute Score' : undefined}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                      <path d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
                      <path d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <span>Execute Score</span>
                  </button>
                </li>
              </ul>
            </div>
          </div>
        )}

        {lastUIApp && (
          <div className="sas-sidebar__section">
            <h3 className="sas-sidebar__section-title">{onUIAppPage ? 'Current UI App' : 'Last UI App'}</h3>
            <div className="sas-sidebar__current-module">
              <div className="sas-sidebar__module-head">
                <div className="sas-sidebar__module-name" title={lastUIApp.name}>{lastUIApp.name}</div>
              </div>
              <ul className="sas-sidebar__menu sas-sidebar__kept-links">
                <li>
                  <button
                    type="button"
                    className={`sas-sidebar__menu-item sas-sidebar__kept-link ${
                      activeView === 'ui-app-run' ? 'sas-sidebar__menu-item--active' : ''
                    }`}
                    onClick={() => onRunUIApp?.(lastUIApp.id)}
                    aria-label={collapsed ? `Run ${lastUIApp.name}` : undefined}
                    title={collapsed ? 'Run' : undefined}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                      <path d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
                      <path d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <span>Run</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    className={`sas-sidebar__menu-item sas-sidebar__kept-link ${
                      activeView === 'ui-app-edit' ? 'sas-sidebar__menu-item--active' : ''
                    }`}
                    onClick={() => onEditUIApp?.(lastUIApp.id)}
                    aria-label={collapsed ? `Edit ${lastUIApp.name}` : undefined}
                    title={collapsed ? 'Edit' : undefined}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 20h9" />
                      <path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z" />
                    </svg>
                    <span>Edit</span>
                  </button>
                </li>
              </ul>
            </div>
          </div>
        )}
      </nav>

      <div className="sas-sidebar__footer">
        <div className="sas-sidebar__version">SAS MAS Scorer v{__APP_VERSION__}</div>
        {onToggleCollapsed && (
          <span className={`sas-sidebar__collapse-wrap${tipDismissed ? ' sas-sidebar__collapse-wrap--tip-dismissed' : ''}`}
            onMouseLeave={() => setTipDismissed(false)}
          >
            <button
              type="button"
              className="sas-sidebar__collapse"
              aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'}
              aria-expanded={!collapsed}
              onClick={onToggleCollapsed}
              onBlur={() => setTipDismissed(false)}
              // Escape hides the hover label without moving focus (WCAG 1.4.13).
              onKeyDown={(e) => { if (e.key === 'Escape') setTipDismissed(true); }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {collapsed ? <path d="M13 6l6 6-6 6M5 6l6 6-6 6" /> : <path d="M11 6l-6 6 6 6M19 6l-6 6 6 6" />}
              </svg>
            </button>
            {/* Visual label only; the button's aria-label already names it. */}
            <span className="sas-sidebar__collapse-tip" aria-hidden="true">{collapsed ? 'Expand' : 'Collapse'}</span>
          </span>
        )}
      </div>
    </aside>
  );
});

export default Sidebar;
