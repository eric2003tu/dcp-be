import { z } from 'zod';
import { SCHEMA_EXAMPLES } from './swagger-examples.js';
// Loads every module, so every DTO is registered with its id.
import './app.module.js';

/** Zod keeps the schemas given an `id` in `.meta()` in its global registry. */
function schemaById(id: string): z.ZodType | undefined {
  const map = (z.globalRegistry as unknown as { _idmap: Map<string, z.ZodType> })._idmap;
  return map.get(id);
}

describe('OpenAPI examples', () => {
  const entries = Object.entries(SCHEMA_EXAMPLES);

  it('names only schemas that exist', () => {
    const missing = entries.map(([id]) => id).filter((id) => !schemaById(id));
    // Terminus' health schemas and a few response-only names are not Zod schemas.
    expect(missing.filter((id) => !['TerminusHealthCheckResult'].includes(id))).toEqual([]);
  });

  it.each(entries.filter(([id]) => schemaById(id)))('%s example matches its schema', (id, example) => {
    const result = schemaById(id)!.safeParse(example);
    if (!result.success) {
      throw new Error(`${id}: ${result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`);
    }
  });
});
