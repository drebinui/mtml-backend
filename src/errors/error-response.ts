import { ZodError } from 'zod';
import { AppError, errorDefinitions, type ErrorCode } from './app-error';

interface ValidationDetail {
  path: (string | number)[];
  code: string;
}

export interface ErrorResponse {
  error: {
    code: ErrorCode;
    message: string;
    requestId: string;
    details?: ValidationDetail[];
  };
}

const parserErrors: Readonly<Record<string, ErrorCode>> = {
  'entity.parse.failed': 'INVALID_JSON',
  'entity.too.large': 'PAYLOAD_TOO_LARGE',
  'encoding.unsupported': 'UNSUPPORTED_MEDIA_TYPE',
  'charset.unsupported': 'UNSUPPORTED_MEDIA_TYPE',
  'request.aborted': 'INVALID_REQUEST',
  'request.size.invalid': 'INVALID_REQUEST',
};

export function createErrorResponse(error: unknown, requestId: string): {
  status: number;
  body: ErrorResponse;
} {
  let code: ErrorCode = 'INTERNAL_SERVER_ERROR';
  let details: ValidationDetail[] | undefined;

  if (error instanceof AppError) {
    code = error.code;
  } else if (error instanceof ZodError) {
    code = 'VALIDATION_ERROR';
    // Zod messages can contain submitted values or custom refinement text.
    details = error.issues.map((issue) => ({
      path: issue.path.map((segment) => typeof segment === 'number' ? segment : String(segment)),
      code: issue.code,
    }));
  } else if (error && typeof error === 'object') {
    if ('type' in error && typeof error.type === 'string'
      && Object.hasOwn(parserErrors, error.type)) {
      code = parserErrors[error.type]!;
    } else if (error instanceof URIError && 'status' in error && error.status === 400) {
      code = 'INVALID_REQUEST';
    }
  }

  const definition = errorDefinitions[code];
  return {
    status: definition.status,
    body: {
      error: {
        code,
        message: definition.message,
        requestId,
        ...(details ? { details } : {}),
      },
    },
  };
}
