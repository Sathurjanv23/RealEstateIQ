import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { User, IUser } from '../models/User';
import { validateJwtSecret } from '../config/env';
import { logger } from '../utils/logger';

export interface AuthRequest extends Request {
  user?: IUser;
}

/**
 * Middleware: Verify JWT and attach the authenticated user to req.user.
 */
export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;
    const match = typeof authHeader === 'string' ? /^Bearer\s+(\S+)$/.exec(authHeader) : null;
    if (!match) {
      res.status(401).json({
        success: false,
        message: 'Authentication required. Provide a Bearer token.',
        code: 'AUTH_REQUIRED',
      });
      return;
    }

    const token = match[1];
    const jwtSecret = process.env.JWT_SECRET;
    const secretValidation = validateJwtSecret(jwtSecret, process.env.NODE_ENV);

    if (!secretValidation.valid || !jwtSecret) {
      logger.error(`Invalid JWT_SECRET configuration: ${secretValidation.reason}`);
      res.status(500).json({
        success: false,
        message: 'Server configuration error.',
        code: 'SERVER_ERROR',
      });
      return;
    }

    const decoded = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
    const userId =
      decoded && typeof decoded === 'object'
        ? (decoded as { userId?: unknown }).userId
        : undefined;

    if (
      typeof userId !== 'string' ||
      userId.trim().length === 0 ||
      !mongoose.Types.ObjectId.isValid(userId)
    ) {
      res.status(401).json({
        success: false,
        message: 'Invalid token.',
        code: 'INVALID_TOKEN',
      });
      return;
    }

    const user = await User.findById(userId).select('-passwordHash');

    if (!user) {
      res.status(401).json({
        success: false,
        message: 'User not found. Token may be invalid.',
        code: 'INVALID_TOKEN',
      });
      return;
    }

    req.user = user;
    next();
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      res.status(401).json({
        success: false,
        message: 'Token has expired. Please login again.',
        code: 'TOKEN_EXPIRED',
      });
    } else if (error instanceof jwt.JsonWebTokenError) {
      res.status(401).json({
        success: false,
        message: 'Invalid token.',
        code: 'INVALID_TOKEN',
      });
    } else {
      next(error);
    }
  }
};

/**
 * Middleware factory: Require a specific role (or multiple).
 * Must be used AFTER requireAuth.
 */
export const requireRole = (...roles: string[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: 'Authentication required.',
        code: 'AUTH_REQUIRED',
      });
      return;
    }

    if (!roles.includes(req.user.role)) {
      res.status(403).json({
        success: false,
        message: 'You do not have permission to perform this action.',
        code: 'FORBIDDEN',
      });
      return;
    }

    next();
  };
};
