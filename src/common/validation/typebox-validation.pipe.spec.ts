import { BadRequestException } from '@nestjs/common';
import Type from 'typebox';
import { TypeBoxValidationPipe } from './typebox-validation.pipe.js';

describe('TypeBoxValidationPipe', () => {
  const Query = Type.Object({
    page: Type.Integer({ minimum: 1, default: 1 }),
    q: Type.Optional(Type.String({ maxLength: 10 })),
  });

  it('applies defaults', () => {
    expect(new TypeBoxValidationPipe(Query).transform({})).toEqual({ page: 1 });
  });

  it('coerces strings only when enabled', () => {
    expect(new TypeBoxValidationPipe(Query, { coerce: true }).transform({ page: '3' })).toEqual({
      page: 3,
    });
    expect(() => new TypeBoxValidationPipe(Query).transform({ page: '3' })).toThrow(
      BadRequestException,
    );
  });

  it('reports field-level details', () => {
    try {
      new TypeBoxValidationPipe(Query).transform({ page: 0, q: 'x'.repeat(11) });
      throw new Error('expected failure');
    } catch (error) {
      const body = (error as BadRequestException).getResponse() as {
        details: { path: string }[];
      };
      expect(body.details.map((d) => d.path).sort()).toEqual(['/page', '/q']);
    }
  });

  it('works with schemas built at runtime', () => {
    // e.g. assembled from route_params rows in a later phase
    const rows = [{ name: 'id', type: 'integer' as const, required: true }];
    const schema = Type.Object(Object.fromEntries(rows.map((r) => [r.name, Type.Integer()])), {
      additionalProperties: false,
    });
    const pipe = new TypeBoxValidationPipe(schema, { coerce: true });
    expect(pipe.transform({ id: '7' })).toEqual({ id: 7 });
    expect(() => pipe.transform({ id: '7', extra: 1 })).toThrow(BadRequestException);
  });
});
