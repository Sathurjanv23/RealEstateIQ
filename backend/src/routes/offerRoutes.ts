import { Router } from 'express';
import { body, param } from 'express-validator';
import { requireAuth } from '../middleware/auth';
import { validate } from '../middleware/validate';
import {
  createOffer,
  getMyOffers,
  getReceivedOffers,
  updateOfferStatus,
} from '../controllers/offerController';

const router = Router();

const createOfferValidation = [
  body('propertyId').isMongoId().withMessage('Valid propertyId is required.'),
  body('offerAmount')
    .isFloat({ gt: 0 })
    .withMessage('Offer amount must be a positive number.'),
  body('buyerName')
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Buyer name must be 2–100 characters.'),
  body('buyerEmail')
    .trim()
    .isEmail()
    .withMessage('Valid buyer email is required.')
    .normalizeEmail(),
  body('buyerPhone')
    .trim()
    .isLength({ min: 7, max: 25 })
    .withMessage('Buyer phone must be 7–25 characters.'),
  body('financingType')
    .optional()
    .isIn(['CASH', 'PRE_APPROVED_MORTGAGE', 'CONTINGENT'])
    .withMessage('Invalid financing type.'),
  body('targetClosingDays')
    .optional()
    .isInt({ min: 7, max: 180 })
    .withMessage('Target closing days must be 7–180.'),
  body('termsMessage')
    .optional()
    .trim()
    .isLength({ max: 1000 })
    .withMessage('Terms message must be at most 1000 characters.'),
];

const updateOfferStatusValidation = [
  param('id').isMongoId().withMessage('Invalid offer ID.'),
  body('status')
    .isIn(['ACCEPTED', 'COUNTERED', 'REJECTED', 'WITHDRAWN'])
    .withMessage('Invalid offer status.'),
  body('counterOfferAmount')
    .optional()
    .isFloat({ gt: 0 })
    .withMessage('Counter offer amount must be a positive number.'),
  body('counterMessage')
    .optional()
    .trim()
    .isLength({ max: 1000 })
    .withMessage('Counter message must be at most 1000 characters.'),
];

router.post('/', requireAuth, createOfferValidation, validate, createOffer);
router.get('/my', requireAuth, getMyOffers);
router.get('/received', requireAuth, getReceivedOffers);
router.patch('/:id/status', requireAuth, updateOfferStatusValidation, validate, updateOfferStatus);

export default router;
