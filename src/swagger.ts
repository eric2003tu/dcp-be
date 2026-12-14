import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import { MESSAGE_EXAMPLE, paramExample, SCHEMA_EXAMPLES } from './swagger-examples.js';

type Schema = { $ref?: string; example?: unknown; type?: string; properties?: Record<string, Schema>; items?: Schema };
type Parameter = { name: string; in: string; example?: unknown };

const QUERY_EXAMPLES: Record<string, unknown> = {
  q: 'Uwase',
  query: 'RCA/0457/2018',
  from: '2026-01-01',
  to: '2026-12-31',
  format: 'csv',
  ids: 'GA-2026-04,HV-4117',
  member: 'Jeanne Uwase',
  productId: 'PRD-001',
  asOf: '2026-12-31',
  accountId: 'ACC-1',
  status: 'Pending validation',
};

/** Puts the examples of swagger-examples.ts on the schemas, `message` fields and parameters. */
function addExamples(document: OpenAPIObject) {
  const schemas = (document.components?.schemas ?? {}) as Record<string, Schema>;
  for (const [name, example] of Object.entries(SCHEMA_EXAMPLES)) {
    const schema = schemas[name];
    if (schema && !schema.$ref) schema.example ??= example;
  }
  const withMessage = (schema: Schema | undefined) => {
    if (!schema || schema.$ref) return;
    const message = schema.properties?.['message'];
    if (message && message.type === 'string') message.example ??= MESSAGE_EXAMPLE;
    if (schema.items) withMessage(schema.items);
  };
  for (const [path, item] of Object.entries(document.paths)) {
    for (const operation of Object.values(item) as { parameters?: Parameter[]; responses?: Record<string, { content?: Record<string, { schema?: Schema }> }> }[]) {
      if (!operation || typeof operation !== 'object') continue;
      for (const parameter of operation.parameters ?? []) {
        if (parameter.example !== undefined) continue;
        const example = parameter.in === 'path' ? paramExample(path, parameter.name) : QUERY_EXAMPLES[parameter.name];
        if (example !== undefined) parameter.example = example;
      }
      for (const response of Object.values(operation.responses ?? {})) {
        for (const media of Object.values(response.content ?? {})) withMessage(media.schema);
      }
    }
  }
}

const DESCRIPTION = `
API of the Digital Cooperative System (DCS) of the Rwanda Cooperative Agency.

**Signing in.** \`POST /api/auth/sign-in\` returns an access token and a refresh token. Click **Authorize** and paste the access token. Access tokens last 15 minutes; \`POST /api/auth/refresh\` renews them. A session ends after 7 days without activity or at its 30-day absolute lifetime.

**Permissions.** Every route lists the matrix activities it needs under \`x-permissions\` (any one of them is enough). Access levels (own records, all records, in the leader's absence…) and the role's data scope (own cooperative, sector, district, nationwide) are applied by the services.

**Errors.** Every error is \`{ statusCode, error, message, fields? }\`; \`fields\` has one message per invalid form field.

**Dates.** Business dates are \`YYYY-MM-DD\`; moments are ISO timestamps. Amounts are in RWF.
`.trim();

export function setupSwagger(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle('DCS API')
    .setDescription(DESCRIPTION)
    .setVersion('1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })
    .build();

  const factory = () => {
    const document = SwaggerModule.createDocument(app, config);
    addExamples(document);
    // setup() serves the document outside Nest's router, so it doesn't list itself.
    document.paths['/docs-json'] = {
      get: {
        tags: ['Health'],
        summary: 'This OpenAPI document',
        responses: { '200': { description: 'The OpenAPI 3 document' } },
      },
    };
    return document;
  };

  SwaggerModule.setup('docs', app, factory, {
    jsonDocumentUrl: 'docs-json',
    customSiteTitle: 'DCS API',
    swaggerOptions: {
      persistAuthorization: true,
      showExtensions: true,
      docExpansion: 'none',
      tagsSorter: 'alpha',
      operationsSorter: 'method',
      filter: true,
    },
  });
}
