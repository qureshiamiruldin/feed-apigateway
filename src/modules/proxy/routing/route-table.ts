import Type, { type TSchema } from 'typebox';
import { Compile, type Validator } from 'typebox/compile';
import type {
  AuthMode,
  HttpMethod,
  ParamDataType,
  ParamLocation,
  RouteParam,
} from '../../route-management/domain/route-management.types.js';

/** Active route joined with its active service, as loaded from the database. */
export interface RouteRecord {
  readonly id: string;
  readonly name: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly upstreamPath: string | null;
  readonly authMode: AuthMode;
  readonly requiredScopes: readonly string[];
  readonly serviceName: string;
  readonly baseUrl: string;
  readonly params: readonly RouteParam[];
}

type Segment = { readonly literal: string } | { readonly param: string };

export interface CompiledRoute extends RouteRecord {
  readonly segments: readonly Segment[];
  /** Header names declared as params (lower-case); allowed through to upstream. */
  readonly declaredHeaders: ReadonlySet<string>;
  readonly validators: Readonly<Partial<Record<ParamLocation, Validator>>>;
}

export type MatchResult =
  | {
      readonly kind: 'match';
      readonly route: CompiledRoute;
      readonly params: Record<string, string>;
    }
  | { readonly kind: 'method_not_allowed'; readonly allow: readonly string[] }
  | { readonly kind: 'not_found' };

const UUID = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

function typeFor(dataType: ParamDataType): TSchema {
  switch (dataType) {
    case 'integer':
      return Type.Integer();
    case 'number':
      return Type.Number();
    case 'boolean':
      return Type.Boolean();
    case 'uuid':
      return Type.String({ pattern: UUID });
    case 'string':
      return Type.String();
  }
}

function compileValidators(params: readonly RouteParam[]): CompiledRoute['validators'] {
  const result: Partial<Record<ParamLocation, Validator>> = {};
  for (const location of ['path', 'query', 'header', 'body'] as const) {
    const own = params.filter((p) => p.location === location);
    if (own.length === 0) continue;
    const props: Record<string, TSchema> = {};
    for (const p of own)
      props[p.name] = p.required ? typeFor(p.dataType) : Type.Optional(typeFor(p.dataType));
    // Undeclared fields are allowed and forwarded (design decision §0).
    result[location] = Compile(Type.Object(props, { additionalProperties: true }));
  }
  return result;
}

function parseTemplate(path: string): Segment[] {
  return path
    .slice(1)
    .split('/')
    .map((s) => (s.startsWith('{') ? { param: s.slice(1, -1) } : { literal: s }));
}

/** Literal segments beat parameters, compared left to right. */
function compareSpecificity(a: CompiledRoute, b: CompiledRoute): number {
  for (let i = 0; i < a.segments.length; i++) {
    const la = 'literal' in (a.segments[i] as Segment) ? 1 : 0;
    const lb = 'literal' in (b.segments[i] as Segment) ? 1 : 0;
    if (la !== lb) return lb - la;
  }
  return 0;
}

/** Immutable, precompiled snapshot of the active routes. */
export class RouteTable {
  private readonly bySegmentCount = new Map<number, CompiledRoute[]>();

  constructor(records: readonly RouteRecord[]) {
    for (const r of records) {
      const compiled: CompiledRoute = {
        ...r,
        segments: parseTemplate(r.path),
        declaredHeaders: new Set(
          r.params.filter((p) => p.location === 'header').map((p) => p.name),
        ),
        validators: compileValidators(r.params),
      };
      const list = this.bySegmentCount.get(compiled.segments.length) ?? [];
      list.push(compiled);
      this.bySegmentCount.set(compiled.segments.length, list);
    }
    for (const list of this.bySegmentCount.values()) list.sort(compareSpecificity);
  }

  get size(): number {
    let n = 0;
    for (const list of this.bySegmentCount.values()) n += list.length;
    return n;
  }

  match(method: string, segments: readonly string[]): MatchResult {
    const candidates = this.bySegmentCount.get(segments.length) ?? [];
    const allow = new Set<string>();
    for (const route of candidates) {
      const params = matchSegments(route.segments, segments);
      if (!params) continue;
      if (route.method === method) return { kind: 'match', route, params };
      allow.add(route.method);
    }
    return allow.size
      ? { kind: 'method_not_allowed', allow: [...allow].sort() }
      : { kind: 'not_found' };
  }
}

function matchSegments(
  template: readonly Segment[],
  actual: readonly string[],
): Record<string, string> | null {
  const params: Record<string, string> = {};
  for (let i = 0; i < template.length; i++) {
    const seg = template[i] as Segment;
    const value = actual[i] as string;
    if ('literal' in seg) {
      if (seg.literal !== value) return null;
    } else {
      params[seg.param] = value;
    }
  }
  return params;
}
