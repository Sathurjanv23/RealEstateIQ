import { Router } from 'express';
import { body } from 'express-validator';
import {
  register,
  login,
  logout,
  getMe,
  exportMyData,
  deleteMyAccount,
  googleAuth,
  sendRegistrationOtp,
  verifyOtpAndRegister,
} from '../controllers/authController';
import { requireAuth } from '../middleware/auth';
import { validate } from '../middleware/validate';

const router = Router();

router.post(
  '/google',
  [
    body('credential')
      .optional()
      .isString()
      .withMessage('Google credential must be a string.')
      .trim()
      .notEmpty()
      .withMessage('Google credential cannot be empty.'),
    body('accessToken')
      .optional()
      .isString()
      .withMessage('Google access token must be a string.')
      .trim()
      .notEmpty()
      .withMessage('Google access token cannot be empty.'),
    body().custom((_, { req }) => {
      const hasCredential =
        typeof req.body?.credential === 'string' && req.body.credential.trim().length > 0;
      const hasAccessToken =
        typeof req.body?.accessToken === 'string' && req.body.accessToken.trim().length > 0;
      if (!hasCredential && !hasAccessToken) {
        throw new Error('Google credential or access token is required.');
      }
      return true;
    }),
  ],
  validate,
  googleAuth
);

router.post(
  '/send-otp',
  [
    body('email').isEmail().normalizeEmail().withMessage('Valid email is required.'),
    body('name').optional().trim(),
  ],
  validate,
  sendRegistrationOtp
);

router.post(
  '/verify-register',
  [
    body('name').trim().isLength({ min: 2, max: 100 }).withMessage('Name must be 2–100 characters.'),
    body('email').isEmail().normalizeEmail().withMessage('Valid email is required.'),
    body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters.'),
    body('otp').trim().isLength({ min: 6, max: 6 }).withMessage('6-digit verification code is required.'),
  ],
  validate,
  verifyOtpAndRegister
);

router.post(
  '/register',
  [
    body('name').trim().isLength({ min: 2, max: 100 }).withMessage('Name must be 2–100 characters.'),
    body('email').isEmail().normalizeEmail().withMessage('Valid email is required.'),
    body('password')
      .isLength({ min: 8 })
      .withMessage('Password must be at least 8 characters.'),
  ],
  validate,
  register
);

router.post(
  '/login',
  [
    body('email').isEmail().normalizeEmail().withMessage('Valid email is required.'),
    body('password').notEmpty().withMessage('Password is required.'),
  ],
  validate,
  login
);

router.post('/logout', requireAuth, logout);
router.get('/me', requireAuth, getMe);
router.get('/export-data', requireAuth, exportMyData);
router.delete('/me', requireAuth, deleteMyAccount);

export default router;
