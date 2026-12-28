import { Router } from 'express';
import { body, param, query } from 'express-validator';
import rateLimit from 'express-rate-limit';
import {
  createInquiry,
  getInquiries,
  updateInquiryStatus,
  deleteInquiry,
} from '../controllers/inquiryController';
import { INQUIRY_STATUSES } from '../models/Inquiry';
import { requireAuth, requireRole } from '../middleware/auth';
import { validate } from '../middleware/validate';

const router = Router();

const publicInquiryLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number.parseInt(process.env.INQUIRY_RATE_LIMIT_MAX || '15', 10) || 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many inquiries submitted. Please try again later.',
    code: 'RATE_LIMIT_EXCEEDED',
  },
});

const PHONE_REGEX = /^[+]?[0-9\s\-().]{7,25}$/;

const createInquiryValidation = [
  body('propertyId')
    .isString()
    .withMessage('Property ID is required.')
    .bail()
    .isMongoId()
    .withMessage('Invalid propertyId.'),
  body('propertyName')
    .isString()
    .withMessage('Property name is required.')
    .bail()
    .trim()
    .isLength({ min: 2, max: 200 })
    .withMessage('Property name must be between 2 and 200 characters.'),
  body('name')
    .isString()
    .withMessage('Inquirer name is required.')
    .bail()
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Inquirer name must be between 2 and 100 characters.'),
  body('phone')
    .isString()
    .withMessage('Contact phone number is required.')
    .bail()
    .trim()
    .isLength({ min: 7, max: 25 })
    .withMessage('Contact phone number must be between 7 and 25 characters.')
    .bail()
    .matches(PHONE_REGEX)
    .withMessage('Contact phone number contains invalid characters.'),
  body('email')
    .optional({ values: 'falsy' })
    .isString()
    .withMessage('Email must be a string.')
    .bail()
    .trim()
    .isEmail()
    .withMessage('Please provide a valid email address.')
    .bail()
    .normalizeEmail(),
  body('preferredDate')
    .optional({ values: 'falsy' })
    .isString()
    .withMessage('Preferred date must be a string.')
    .bail()
    .trim()
    .isLength({ max: 50 })
    .withMessage('Preferred date must be at most 50 characters.'),
  body('message')
    .optional({ values: 'falsy' })
    .isString()
    .withMessage('Message must be a string.')
    .bail()
    .trim()
    .isLength({ max: 1000 })
    .withMessage('Message must be at most 1000 characters.'),
  body('propertyLocation')
    .optional({ values: 'falsy' })
    .isString()
    .withMessage('Property location must be a string.')
    .bail()
    .trim()
    .isLength({ max: 150 })
    .withMessage('Property location must be at most 150 characters.'),
];

const listInquiriesValidation = [
  query('status')
    .optional()
    .isString()
    .withMessage('Invalid status filter.')
    .bail()
    .isIn(INQUIRY_STATUSES)
    .withMessage('Invalid status. Must be one of: new, contacted, resolved, cancelled.'),
  query('propertyId')
    .optional()
    .isString()
    .withMessage('Invalid propertyId filter.')
    .bail()
    .isMongoId()
    .withMessage('Invalid propertyId filter.'),
];

const updateStatusValidation = [
  param('id')
    .isString()
    .withMessage('Invalid inquiry ID.')
    .bail()
    .isMongoId()
    .withMessage('Invalid inquiry ID.'),
  body('status')
    .isString()
    .withMessage('Status is required.')
    .bail()
    .isIn(INQUIRY_STATUSES)
    .withMessage('Invalid status. Must be one of: new, contacted, resolved, cancelled.'),
];

const inquiryIdValidation = [
  param('id')
    .isString()
    .withMessage('Invalid inquiry ID.')
    .bail()
    .isMongoId()
    .withMessage('Invalid inquiry ID.'),
];

// Public: Submit a viewing inquiry
router.post('/', publicInquiryLimiter, createInquiryValidation, validate, createInquiry);

// Admin only: View, update, and delete inquiries (contains PII)
router.get(
  '/',
  requireAuth,
  requireRole('ADMIN'),
  listInquiriesValidation,
  validate,
  getInquiries
);
router.patch(
  '/:id/status',
  requireAuth,
  requireRole('ADMIN'),
  updateStatusValidation,
  validate,
  updateInquiryStatus
);
router.delete(
  '/:id',
  requireAuth,
  requireRole('ADMIN'),
  inquiryIdValidation,
  validate,
  deleteInquiry
);

export default router;
