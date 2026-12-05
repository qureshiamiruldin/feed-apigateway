import Type, { type Static } from 'typebox';
import {
  HTTP_METHODS,
  PARAM_DATA_TYPES,
  PARAM_LOCATIONS,
  RECORD_STATUSES,
} from '../domain/route-management.types.js';

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((v) => Type.Literal(v)));

/** bigint id as a decimal string; 18 digits keeps it inside PostgreSQL bigint. */
export const IdString = Type.String({ pattern: '^[1-9][0-9]{0,17}$' });
export const IdParams = Type.Object({ id: IdString }, { additionalProperties: false });

const Status = literals(RECORD_STATUSES);

// ---- Services ------------------------------------------------------------

export const ServiceBody = Type.Object(
  {
    name: Type.String({ pattern: '^[a-z][a-z0-9-]{1,99}$', description: 'lowercase slug' }),
    baseUrl: Type.String({
      minLength: 8,
      maxLength: 2048,
      description: 'http(s)://host[:port][/base]',
    }),
    status: Type.Optional(Status),
  },
  { additionalProperties: false },
);
export type ServiceBody = Static<typeof ServiceBody>;

export const ServiceListQuerySchema = Type.Object(
  {
    status: Type.Optional(Status),
    after: Type.Optional(IdString),
    limit: Type.Integer({ minimum: 1, maximum: 100, default: 50 }),
  },
  { additionalProperties: false },
);
export type ServiceListQuerySchema = Static<typeof ServiceListQuerySchema>;

// ---- Routes --------------------------------------------------------------

export const RouteParamBody = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 100 }),
    location: literals(PARAM_LOCATIONS),
    dataType: literals(PARAM_DATA_TYPES),
    required: Type.Boolean({ default: false }),
  },
  { additionalProperties: false },
);

export const RouteBody = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 150 }),
    method: literals(HTTP_METHODS),
    path: Type.String({ minLength: 2, maxLength: 500, description: 'e.g. /v1/customers/{id}' }),
    serviceId: IdString,
    upstreamPath: Type.Optional(
      Type.Union([Type.String({ minLength: 2, maxLength: 500 }), Type.Null()]),
    ),
    status: Type.Optional(Status),
    params: Type.Array(RouteParamBody, { maxItems: 100, default: [] }),
  },
  { additionalProperties: false },
);
export type RouteBody = Static<typeof RouteBody>;

export const RouteListQuerySchema = Type.Object(
  {
    serviceId: Type.Optional(IdString),
    status: Type.Optional(Status),
    method: Type.Optional(literals(HTTP_METHODS)),
    after: Type.Optional(IdString),
    limit: Type.Integer({ minimum: 1, maximum: 100, default: 50 }),
  },
  { additionalProperties: false },
);
export type RouteListQuerySchema = Static<typeof RouteListQuerySchema>;

// ---- Responses (documentation) --------------------------------------------

const Audit = {
  addedOn: Type.String({ format: 'date-time' }),
  addedBy: Type.String(),
  updatedOn: Type.String({ format: 'date-time' }),
  updatedBy: Type.String(),
};

export const ServiceResponse = Type.Object({
  id: IdString,
  name: Type.String(),
  baseUrl: Type.String(),
  status: Status,
  ...Audit,
});

export const RouteResponse = Type.Object({
  id: IdString,
  name: Type.String(),
  method: literals(HTTP_METHODS),
  path: Type.String(),
  serviceId: IdString,
  upstreamPath: Type.Union([Type.String(), Type.Null()]),
  status: Status,
  params: Type.Array(RouteParamBody),
  ...Audit,
});

export const page = <T extends ReturnType<typeof Type.Object>>(item: T) =>
  Type.Object({
    items: Type.Array(item),
    nextCursor: Type.Union([IdString, Type.Null()], {
      description: 'Pass as `after` to fetch the next page; null when exhausted',
    }),
  });

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export function toPage<T extends { id: string }>(items: T[], limit: number): Page<T> {
  return { items, nextCursor: items.length === limit ? (items.at(-1)?.id ?? null) : null };
}
