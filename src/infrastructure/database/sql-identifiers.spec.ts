import { pickAllowed, quoteIdentifier } from './sql-identifiers.js';

describe('quoteIdentifier', () => {
  it('quotes safe identifiers', () => {
    expect(quoteIdentifier('routes')).toBe('"routes"');
    expect(quoteIdentifier('_Added_On2')).toBe('"_Added_On2"');
  });

  it.each(['', '1abc', 'a-b', 'a b', 'x"; DROP TABLE routes; --', 'a'.repeat(64), 'schéma'])(
    'rejects %j',
    (name) => {
      expect(() => quoteIdentifier(name)).toThrow('Invalid SQL identifier');
    },
  );
});

describe('pickAllowed', () => {
  const SORTABLE = ['name', 'added_on'] as const;

  it('returns the allowlisted constant', () => {
    expect(pickAllowed('added_on', SORTABLE)).toBe('added_on');
  });

  it('rejects anything else', () => {
    expect(() => pickAllowed('name; DROP', SORTABLE)).toThrow('Value not in allowlist');
  });
});
