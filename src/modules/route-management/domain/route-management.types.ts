/** Domain types for the route registry. Independent of HTTP and PostgreSQL. */

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export const RECORD_STATUSES = ['active', 'inactive'] as const;
export type RecordStatus = (typeof RECORD_STATUSES)[number];

export const AUTH_MODES = ['jwt', 'none'] as const;
export type AuthMode = (typeof AUTH_MODES)[number];

export const PARAM_LOCATIONS = ['path', 'query', 'header', 'body'] as const;
export type ParamLocation = (typeof PARAM_LOCATIONS)[number];

export const PARAM_DATA_TYPES = ['string', 'integer', 'number', 'boolean', 'uuid'] as const;
export type ParamDataType = (typeof PARAM_DATA_TYPES)[number];

export interface AuditFields {
  readonly addedOn: Date;
  readonly addedBy: string;
  readonly updatedOn: Date;
  readonly updatedBy: string;
}

export interface RegisteredService extends AuditFields {
  /** bigint in PostgreSQL; kept as a decimal string to avoid precision loss. */
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly status: RecordStatus;
}

export interface RouteParam {
  readonly name: string;
  readonly location: ParamLocation;
  readonly dataType: ParamDataType;
  readonly required: boolean;
}

export interface Route extends AuditFields {
  readonly id: string;
  readonly name: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly serviceId: string;
  readonly upstreamPath: string | null;
  readonly status: RecordStatus;
  readonly authMode: AuthMode;
  readonly requiredScopes: readonly string[];
  readonly params: readonly RouteParam[];
}

export interface ServiceDefinition {
  readonly name: string;
  readonly baseUrl: string;
  readonly status: RecordStatus;
}

export interface RouteDefinition {
  readonly name: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly serviceId: string;
  readonly upstreamPath: string | null;
  readonly status: RecordStatus;
  readonly authMode: AuthMode;
  readonly requiredScopes: readonly string[];
  readonly params: readonly RouteParam[];
}

/** Rule violation in a definition; mapped to HTTP 400/422 at the boundary. */
export class RouteDefinitionError extends Error {
  constructor(readonly issues: readonly { path: string; message: string }[]) {
    super('Invalid route definition');
    this.name = 'RouteDefinitionError';
  }
}
