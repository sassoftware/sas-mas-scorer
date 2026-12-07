// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useState, useMemo, useEffect, useRef } from 'react';
import { Module, Step, Submodule, getModuleType } from '../../types';
import { Card, CardHeader, CardBody } from '../common/Card';
import { Badge, StatusBadge } from '../common/Badge';
import { Button } from '../common/Button';
import { Loading } from '../common/Loading';
import { Alert } from '../common/Alert';
import { DataTable, Column } from '../common/DataTable';
import { PageHeader } from '../layout/Layout';
import { getSasViyaUrl } from '../../config';
import { listUIDefinitions } from '../../storage/uiStorage';
import { UIDefinitionSummary } from '../../types/uiBuilder';
import { getEntries, Entry, getDecisionSourceInfo, DecisionSourceInfo, getPublishedModelInfo, PublishedModelInfo } from '../../api';

interface ModuleDetailsProps {
  module: Module;
  steps: Step[];
  submodules: Submodule[];
  loadingSteps: boolean;
  loadingSubmodules: boolean;
  onSelectStep: (step: Step) => void;
  onBack: () => void;
  onDelete: (moduleId: string) => Promise<void>;
  onBuildUI?: (moduleId: string) => void;
  onViewFlow?: (flowId: string) => void;
  /** Open a saved UI app built on this module. */
  onOpenUIApp?: (id: string) => void;
  /** Go to the UI Apps page. */
  onViewAllUIApps?: () => void;
  /**
   * Changes each time the page is asked to bring the Steps card into view
   * (the sidebar's Execute Score before any step was picked); focus moves to
   * the Steps heading.
   */
  focusStepsRequest?: string;
}

export const ModuleDetails: React.FC<ModuleDetailsProps> = ({
  module,
  steps,
  submodules,
  loadingSteps,
  loadingSubmodules,
  onSelectStep,
  onBack,
  onDelete,
  onBuildUI,
  onViewFlow,
  onOpenUIApp,
  onViewAllUIApps,
  focusStepsRequest,
}) => {
  const stepsHeadingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusStepsRequest) stepsHeadingRef.current?.focus();
  }, [focusStepsRequest]);

  // Saved UI apps (in this browser) that score this module.
  const [apps, setApps] = useState<UIDefinitionSummary[] | null>(null);
  useEffect(() => {
    let live = true;
    listUIDefinitions()
      .then(list => { if (live) setApps(list.filter(a => !a.scrUrl && a.moduleId.toLowerCase() === module.id.toLowerCase())); })
      .catch(() => { if (live) setApps([]); });
    return () => { live = false; };
  }, [module.id]);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Entries state for Data type modules
  const [entries, setEntries] = useState<Entry[]>([]);
  // Server-reported total; only differs from entries.length when the walk was capped.
  const [entriesCount, setEntriesCount] = useState(0);
  const [loadingEntries, setLoadingEntries] = useState(false);
  const [entriesError, setEntriesError] = useState<string | null>(null);

  // Decision source info state
  const [decisionInfo, setDecisionInfo] = useState<DecisionSourceInfo | null>(null);

  // The decision description is cut to three lines; Show more opens it, when it is longer.
  const descriptionRef = useRef<HTMLElement>(null);
  const [descriptionOpen, setDescriptionOpen] = useState(false);
  const [descriptionClipped, setDescriptionClipped] = useState(false);
  useEffect(() => {
    setDescriptionOpen(false);
  }, [decisionInfo?.description]);
  useEffect(() => {
    const el = descriptionRef.current;
    if (!el || descriptionOpen) return;
    const measure = () => setDescriptionClipped(el.scrollHeight > el.clientHeight + 1);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [decisionInfo?.description, descriptionOpen]);

  // Published model info state
  const [modelInfo, setModelInfo] = useState<PublishedModelInfo | null>(null);

  // Determine module type
  const moduleType = useMemo(() => getModuleType(module), [module]);

  // Get sourceURI for entries fetch
  const sourceURI = useMemo(() => {
    return module.properties?.find(p => p.name === 'sourceURI')?.value ?? null;
  }, [module.properties]);

  // Extract decision flow ID for "View Flow" navigation
  const decisionFlowId = useMemo(() => {
    if (moduleType !== 'Decision' || !sourceURI) return null;
    const match = sourceURI.match(/\/decisions\/flows\/([a-f0-9-]+)/);
    return match ? match[1] : null;
  }, [moduleType, sourceURI]);

  // The three fetches below guard every state write with a `cancelled` flag so
  // a response for a previous module (or an unmounted panel) cannot land.

  // Fetch decision source info for Decision type modules
  useEffect(() => {
    if (moduleType !== 'Decision' || !sourceURI) {
      setDecisionInfo(null);
      return;
    }

    let cancelled = false;
    getDecisionSourceInfo(sourceURI)
      .then((info) => { if (!cancelled) setDecisionInfo(info); })
      .catch(() => { if (!cancelled) setDecisionInfo(null); });
    return () => { cancelled = true; };
  }, [moduleType, sourceURI]);

  // Fetch published model info for Model type modules
  useEffect(() => {
    if (moduleType !== 'Model') {
      setModelInfo(null);
      return;
    }

    let cancelled = false;
    getPublishedModelInfo(module.name)
      .then((info) => { if (!cancelled) setModelInfo(info); })
      .catch(() => { if (!cancelled) setModelInfo(null); });
    return () => { cancelled = true; };
  }, [moduleType, module.name]);

  // Fetch entries for Data type modules
  useEffect(() => {
    if (moduleType !== 'Data' || !sourceURI) {
      setEntries([]);
      setEntriesCount(0);
      return;
    }

    let cancelled = false;
    const fetchEntries = async () => {
      setLoadingEntries(true);
      setEntriesError(null);
      try {
        const response = await getEntries(sourceURI);
        if (cancelled) return;
        const items = response.items ?? [];
        setEntries(items);
        setEntriesCount(response.count ?? items.length);
      } catch (err) {
        if (cancelled) return;
        setEntriesError(err instanceof Error ? err.message : 'Failed to load entries');
        setEntries([]);
        setEntriesCount(0);
      } finally {
        if (!cancelled) setLoadingEntries(false);
      }
    };

    fetchEntries();
    return () => { cancelled = true; };
  }, [moduleType, sourceURI]);

  // Extract source application link from sourceURI property
  const sourceLink = useMemo(() => {
    const sourceURI = module.properties?.find(p => p.name === 'sourceURI')?.value;
    if (!sourceURI) return null;

    const baseUrl = getSasViyaUrl();

    // Check for Intelligent Decisioning source
    if (sourceURI.startsWith('/decisions/flows/')) {
      const match = sourceURI.match(/\/decisions\/flows\/([a-f0-9-]+)/);
      if (match) {
        return {
          url: `${baseUrl}/SASDecisionManager/decisions/${match[1]}`,
          label: 'Open in SAS Intelligent Decisioning',
        };
      }
    }

    // Check for Model Manager source
    if (sourceURI.startsWith('/modelRepository/models/')) {
      const match = sourceURI.match(/\/modelRepository\/models\/([a-f0-9-]+)/);
      if (match) {
        const versionSuffix = modelInfo?.modelVersionId ? `/versions/${modelInfo.modelVersionId}` : '';
        return {
          url: `${baseUrl}/SASModelManager/models/${match[1]}${versionSuffix}`,
          label: 'Open in SAS Model Manager',
        };
      }
    }

    return null;
  }, [module.properties, modelInfo]);

  const handleDeleteClick = () => {
    setShowDeleteConfirm(true);
    setDeleteError(null);
  };

  const handleDeleteConfirm = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      await onDelete(module.id);
      // onDelete should handle navigation back to list
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Failed to delete module');
      setDeleting(false);
    }
  };

  const handleDeleteCancel = () => {
    setShowDeleteConfirm(false);
    setDeleteError(null);
  };

  const stepColumns: Column<Step>[] = [
    {
      key: 'id',
      header: 'Step ID',
      width: '25%',
      render: (step) => <strong>{step.id}</strong>,
    },
    {
      key: 'inputs',
      header: 'Inputs',
      width: '15%',
      align: 'center',
      render: (step) => <Badge variant="info">{step.inputs?.length ?? 0}</Badge>,
    },
    {
      key: 'outputs',
      header: 'Outputs',
      width: '15%',
      align: 'center',
      render: (step) => <Badge variant="success">{step.outputs?.length ?? 0}</Badge>,
    },
    {
      key: 'description',
      header: 'Description',
      width: '30%',
      render: (step) => (
        <span className="truncate">{step.description || '-'}</span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      width: '15%',
      align: 'center',
      render: (step) => (
        <Button
          variant="secondary"
          size="small"
          onClick={(e) => {
            e.stopPropagation();
            onSelectStep(step);
          }}
        >
          Execute
        </Button>
      ),
    },
  ];

  const submoduleColumns: Column<Submodule>[] = [
    {
      key: 'name',
      header: 'Name',
      width: '30%',
      render: (sub) => <strong>{sub.name}</strong>,
    },
    {
      key: 'language',
      header: 'Language',
      width: '20%',
      render: (sub) => <Badge variant="info">{sub.language.toUpperCase()}</Badge>,
    },
    {
      key: 'description',
      header: 'Description',
      width: '50%',
      render: (sub) => sub.description || '-',
    },
  ];

  return (
    <div className="module-details">
      <PageHeader
        title={module.name}
        breadcrumbs={[
          { label: 'All Modules', onClick: onBack },
          { label: module.name },
        ]}
        actions={
          <>
            {onViewFlow && decisionFlowId && (
              <Button variant="secondary" onClick={() => onViewFlow(decisionFlowId)}>
                View Flow
              </Button>
            )}
            {onBuildUI && (moduleType === 'Model' || moduleType === 'Decision') && (
              <Button variant="primary" onClick={() => onBuildUI(module.id)}>
                Build UI
              </Button>
            )}
          </>
        }
      />

      <div className="module-details__content">
        {/* Module Info Card - Full Width */}
        <Card className="module-details__info-card">
          <CardHeader>
            <h3>Module Information</h3>
          </CardHeader>
          <CardBody>
            <dl className="module-details__info-list module-details__info-list--wide">
              <div className="module-details__info-item">
                <dt>Module ID</dt>
                <dd className="module-details__mono">{module.id}</dd>
              </div>
              <div className="module-details__info-item">
                <dt>Status</dt>
                <dd>
                  <StatusBadge status={module.scope} />
                </dd>
              </div>
              <div className="module-details__info-item">
                <dt>Type</dt>
                <dd>
                  <Badge variant={
                    moduleType === 'Model' ? 'info' :
                    moduleType === 'Decision' ? 'success' :
                    moduleType === 'Data' ? 'warning' : 'default'
                  }>{moduleType}</Badge>
                </dd>
              </div>
              {moduleType === 'Decision' && decisionInfo && (
                <div className="module-details__info-item">
                  <dt>Version</dt>
                  <dd>{decisionInfo.majorRevision}.{decisionInfo.minorRevision}</dd>
                </div>
              )}
              {moduleType === 'Model' && modelInfo && (
                <div className="module-details__info-item">
                  <dt>Version</dt>
                  <dd>{modelInfo.modelVersionId}</dd>
                </div>
              )}
              {moduleType === 'Decision' && decisionInfo?.description && (
                <div className="module-details__info-item module-details__info-item--full">
                  <dt>Description</dt>
                  <dd>
                    <span
                      ref={descriptionRef}
                      id="module-details-description"
                      className={descriptionOpen ? undefined : 'module-details__description-text'}
                    >
                      {decisionInfo.description}
                    </span>
                    {(descriptionClipped || descriptionOpen) && (
                      <button
                        type="button"
                        className="module-details__description-toggle"
                        aria-expanded={descriptionOpen}
                        aria-controls="module-details-description"
                        onClick={() => setDescriptionOpen((v) => !v)}
                      >
                        {descriptionOpen ? 'Show less' : 'Show more'}
                      </button>
                    )}
                  </dd>
                </div>
              )}
              <div className="module-details__info-item">
                <dt>Created</dt>
                <dd>{new Date(module.creationTimeStamp).toLocaleString()}</dd>
              </div>
              {module.createdBy && (
                <div className="module-details__info-item">
                  <dt>Created By</dt>
                  <dd>{module.createdBy}</dd>
                </div>
              )}
              <div className="module-details__info-item">
                <dt>Modified</dt>
                <dd>{new Date(module.modifiedTimeStamp).toLocaleString()}</dd>
              </div>
              {module.modifiedBy && (
                <div className="module-details__info-item">
                  <dt>Modified By</dt>
                  <dd>{module.modifiedBy}</dd>
                </div>
              )}
              {module.description && (
                <div className="module-details__info-item module-details__info-item--full">
                  <dt>Description</dt>
                  <dd>{module.description}</dd>
                </div>
              )}
              {sourceLink && (
                <div className="module-details__info-item module-details__info-item--full">
                  <dt>Source</dt>
                  <dd>
                    <a
                      href={sourceLink.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="module-details__source-link"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                        <polyline points="15 3 21 3 21 9" />
                        <line x1="10" y1="14" x2="21" y2="3" />
                      </svg>
                      {sourceLink.label}
                    </a>
                  </dd>
                </div>
              )}
            </dl>
          </CardBody>
        </Card>

        {/* Steps Section */}
        <Card className="module-details__steps-card">
          <CardHeader>
            <h3 ref={stepsHeadingRef} tabIndex={-1}>Steps ({steps.length})</h3>
          </CardHeader>
          <CardBody>
            {loadingSteps ? (
              <Loading message="Loading steps..." />
            ) : (
              <DataTable
                columns={stepColumns}
                data={steps}
                keyField="id"
                onRowClick={onSelectStep}
                emptyMessage="No steps found in this module."
              />
            )}
          </CardBody>
        </Card>

        {/* Entries Section for Data type modules */}
        {moduleType === 'Data' && (
          <Card className="module-details__entries-card">
            <CardHeader>
              <h3>
                Entries{' '}
                {!loadingEntries && (
                  entriesCount > entries.length
                    ? `(${entries.length} of ${entriesCount})`
                    : `(${entries.length})`
                )}
              </h3>
            </CardHeader>
            <CardBody>
              {loadingEntries ? (
                <Loading message="Loading entries..." />
              ) : entriesError ? (
                <Alert variant="error" title="Failed to load entries">
                  {entriesError}
                </Alert>
              ) : entries.length === 0 ? (
                <p className="module-details__empty-message">No entries found.</p>
              ) : (
                <div className="module-details__entries-table-wrapper">
                  <table className="module-details__entries-table sas-table sas-table--compact sas-table--hoverable">
                    <thead className="sas-table__head">
                      <tr>
                        <th className="sas-table__th">Key</th>
                        <th className="sas-table__th">Value</th>
                      </tr>
                    </thead>
                    <tbody className="sas-table__body">
                      {entries.map((entry, index) => (
                        <tr key={index} className="sas-table__row">
                          <td className="sas-table__td">{entry.key}</td>
                          <td className="sas-table__td">{entry.value}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardBody>
          </Card>
        )}

        {/* Submodules Section */}
        {(submodules.length > 0 || loadingSubmodules) && (
          <Card className="module-details__submodules-card">
            <CardHeader>
              <h3>Submodules ({submodules.length})</h3>
            </CardHeader>
            <CardBody>
              {loadingSubmodules ? (
                <Loading message="Loading submodules..." />
              ) : (
                <DataTable
                  columns={submoduleColumns}
                  data={submodules}
                  keyField="id"
                  emptyMessage="No submodules found."
                />
              )}
            </CardBody>
          </Card>
        )}

        {/* UI apps built on this module */}
        <Card className="module-details__apps-card">
          <CardHeader
            actions={onViewAllUIApps && (
              <button type="button" className="module-details__link" onClick={onViewAllUIApps}>View all UI apps</button>
            )}
          >
            <h3>
              UI Apps built from this module{' '}
              <span className="module-details__count">{apps === null ? '…' : apps.length}</span>
            </h3>
          </CardHeader>
          <CardBody>
            {apps === null ? (
              <Loading message="Reading your UI apps..." />
            ) : apps.length === 0 ? (
              <p className="module-details__empty-message">
                No saved UI apps use this module yet.{onBuildUI && (moduleType === 'Model' || moduleType === 'Decision') ? ' Build UI makes one.' : ''}
              </p>
            ) : (
              <ul className="module-details__apps">
                {apps.map(app => (
                  <li key={app.id} className="module-details__app">
                    <div className="module-details__app-text">
                      <span className="module-details__app-name">{app.name}</span>
                      <span className="module-details__app-meta">
                        {[app.description, `Step ${app.stepId}`, `Updated ${new Date(app.updatedAt).toLocaleDateString()}`].filter(Boolean).join(' · ')}
                      </span>
                    </div>
                    {onOpenUIApp && (
                      <button type="button" className="module-details__link" onClick={() => onOpenUIApp(app.id)} aria-label={`Open ${app.name}`}>
                        Open
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>

        {/* Delete Module Section */}
        <Card className="module-details__danger-card">
          <CardBody>
            {deleteError && (
              <Alert variant="error" title="Delete Failed" dismissible onClose={() => setDeleteError(null)}>
                {deleteError}
              </Alert>
            )}
            {!showDeleteConfirm ? (
              <div className="module-details__danger-content">
                <div className="module-details__danger-info">
                  <p className="module-details__danger-title">Delete this module</p>
                  <p className="module-details__danger-description">
                    Once deleted, this module and all its steps will be permanently removed.
                  </p>
                </div>
                <Button variant="danger" onClick={handleDeleteClick}>
                  Delete Module
                </Button>
              </div>
            ) : (
              <div className="module-details__delete-confirm">
                <Alert variant="warning" title="Confirm Deletion">
                  Are you sure you want to delete <strong>{module.name}</strong>? This action cannot be undone.
                </Alert>
                <div className="module-details__delete-actions">
                  <Button variant="tertiary" onClick={handleDeleteCancel} disabled={deleting}>
                    Cancel
                  </Button>
                  <Button variant="danger" onClick={handleDeleteConfirm} loading={deleting}>
                    {deleting ? 'Deleting...' : 'Yes, Delete Module'}
                  </Button>
                </div>
              </div>
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
};

export default ModuleDetails;
