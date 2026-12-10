export class AppError extends Error {
  constructor(
    message: string,
    public statusCode: number = 500,
    public code?: string,
    public details?: any
  ) {
    super(message)
    this.name = this.constructor.name
    Error.captureStackTrace(this, this.constructor)
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: any) {
    super(message, 400, 'VALIDATION_ERROR', details)
  }
}

export class BadRequestError extends AppError {
  constructor(message: string, details?: any) {
    super(message, 400, 'BAD_REQUEST', details)
  }
}

export class NotFoundError extends AppError {
  constructor(resource: string = 'Resource', details?: any) {
    super(`${resource} not found`, 404, 'NOT_FOUND', details)
  }
}

export class ConflictError extends AppError {
  constructor(message: string, details?: any) {
    super(message, 409, 'CONFLICT', details)
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(message: string = 'File size exceeds maximum allowed', details?: any) {
    super(message, 413, 'PAYLOAD_TOO_LARGE', details)
  }
}

export class UnsupportedMediaTypeError extends AppError {
  constructor(message: string = 'Invalid file type', details?: any) {
    super(message, 415, 'UNSUPPORTED_MEDIA_TYPE', details)
  }
}

export class InternalServerError extends AppError {
  constructor(message: string = 'Internal server error', details?: any) {
    super(message, 500, 'INTERNAL_SERVER_ERROR', details)
  }
}

export class DatabaseError extends AppError {
  constructor(message: string, details?: any) {
    super(message, 500, 'DATABASE_ERROR', details)
  }
}

export const isServiceUnavailableError = (err: unknown): err is AppError =>
  err instanceof AppError && err.statusCode === 503

// Prisma 7 driver adapters drop `meta.target`. A unique violation names its
// columns, or else its index, in the adapter cause.
export const uniqueViolationFields = (error: any): string[] => {
  const constraint = error?.meta?.driverAdapterError?.cause?.constraint
  if (Array.isArray(constraint?.fields)) return constraint.fields
  return typeof constraint?.index === 'string' ? [constraint.index] : []
}

export const handlePrismaError = (error: any): AppError => {
  // Prisma error codes: https://www.prisma.io/docs/reference/api-reference/error-reference
  if (error.code) {
    switch (error.code) {
      case 'P2002': // Unique constraint violation
        return new ConflictError('A record with this value already exists', {
          field: uniqueViolationFields(error),
          prismaCode: error.code
        })

      case 'P2025': // Record not found
        return new NotFoundError('Record', {
          prismaCode: error.code
        })

      case 'P2003': // Foreign key constraint failed
        return new BadRequestError('Related record not found', {
          prismaCode: error.code
        })

      case 'P2011': // Null constraint violation
        return new ValidationError('Required field is missing', {
          prismaCode: error.code
        })

      case 'P2014': // Invalid ID
        return new ValidationError('Invalid identifier', {
          prismaCode: error.code
        })

      default:
        return new DatabaseError(`Database operation failed: ${error.message}`, {
          prismaCode: error.code
        })
    }
  }

  return new DatabaseError(error.message || 'Unknown database error')
}

export const getErrorResponse = (error: Error) => {
  const dev = process.env.NODE_ENV === 'development'
  const appError = error instanceof AppError ? error : null
  const status = appError?.statusCode ?? 500
  return {
    success: false,
    error: {
      // A 5xx message can carry driver text (handlePrismaError); callers log the original.
      message: dev || status < 500 ? error.message : 'Internal server error',
      code: appError ? appError.code : 'INTERNAL_SERVER_ERROR',
      ...(dev && appError?.details ? { details: appError.details } : {})
    }
  }
}
