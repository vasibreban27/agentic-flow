import { mkdir, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { schemas } from '../core/contracts/schemas.js';

await mkdir('schemas', { recursive: true });
for (const [name, schema] of Object.entries(schemas)) {
  await writeFile(`schemas/${name}.schema.json`, `${JSON.stringify(z.toJSONSchema(schema, { target: 'draft-7' }), null, 2)}\n`);
}
