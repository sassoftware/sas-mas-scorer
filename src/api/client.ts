// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import axios, { AxiosError, AxiosInstance, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { ApiError } from '../types';
import { getSasViyaUrl } from '../config';
import { markSessionActive, requestSessionRenewal, SESSION_EXPIRED_MESSAGE } from '../auth/sessionExpiry';
import { FailureDetails, recordFailure, ViyaApiError } from '../utils/apiErrors';
import { createBridgeFetch } from './electronFetch';

const isElectron = !!window.electronAPI;

/**
 * Desktop app: requests go through the main process, which adds the access
 * token (electron/httpBridge.ts). axios uses its fetch adapter with the
 * bridge's fetch; the browser builds keep the default XHR adapter and cookies.
 */
const electronTransport = isElectron
  ? { adapter: 'fetch' as const, env: { fetch: createBridgeFetch('viya') } }
  : {};

const AUTH_REQUIRED_MESSAGE = 'Authentication required. Please log in.';

type RetryableRequestConfig = InternalAxiosRequestConfig & {
  _csrfRetry?: boolean;
  _authRetry?: boolean;
  /** Retries made because the session checked out as valid after a 401. */
  _quietRetries?: number;
  /** Set once the user was asked to sign in for this request; no further prompt. */
  _sessionPrompted?: boolean;
};

const SASLOGON_RE = /\/SASLogon\//i;

const requestedUrl = (config: InternalAxiosRequestConfig): string => `${config.baseURL ?? ''}${config.url ?? ''}`;

/** Method and path (no query string) of a request, for the error details. */
const requestDetails = (config: InternalAxiosRequestConfig | undefined): FailureDetails => {
  if (!config) return {};
  let path: string | undefined;
  try {
    path = new URL(requestedUrl(config), window.location.href).pathname;
  } catch {
    path = config.url?.split('?')[0];
  }
  return { method: config.method?.toUpperCase(), path };
};

/** Reject with a structured error, and keep it for the alerts' Copy details action. */
const failure = (message: string, details: FailureDetails): ViyaApiError => {
  recordFailure(message, details);
  return new ViyaApiError(message, details);
};

/**
 * An ended cookie session (web and jobdef builds) does not answer 401: SAS
 * Viya redirects the request to /SASLogon/login, the browser follows the
 * redirect, and the client gets HTTP 200 with the logon page or its JSON info
 * document instead of the resource. Recognised by the final URL, by an HTML
 * page where JSON was asked for, or by SAS Logon's OAuth approval document
 * (auth_request, approved_scopes, …), which comes back as JSON and, through
 * the desktop app's main process, without a final URL to tell it apart.
 */
const isSasLogonResponse = (response: AxiosResponse): boolean => {
  const finalUrl = (response.request as { responseURL?: string } | undefined)?.responseURL;
  const toLogon = SASLOGON_RE.test(requestedUrl(response.config));
  if (finalUrl && SASLOGON_RE.test(finalUrl) && !toLogon) {
    return true;
  }
  const data = response.data as Record<string, unknown> | null | undefined;
  if (
    !toLogon &&
    data && typeof data === 'object' && !Array.isArray(data) &&
    'auth_request' in data &&
    ('approved_scopes' in data || 'undecided_scopes' in data)
  ) {
    return true;
  }
  const responseType = response.config.responseType;
  const accept = String(response.config.headers?.['Accept'] ?? '');
  const contentType = String(response.headers?.['content-type'] ?? '');
  return (!responseType || responseType === 'json') && /json/i.test(accept) && /text\/html/i.test(contentType);
};

/**
 * A request made with responseType 'text' gets its error body as a string;
 * read a Viya error document out of it like a parsed one.
 */
const parseErrorBody = (data: unknown): ApiError | string | undefined => {
  if (typeof data !== 'string') return (data ?? undefined) as ApiError | undefined;
  if (!data.trim().startsWith('{')) return data;
  try {
    return JSON.parse(data) as ApiError;
  } catch {
    return data;
  }
};

/**
 * Waits before each retry of a request turned away while the session checks
 * out as valid. A SAS Viya service the browser session has not used yet
 * answers 401 to the requests that reach it while it sets up its own session
 * (one of them gets 449, "retry"), so several parallel first calls, such as
 * the flow page loading its rule sets, all fail at once. An immediate retry
 * can still land in that window; a few short waits let it pass.
 */
const QUIET_RETRY_DELAYS_MS = [300, 1000, 2500];

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The session may have ended: ask the auth provider to check it, or to sign
 * the user in again (one prompt for all requests in flight), then retry this
 * request. Without a renewal the request fails with a message that says what
 * happened.
 */
const retryAfterSignIn = async (
  client: AxiosInstance,
  config: RetryableRequestConfig,
  status: number | undefined
): Promise<AxiosResponse> => {
  const details = { ...requestDetails(config), status };
  // While the session checks out as valid, retry after short waits. Turned
  // away after all of them: ask the user to sign in, once.
  if (config._sessionPrompted) {
    throw failure(AUTH_REQUIRED_MESSAGE, details);
  }
  const quiet = config._quietRetries ?? 0;
  const force = quiet >= QUIET_RETRY_DELAYS_MS.length;
  const renewal = await requestSessionRenewal({ force });
  if (renewal === 'renewed') {
    if (force) {
      config._sessionPrompted = true;
    } else {
      config._quietRetries = quiet + 1;
      await wait(QUIET_RETRY_DELAYS_MS[quiet]);
    }
    return client(config);
  }
  throw failure(renewal === 'dismissed' ? SESSION_EXPIRED_MESSAGE : AUTH_REQUIRED_MESSAGE, details);
};

// CSRF Token management - token is extracted from failed request responses
let csrfToken: string | null = null;
/** The token each service last accepted, by its first path segment. */
const acceptedTokens = new Map<string, string>();

const serviceOf = (path: string): string => path.split('/')[1] ?? '';

const clearCsrfToken = (): void => {
  csrfToken = null;
  acceptedTokens.clear();
};

/**
 * Shared request interceptor that adds:
 * - Dynamic baseURL (Electron mode; the main process adds the bearer token,
 *   and answers 401 when there is none, which runs the sign-in flow below)
 * - CSRF token for mutating requests
 * Browser modes authenticate with cookies.
 */
const addAuthInterceptor = (client: AxiosInstance, basePath: string): void => {
  client.interceptors.request.use(
    async (config: InternalAxiosRequestConfig) => {
      if (isElectron && window.electronAPI) {
        const viyaUrl = await window.electronAPI.getViyaUrl();
        if (viyaUrl) {
          config.baseURL = basePath ? `${viyaUrl}${basePath}` : viyaUrl;
        }
      }

      // CSRF token for mutating requests (needed in both modes)
      const method = config.method?.toUpperCase();
      if (method && ['POST', 'PUT', 'DELETE', 'PATCH'].includes(method) && csrfToken) {
        config.headers['X-CSRF-TOKEN'] = csrfToken;
      }

      return config;
    },
    (error) => Promise.reject(error)
  );
};

/**
 * Shared response interceptor for CSRF retry and error handling.
 */
const addErrorInterceptor = (client: AxiosInstance): void => {
  client.interceptors.response.use(
    (response) => {
      if (isSasLogonResponse(response)) {
        return retryAfterSignIn(client, response.config as RetryableRequestConfig, response.status);
      }
      markSessionActive();
      const token = response.config.headers?.['X-CSRF-TOKEN'];
      if (typeof token === 'string') acceptedTokens.set(serviceOf(requestDetails(response.config).path ?? ''), token);
      return response;
    },
    async (error: AxiosError<ApiError>) => {
      // Already structured (thrown by the request interceptor): pass it on.
      if (error instanceof ViyaApiError) {
        return Promise.reject(error);
      }
      const originalRequest = error.config as RetryableRequestConfig;

      // The first cookie-authenticated call to a service the browser session
      // has not used yet can come back as "Authentication success, retry
      // original request." once the service has set up its session. Retry it
      // once; seen in jobdef mode on the first POST to /scoreDefinitions.
      if (
        originalRequest &&
        !originalRequest._authRetry &&
        (error.response?.status === 449 || /retry original request/i.test(error.response?.data?.message ?? ''))
      ) {
        originalRequest._authRetry = true;
        return client(originalRequest);
      }

      // CSRF error (403) — extract token and retry once. A request that
      // accepts only a type the error cannot be written in (the rule
      // import's multipart/mixed) gets the same refusal as an empty 406,
      // still with the token header, so a first POST without a token
      // retries on that too.
      if (
        originalRequest &&
        !originalRequest._csrfRetry &&
        (error.response?.status === 403 ||
          (error.response?.status === 406 && !originalRequest.headers?.['X-CSRF-TOKEN']))
      ) {
        const newToken = error.response.headers['x-csrf-token'];

        if (newToken && typeof newToken === 'string') {
          csrfToken = newToken;
          originalRequest._csrfRetry = true;
          originalRequest.headers['X-CSRF-TOKEN'] = newToken;
          return client(originalRequest);
        }
      }

      // The bearer token was rejected (Electron), or a cookie session ended
      // on a service that answers 401 instead of redirecting.
      if (error.response?.status === 401 && originalRequest) {
        return retryAfterSignIn(client, originalRequest, 401);
      }

      // Cancelled requests pass through untouched: callers test
      // axios.isCancel(err) on them.
      if (axios.isCancel(error)) {
        return Promise.reject(error);
      }

      const status = error.response?.status;
      const body = parseErrorBody(error.response?.data);
      const isErrorBody = !!body && typeof body === 'object';
      // Viya error bodies carry the request path in details ("path: /…");
      // prefer it to the client's view of the URL.
      const serverPath = isErrorBody
        ? body.details?.find((d) => typeof d === 'string' && d.startsWith('path: '))?.slice('path: '.length)
        : undefined;
      const details: FailureDetails = {
        ...requestDetails(originalRequest),
        ...(serverPath ? { path: serverPath } : {}),
        status,
        errorCode: isErrorBody && typeof body.errorCode === 'number' ? body.errorCode : undefined,
        remediation: isErrorBody && typeof body.remediation === 'string' && body.remediation ? body.remediation : undefined,
      };

      if (status === 403) {
        // casProxy passes on CAS's own refusal inside a session ("HTTP/1.1 403
        // Forbidden"). Seen when the sign-in CAS holds for this browser
        // session has gone stale while every other service still accepts it.
        const casRefusal = /\/casProxy\//.test(details.path ?? '') && isErrorBody && (body as { code?: unknown }).code === 'HTTP_403';
        return Promise.reject(failure(
          casRefusal
            ? 'CAS refused the request (403). If CAS worked earlier in this session, sign out of SAS Viya and sign in again; otherwise ask your administrator for access to this CAS server or library.'
            : 'Access denied (403). Your user is not allowed to do this in SAS Viya.',
          details,
        ));
      }
      if (status === 502 || status === 503 || status === 504) {
        return Promise.reject(failure(`SAS Viya service is temporarily unavailable (HTTP ${status}). Please retry in a moment.`, details));
      }
      if (body) {
        const errorMessage = (isErrorBody && (body.message || body.details?.join(', '))) ||
          'An unknown error occurred';
        return Promise.reject(failure(errorMessage, details));
      }
      // No response (network failure, timeout): the axios error goes on as
      // before, so callers can still read its code; it is recorded for
      // Copy details.
      recordFailure(error.message, { ...details, code: error.code });
      return Promise.reject(error);
    }
  );
};

// Create the MAS API client (bound to /microanalyticScore)
const createApiClient = (): AxiosInstance => {
  const client = axios.create({
    // In browser mode, set baseURL at creation time; in Electron, interceptor sets it per-request
    baseURL: isElectron ? '' : `${getSasViyaUrl()}/microanalyticScore`,
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    },
    timeout: 30000,
    // Cookie auth for browser mode only
    withCredentials: !isElectron,
    ...electronTransport,
  });

  addAuthInterceptor(client, '/microanalyticScore');
  addErrorInterceptor(client);

  return client;
};

// Export a singleton instance
export const apiClient = createApiClient();

// Create a generic SAS Viya API client (not bound to /microanalyticScore)
const createGenericApiClient = (): AxiosInstance => {
  const client = axios.create({
    baseURL: isElectron ? '' : getSasViyaUrl(),
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    },
    timeout: 30000,
    withCredentials: !isElectron,
    ...electronTransport,
  });

  addAuthInterceptor(client, '');
  addErrorInterceptor(client);

  return client;
};

// Export generic SAS Viya client
export const sasViyaClient = createGenericApiClient();

/**
 * Deletes a resource (a server session) while the page is being closed. A
 * browser cancels ordinary requests then, so this one is sent with keepalive;
 * nothing can retry it either, so it carries the CSRF token the service last
 * accepted. The desktop app waits for its requests when it quits.
 */
export function deleteOnLeave(path: string): void {
  if (isElectron) {
    sasViyaClient.delete(path).catch(() => undefined);
    return;
  }
  const token = acceptedTokens.get(serviceOf(path)) ?? csrfToken;
  void fetch(`${getSasViyaUrl()}${path}`, {
    method: 'DELETE',
    keepalive: true,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(token ? { 'X-CSRF-TOKEN': token } : {}) },
  }).catch(() => undefined);
}

// Export function to clear CSRF token (useful on logout)
export { clearCsrfToken };

// Export factory for custom configurations
export { createApiClient };

// Re-export config function for convenience
export { getSasViyaUrl } from '../config';

// SAS-specific content types
export const SAS_CONTENT_TYPES = {
  MODULE: 'application/vnd.sas.microanalytic.module+json',
  MODULE_DEFINITION: 'application/vnd.sas.microanalytic.module.definition+json',
  MODULE_SOURCE: 'application/vnd.sas.microanalytic.module.source+json',
  STEP: 'application/vnd.sas.microanalytic.module.step+json',
  STEP_INPUT: 'application/vnd.sas.microanalytic.module.step.input+json',
  STEP_OUTPUT: 'application/vnd.sas.microanalytic.module.step.output+json',
  SUBMODULE: 'application/vnd.sas.microanalytic.submodule+json',
  JOB: 'application/vnd.sas.microanalytic.job+json',
  COLLECTION: 'application/vnd.sas.collection+json',
  ERROR: 'application/vnd.sas.error+json',
};
