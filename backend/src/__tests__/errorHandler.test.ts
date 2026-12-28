import { Request, Response } from 'express';
import { errorHandler, createError, notFound, AppError } from '../middleware/errorHandler';

function mockRes() {
  const res: Partial<Response> = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res as Response;
}

const mockReq = { method: 'POST', path: '/api/test' } as Request;
const noopNext = jest.fn();

describe('Centralized error handler contract (REIQ-031)', () => {
  it('sanitizes 500 errors and hides internal messages', () => {
    const res = mockRes();
    errorHandler(new Error('secret db connection string leaked'), mockReq, res, noopNext);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'An internal server error occurred.',
      code: 'INTERNAL_ERROR',
    });
  });

  it('maps Mongoose CastError to 400 INVALID_ID', () => {
    const err: AppError = new Error('Cast to ObjectId failed');
    err.name = 'CastError';
    const res = mockRes();
    errorHandler(err, mockReq, res, noopNext);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Invalid resource identifier.',
      code: 'INVALID_ID',
    });
  });

  it('maps Mongo duplicate key error (11000) to 409 DUPLICATE_RESOURCE', () => {
    const err: AppError = new Error('E11000 duplicate key');
    err.code = 11000;
    const res = mockRes();
    errorHandler(err, mockReq, res, noopNext);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'A record with this unique value already exists.',
      code: 'DUPLICATE_RESOURCE',
    });
  });

  it('maps Multer LIMIT_FILE_SIZE to 413 FILE_TOO_LARGE', () => {
    const err: AppError = new Error('File too large');
    err.name = 'MulterError';
    err.code = 'LIMIT_FILE_SIZE';
    const res = mockRes();
    errorHandler(err, mockReq, res, noopNext);
    expect(res.status).toHaveBeenCalledWith(413);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Uploaded file exceeds the maximum allowed size.',
      code: 'FILE_TOO_LARGE',
    });
  });

  it('maps malformed JSON SyntaxError to 400 INVALID_JSON', () => {
    const err = Object.assign(new SyntaxError('Unexpected token'), { status: 400, body: '{bad' });
    const res = mockRes();
    errorHandler(err, mockReq, res, noopNext);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Malformed JSON in request body.',
      code: 'INVALID_JSON',
    });
  });

  it('preserves explicit AppError codes and handles notFound cleanly', () => {
    const res = mockRes();
    errorHandler(createError('Forbidden', 403, 'FORBIDDEN'), mockReq, res, noopNext);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Forbidden',
      code: 'FORBIDDEN',
    });

    const nfRes = mockRes();
    notFound({ method: 'GET', path: '/api/missing' } as Request, nfRes);
    expect(nfRes.status).toHaveBeenCalledWith(404);
    expect(nfRes.json).toHaveBeenCalledWith({
      success: false,
      message: 'Route not found: GET /api/missing',
      code: 'NOT_FOUND',
    });
  });
});
