import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger';

export interface AppError extends Error {
  statusCode?: number;
  status?: number;
  code?: string | number;
  name: string;
}

/**
 * Centralized error handler.
 * Returns structured JSON errors with stable codes.
 * Never exposes stack traces or internal server details to clients.
 */
export const errorHandler = (
  err: AppError,
  req: Request,
  res: Response,
  _next: NextFunction
): void => {
  let statusCode = err.statusCode || err.status || 500;
  let message = err.message || 'An unexpected error occurred.';
  let code = typeof err.code === 'string' ? err.code : 'INTERNAL_ERROR';

  // Normalize malformed JSON request body errors
  if (err instanceof SyntaxError && statusCode === 400 && 'body' in err) {
    statusCode = 400;
    message = 'Malformed JSON in request body.';
    code = 'INVALID_JSON';
  } else if (err.name === 'CastError') {
    statusCode = 400;
    message = 'Invalid resource identifier.';
    code = 'INVALID_ID';
  } else if (err.name === 'ValidationError') {
    statusCode = 400;
    message = 'Request validation failed.';
    code = 'VALIDATION_ERROR';
  } else if (err.code === 11000) {
    statusCode = 409;
    message = 'A record with this unique value already exists.';
    code = 'DUPLICATE_RESOURCE';
  } else if (err.name === 'MulterError') {
    if (err.code === 'LIMIT_FILE_SIZE') {
      statusCode = 413;
      message = 'Uploaded file exceeds the maximum allowed size.';
      code = 'FILE_TOO_LARGE';
    } else if (err.code === 'LIMIT_FILE_COUNT') {
      statusCode = 400;
      message = 'Too many files uploaded.';
      code = 'TOO_MANY_FILES';
    } else {
      statusCode = 400;
      message = 'File upload error.';
      code = 'UPLOAD_ERROR';
    }
  }

  if (!Number.isInteger(statusCode) || statusCode < 400 || statusCode > 599) {
    statusCode = 500;
  }

  logger.error(`[${req.method} ${req.path}] ${err.message || message}`, {
    statusCode,
    code,
    stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined,
  });

  const safeMessage =
    statusCode === 500
      ? 'An internal server error occurred.'
      : statusCode === 503 && code === 'INTERNAL_ERROR'
      ? 'Service is temporarily unavailable.'
      : message;

  res.status(statusCode).json({
    success: false,
    message: safeMessage,
    code,
  });
};

/** Create a typed application error */
export function createError(
  message: string,
  statusCode: number,
  code?: string
): AppError {
  const error: AppError = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

/** Handle 404 for unknown routes */
export const notFound = (req: Request, res: Response): void => {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.path}`,
    code: 'NOT_FOUND',
  });
};
