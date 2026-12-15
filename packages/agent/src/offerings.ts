import {
  resolveResourceReference,
  type ActionRequest,
  type AuthenticationRequirement,
  type OfferingAction,
  type PricePreview,
  type ResourceImage,
  type SchemaReference
} from "@offering-protocol/core";

import type { JsonSchema } from "./schemas.js";

export interface OfferingIssue {
  code?: "response_too_large";
  scope: "attribute_schema" | "attributes" | "action";
  message: string;
  action_id?: string;
}

export type DiscoveredAction = {
  authentication: AuthenticationRequirement;
  id: string;
  rel: string;
  description?: string;
} & (
  | {
      target: {
        kind: "http";
        url: string;
        method: "GET" | "POST";
        request?: ActionRequest;
        response_content_types?: string[];
      };
    }
  | {
      target: { kind: "openapi"; url: string; operation_id: string };
    }
);

export type DiscoveredHttpAction = Extract<DiscoveredAction, { target: { kind: "http" } }>;
export type DiscoveredOpenApiAction = Extract<DiscoveredAction, { target: { kind: "openapi" } }>;

export interface OfferingDetails extends Record<string, unknown> {
  auth_expands?: true;
  odp_version: "1.0";
  id: string;
  name: string;
  description?: string;
  images?: ResourceImage[];
  language?: string;
  localizations?: string[];
  web_url?: string;
  collection_ids?: string[];
  price?: PricePreview;
  schema?: SchemaReference;
  attributes?: Record<string, unknown>;
  attribute_schema?: JsonSchema;
  actions?: DiscoveredAction[];
  issues?: OfferingIssue[];
}

export interface ResolvedHttpAction {
  action: DiscoveredHttpAction;
  request_schema?: JsonSchema;
}

export interface ResolvedOpenApiAction {
  action: DiscoveredOpenApiAction;
  openapi_document: Record<string, unknown>;
  operation: Record<string, unknown>;
}

export type ResolvedAction = ResolvedHttpAction | ResolvedOpenApiAction;

/** OFR-57: an Offering contains at most 16 Actions. */
const MAXIMUM_ACTIONS = 16;
/** OFR-59: a lower-case token of at most 64 characters — letters and digits with internal hyphens. */
const RELATION = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export function normalizeActions(
  actions: OfferingAction[] | undefined,
  serviceOrigin: string,
  serviceOpenApiUrl?: string
): { actions?: DiscoveredAction[]; issues: OfferingIssue[] } {
  if (actions === undefined) return { issues: [] };
  if (actions.length > MAXIMUM_ACTIONS)
    // The list as a whole breaks its contract, so the smallest capability that depends on it — the
    // Action list — becomes unusable and the rest of the Offering stays intact (EXT-03).
    return {
      issues: [
        {
          scope: "action",
          message: `Offering advertises ${String(actions.length)} Actions, more than the limit of 16`
        }
      ]
    };
  const duplicates = duplicateIds(actions);
  const issues = [...duplicates].map((id) => ({
    scope: "action" as const,
    action_id: id,
    message: `Duplicate Action identifier ${id}`
  }));
  const normalized: DiscoveredAction[] = [];
  for (const action of actions) {
    if (duplicates.has(action.id)) continue;
    try {
      if (action.rel.length > 64 || !RELATION.test(action.rel))
        throw new TypeError(`Action relation ${action.rel} is not a valid ODP relation token`);
      const common = {
        authentication: action.authentication,
        id: action.id,
        rel: action.rel,
        ...(action.description === undefined ? {} : { description: action.description })
      };
      if (action.http !== undefined) {
        normalized.push({
          ...common,
          target: {
            kind: "http",
            url: String(resolveResourceReference(action.http.href, serviceOrigin)),
            method: action.http.method,
            ...(action.http.request === undefined ? {} : { request: action.http.request }),
            ...(action.http.response_content_types === undefined
              ? {}
              : { response_content_types: action.http.response_content_types })
          }
        });
      } else {
        const openApiUrl = action.openapi.url ?? serviceOpenApiUrl;
        if (openApiUrl === undefined) throw new Error("OpenAPI Action has no OpenAPI document URL");
        normalized.push({
          ...common,
          target: {
            kind: "openapi",
            url: String(resolveResourceReference(openApiUrl, serviceOrigin)),
            operation_id: action.openapi.operation_id
          }
        });
      }
    } catch (error) {
      issues.push({
        scope: "action",
        action_id: action.id,
        message: error instanceof Error ? error.message : "Invalid Action target"
      });
    }
  }
  return {
    ...(normalized.length === 0 ? {} : { actions: normalized }),
    issues
  };
}

function duplicateIds(actions: OfferingAction[]): Set<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { id } of actions) {
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  return duplicates;
}
