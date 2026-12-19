import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * A business rule refused the change, with a message for the person and,
 * when it is about a form field, a message per field. Services throw it;
 * nothing has been saved (it is thrown inside the transaction, which rolls
 * back).
 *
 * Body: `{ statusCode, error, message, fields? }`.
 */
export class RuleException extends HttpException {
  constructor(
    message: string,
    readonly fields?: Record<string, string>,
    status: HttpStatus = HttpStatus.BAD_REQUEST,
  ) {
    super(
      {
        statusCode: status,
        error: HttpStatus[status]
          ?.toLowerCase()
          .replace(/_/g, ' ')
          .replace(/^\w/, (c) => c.toUpperCase()),
        message,
        ...(fields ? { fields } : {}),
      },
      status,
    );
  }

  static notFound(message: string) {
    return new RuleException(message, undefined, HttpStatus.NOT_FOUND);
  }

  static forbidden(message: string) {
    return new RuleException(message, undefined, HttpStatus.FORBIDDEN);
  }

  /** The request is well formed but incomplete for this step (e.g. a required document is missing). */
  static unprocessable(message: string, fields?: Record<string, string>) {
    return new RuleException(message, fields, HttpStatus.UNPROCESSABLE_ENTITY);
  }

  static conflict(message: string, fields?: Record<string, string>) {
    return new RuleException(message, fields, HttpStatus.CONFLICT);
  }
}

/** Throws a 400 listing the fields when any check failed. */
export function assertFields(fields: Record<string, string>) {
  if (Object.keys(fields).length) throw new RuleException('Check the highlighted fields.', fields);
}
