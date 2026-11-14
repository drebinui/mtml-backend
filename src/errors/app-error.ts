export const errorDefinitions = {
  INVALID_REQUEST: { status: 400, message: 'Invalid request' },
  INVALID_JSON: { status: 400, message: 'Request body must be valid JSON' },
  VALIDATION_ERROR: { status: 400, message: 'Request validation failed' },
  UNAUTHENTICATED: { status: 401, message: 'Authentication required' },
  FORBIDDEN: { status: 403, message: 'Access denied' },
  NOT_FOUND: { status: 404, message: 'Resource not found' },
  CONFLICT: { status: 409, message: 'Resource conflict' },
  TOO_MANY_REQUESTS: { status: 429, message: 'Too many requests' },
  PAYLOAD_TOO_LARGE: { status: 413, message: 'Request body is too large' },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, message: 'Unsupported request encoding or charset' },
  BUSINESS_RULE_VIOLATION: { status: 422, message: 'Operation violates a business rule' },
  INTERNAL_SERVER_ERROR: { status: 500, message: 'Internal server error' },
  EXTERNAL_SERVICE_ERROR: { status: 502, message: 'External service request failed' },
  SERVICE_UNAVAILABLE: { status: 503, message: 'Service is not ready' },
} as const;

export type ErrorCode = keyof typeof errorDefinitions;

export class AppError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, options?: ErrorOptions) {
    super(errorDefinitions[code].message, options);
    this.name = 'AppError';
    this.code = code;
  }
}
