import { BadRequestException, type PipeTransform } from '@nestjs/common';
import type { Static, TSchema } from 'typebox';
import { Compile } from 'typebox/compile';
import type { ErrorDetail } from '../errors/error-response.js';

const MAX_REPORTED_ERRORS = 20;

export interface TypeBoxPipeOptions {
  /** Convert strings to declared types (useful for query/path params). Default false. */
  readonly coerce?: boolean;
}

/**
 * Validates an argument against a TypeBox (JSON Schema) definition.
 * The schema is compiled once at construction. Schemas may be static or built
 * at runtime (e.g. from route parameter configuration).
 *
 * Usage: `@Query(new TypeBoxValidationPipe(QuerySchema, { coerce: true }))`
 */
export class TypeBoxValidationPipe<T extends TSchema> implements PipeTransform<unknown, Static<T>> {
  private readonly validator;

  constructor(
    schema: T,
    private readonly options: TypeBoxPipeOptions = {},
  ) {
    this.validator = Compile(schema);
  }

  transform(value: unknown): Static<T> {
    let candidate = this.validator.Default(value);
    if (this.options.coerce) candidate = this.validator.Convert(candidate);

    if (this.validator.Check(candidate)) return candidate;

    const details: ErrorDetail[] = [];
    for (const error of this.validator.Errors(candidate)) {
      details.push({ path: error.instancePath || '/', message: error.message });
      if (details.length >= MAX_REPORTED_ERRORS) break;
    }
    throw new BadRequestException({ message: 'Validation failed', details });
  }
}
