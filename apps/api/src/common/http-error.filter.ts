import { randomUUID } from 'node:crypto';
import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { errorCode } from '../database/error-code.js';

/** The body of every unexpected (500) error. */
export interface InternalErrorBody {
  readonly statusCode: 500;
  readonly error: 'Internal Server Error';
  readonly message: 'Internal server error';
  /** Random, per failure: lets a user's report be matched to the server log line. */
  readonly requestId: string;
}

/**
 * The one global error filter (ARCHITECTURE §6.1).
 *
 * - HttpExceptions (401, 403, 404, 422, 503, ...) keep Nest's body, `{ statusCode, error, message }`
 *   or the body the code passed on purpose, such as the readiness probe's `{ status }`.
 * - Anything else becomes a generic 500. Nest's default handler would log the error's full message
 *   and stack, and driver messages can contain host names, user names or data values, so only the
 *   error's class and code are logged, next to a random request ID that the body also carries.
 */
@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();

    if (exception instanceof HttpException) {
      response.status(exception.getStatus()).json(exception.getResponse());
      return;
    }

    const requestId = randomUUID();
    const kind = exception instanceof Error ? exception.name : typeof exception;
    this.logger.error(`Unhandled ${kind} (${errorCode(exception)}) requestId=${requestId}`);
    const body: InternalErrorBody = {
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Internal server error',
      requestId,
    };
    response.status(500).json(body);
  }
}
