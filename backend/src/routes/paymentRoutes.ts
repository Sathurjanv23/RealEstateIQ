import { Router } from 'express';
import { body } from 'express-validator';
import {
  getPackages,
  createCheckout,
  handlePayHereNotify,
  getPaymentHistory,
} from '../controllers/paymentController';
import { requireAuth } from '../middleware/auth';
import { validate } from '../middleware/validate';

const router = Router();

// Publicly view packages and pricing
router.get('/packages', getPackages);

// Create checkout session (Auth required)
router.post(
  '/checkout',
  requireAuth,
  [
    body('packageId').isString().trim().notEmpty().withMessage('Package ID is required.'),
    body('propertyId')
      .optional({ values: 'undefined' })
      .isMongoId()
      .withMessage('Valid property ID is required.'),
    body('phone')
      .optional({ values: 'undefined' })
      .isString()
      .withMessage('Phone number must be a string.')
      .bail()
      .trim()
      .isLength({ max: 25 })
      .withMessage('Phone number must not exceed 25 characters.')
      .matches(/^$|^\+?[0-9()\-\s]{7,25}$/)
      .withMessage('Invalid phone number format.'),
  ],
  validate,
  createCheckout
);

// PayHere Server-to-server IPN Webhook (Public, signature-verified)
router.post('/payhere-notify', handlePayHereNotify);

// User invoice / payment history
router.get('/history', requireAuth, getPaymentHistory);

export default router;
