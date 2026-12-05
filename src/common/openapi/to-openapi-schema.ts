import type { ApiResponseSchemaHost } from '@nestjs/swagger';
import type { TSchema } from 'typebox';

export type OpenApiSchema = ApiResponseSchemaHost['schema'];

/**
 * TypeBox schemas are JSON Schema plus internal symbol keys. A JSON round-trip
 * yields a plain object Swagger decorators accept (`@ApiOkResponse({ schema })`).
 */
export function toOpenApiSchema(schema: TSchema): OpenApiSchema {
  return JSON.parse(JSON.stringify(schema)) as OpenApiSchema;
}
