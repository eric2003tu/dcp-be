import { applyDecorators } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { z } from 'zod';
import { errorSchema } from './schemas.js';

/** Documents a success response with its Zod schema. */
export const ApiResult = (
  schema: z.ZodType,
  { status = 200, description = 'OK', isArray = false } = {},
) => ApiResponse({ status, description, standardSchema: schema, isArray });

/** The error responses every protected route can give. */
export const ApiErrors = () =>
  applyDecorators(
    ApiBadRequestResponse({
      description: 'Invalid input or a business rule refused the change (`fields` per field)',
      standardSchema: errorSchema,
    }),
    ApiUnauthorizedResponse({ description: 'Not signed in, or the session ended', standardSchema: errorSchema }),
    ApiForbiddenResponse({ description: 'The role does not hold the permission', standardSchema: errorSchema }),
    ApiNotFoundResponse({ description: 'The record does not exist or is outside your scope', standardSchema: errorSchema }),
  );
