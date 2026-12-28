import { Router } from 'express';
import { body, param } from 'express-validator';
import { requireAuth } from '../middleware/auth';
import { validate } from '../middleware/validate';
import {
  createRentalApplication,
  getMyApplications,
  getReceivedApplications,
  updateApplicationStatus,
} from '../controllers/rentalController';

const router = Router();

const createRentalValidation = [
  body('propertyId').isMongoId().withMessage('Valid propertyId is required.'),
  body('fullName')
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Full name must be 2–100 characters.'),
  body('email')
    .trim()
    .isEmail()
    .withMessage('Valid email is required.')
    .normalizeEmail(),
  body('phone')
    .trim()
    .isLength({ min: 7, max: 25 })
    .withMessage('Phone must be 7–25 characters.'),
  body('monthlyIncome')
    .isFloat({ min: 0 })
    .withMessage('Monthly income must be non-negative.'),
  body('employmentStatus')
    .optional()
    .isIn(['EMPLOYED', 'SELF_EMPLOYED', 'BUSINESS', 'RETIRED', 'STUDENT'])
    .withMessage('Invalid employment status.'),
  body('occupantsCount')
    .optional()
    .isInt({ min: 1, max: 20 })
    .withMessage('Occupants count must be 1–20.'),
  body('hasPets')
    .optional()
    .isBoolean()
    .withMessage('hasPets must be a boolean.'),
  body('moveInDate')
    .isISO8601()
    .withMessage('moveInDate must be a valid ISO8601 date.'),
  body('leaseDurationMonths')
    .optional()
    .isInt({ min: 1, max: 60 })
    .withMessage('Lease duration must be 1–60 months.'),
  body('identityVerificationConsent')
    .custom((value) => value === true)
    .withMessage('Identity verification consent must be explicitly granted (true).'),
];

const updateRentalStatusValidation = [
  param('id').isMongoId().withMessage('Invalid application ID.'),
  body('status')
    .isIn(['APPROVED', 'DECLINED', 'WITHDRAWN'])
    .withMessage('Invalid application status.'),
];

router.post('/apply', requireAuth, createRentalValidation, validate, createRentalApplication);
router.get('/my-applications', requireAuth, getMyApplications);
router.get('/received', requireAuth, getReceivedApplications);
router.patch('/:id/status', requireAuth, updateRentalStatusValidation, validate, updateApplicationStatus);

export default router;
