import { Response, NextFunction } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';
import { User } from '../models/User';
import { Otp } from '../models/Otp';
import { SavedProperty } from '../models/SavedProperty';
import { Prediction } from '../models/Prediction';
import { Property } from '../models/Property';
import { Offer } from '../models/Offer';
import { RentalApplication } from '../models/RentalApplication';
import { Payment } from '../models/Payment';
import { Inquiry } from '../models/Inquiry';
import { emailService } from '../services/emailService';
import { audit } from '../utils/auditLogger';
import { createError } from '../middleware/errorHandler';
import { AuthRequest } from '../middleware/auth';
import { logger } from '../utils/logger';

const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';
const MAX_OTP_ATTEMPTS = 5;

export function hashOtp(email: string, otp: string): string {
  const secret = (process.env.OTP_HMAC_SECRET || process.env.JWT_SECRET || '').trim();
  if (!secret) {
    throw new Error('OTP_HMAC_SECRET or JWT_SECRET must be configured.');
  }
  const normalizedEmail = email.toLowerCase().trim();
  return crypto.createHmac('sha256', secret).update(`${normalizedEmail}:${otp}`).digest('hex');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function generateToken(userId: string): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not configured.');
  }
  return jwt.sign({ userId }, secret, {
    algorithm: 'HS256',
    expiresIn: JWT_EXPIRES_IN,
  } as jwt.SignOptions);
}

export const register = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    // Prevent unverified account creation (pre-account takeover risk) in production.
    if ((process.env.NODE_ENV || '').trim().toLowerCase() === 'production') {
      next(
        createError(
          'Email OTP verification is required to register. Please use /api/auth/send-otp and /api/auth/verify-register.',
          403,
          'EMAIL_OTP_REQUIRED'
        )
      );
      return;
    }

    const { name, email, password } = req.body;
    const normalizedEmail = email.toLowerCase().trim();

    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      next(createError('An account with this email already exists.', 409, 'EMAIL_EXISTS'));
      return;
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const user = await User.create({
      name,
      email: normalizedEmail,
      passwordHash,
      role: 'USER',
      emailVerified: false,
    });

    await audit({
      userId: user._id.toString(),
      action: 'USER_REGISTER',
      resource: 'users',
      resourceId: user._id.toString(),
      ipAddress: req.ip as string | undefined,
    });

    const token = generateToken(user._id.toString());
    logger.info(`New user registered: ${normalizedEmail}`);

    res.status(201).json({
      success: true,
      data: {
        token,
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          role: user.role,
        },
      },
    });
  } catch (err) {
    next(err);
  }
};

export const login = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { email, password } = req.body;
    const normalizedEmail = email.toLowerCase().trim();

    const user = await User.findOne({ email: normalizedEmail }).select('+passwordHash');
    if (!user) {
      next(createError('Invalid email or password.', 401, 'INVALID_CREDENTIALS'));
      return;
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      next(createError('Invalid email or password.', 401, 'INVALID_CREDENTIALS'));
      return;
    }

    const token = generateToken(user._id.toString());

    await audit({
      userId: user._id.toString(),
      action: 'USER_LOGIN',
      resource: 'auth',
      ipAddress: req.ip as string | undefined,
    });

    res.json({
      success: true,
      data: {
        token,
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          role: user.role,
        },
      },
    });
  } catch (err) {
    next(err);
  }
};

export const logout = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (req.user) {
      await audit({
        userId: req.user._id.toString(),
        action: 'USER_LOGOUT',
        resource: 'auth',
        ipAddress: req.ip as string | undefined,
      });
    }
    res.json({ success: true, data: { message: 'Logged out successfully.' } });
  } catch (err) {
    next(err);
  }
};

export const DELETE_ACCOUNT_CONFIRMATION = 'DELETE MY ACCOUNT';

// ── Export Authenticated User Data (PDPA / DSAR) ────────────────────────────
export const exportMyData = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.user) {
      next(createError('Not authenticated.', 401, 'AUTH_REQUIRED'));
      return;
    }

    const userId = req.user._id;
    const [savedProperties, predictions, properties, offers, rentalApplications, payments] =
      await Promise.all([
        SavedProperty.find({ userId }).lean(),
        Prediction.find({ userId }).lean(),
        Property.find({ createdBy: userId }).lean(),
        Offer.find({ buyerId: userId }).lean(),
        RentalApplication.find({ tenantId: userId }).lean(),
        Payment.find({ userId })
          .select('orderId amount currency packageType status entitlementStatus paidAt createdAt')
          .lean(),
      ]);

    await audit({
      userId: userId.toString(),
      action: 'USER_DATA_EXPORT',
      resource: 'users',
      resourceId: userId.toString(),
      ipAddress: req.ip as string | undefined,
    });

    res.json({
      success: true,
      data: {
        exportedAt: new Date().toISOString(),
        profile: {
          id: req.user._id,
          name: req.user.name,
          email: req.user.email,
          role: req.user.role,
          avatar: req.user.avatar,
          isVerifiedAgent: req.user.isVerifiedAgent ?? false,
          subscriptionTier: req.user.subscriptionTier ?? 'free',
          createdAt: req.user.createdAt,
        },
        savedProperties,
        predictions,
        properties,
        offers,
        rentalApplications,
        payments,
        retentionNote:
          'Financial payment references are retained where required by tax and accounting law.',
      },
    });
  } catch (err) {
    next(err);
  }
};

// ── Self-Service Account Deletion (PDPA / DSAR) ─────────────────────────────
export const deleteMyAccount = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.user) {
      next(createError('Not authenticated.', 401, 'AUTH_REQUIRED'));
      return;
    }

    const userId = req.user._id;
    const user = await User.findById(userId).select('+passwordHash');
    if (!user) {
      next(createError('Account not found.', 404, 'NOT_FOUND'));
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const confirmation =
      typeof req.body?.confirmation === 'string' ? req.body.confirmation.trim() : '';

    if (user.passwordHash) {
      if (!password) {
        next(
          createError(
            'Current password is required to delete your account.',
            400,
            'PASSWORD_REQUIRED'
          )
        );
        return;
      }
      const matches = await user.comparePassword(password);
      if (!matches) {
        next(createError('Invalid password.', 401, 'INVALID_CREDENTIALS'));
        return;
      }
    } else if (confirmation !== DELETE_ACCOUNT_CONFIRMATION) {
      next(
        createError(
          `Confirmation phrase "${DELETE_ACCOUNT_CONFIRMATION}" is required for OAuth account deletion.`,
          400,
          'CONFIRMATION_REQUIRED'
        )
      );
      return;
    }

    // Atomically delete the user FIRST so requireAuth immediately rejects any concurrent
    // authenticated requests while related PII is swept/anonymized.
    const deletedUser = await User.findOneAndDelete({ _id: userId });
    if (!deletedUser) {
      next(createError('Account not found.', 404, 'NOT_FOUND'));
      return;
    }

    await Promise.all([
      SavedProperty.deleteMany({ userId }),
      Prediction.deleteMany({ userId }),
      Otp.deleteMany({ email: user.email }),
      // Scrub buyer/tenant/inquirer PII while retaining non-identifying workflow records
      Offer.updateMany(
        { buyerId: userId },
        {
          $set: {
            buyerName: '[DELETED]',
            buyerEmail: 'deleted@invalid.local',
            buyerPhone: '[DELETED]',
            termsMessage: '',
          },
        }
      ),
      RentalApplication.updateMany(
        { tenantId: userId },
        {
          $set: {
            fullName: '[DELETED]',
            email: 'deleted@invalid.local',
            phone: '[DELETED]',
            employerOrBusinessName: '',
            additionalNotes: '',
          },
        }
      ),
      Inquiry.updateMany(
        { email: user.email },
        {
          $set: {
            name: '[DELETED]',
            email: 'deleted@invalid.local',
            phone: '[DELETED]',
            preferredDate: '',
            message: '',
          },
        }
      ),
      // Deactivate owned listings so no active public listing has a dangling owner
      Property.updateMany(
        { createdBy: userId },
        { $set: { status: 'rejected' } }
      ),
      // Retain immutable payment ledger records for tax/audit rules, scrubbing contact PII
      Payment.updateMany(
        { userId },
        {
          $set: {
            customerDetails: { name: '[DELETED]', email: 'deleted@invalid.local' },
          },
        }
      ),
    ]);

    await audit({
      userId: userId.toString(),
      action: 'USER_SELF_DELETE',
      resource: 'users',
      resourceId: userId.toString(),
      ipAddress: req.ip as string | undefined,
    });

    res.json({
      success: true,
      data: {
        message: 'Account deleted and personal records removed.',
        retentionNote:
          'Anonymized payment ledger references are retained where required by financial regulations.',
      },
    });
  } catch (err) {
    next(err);
  }
};

export const getMe = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.user) {
      next(createError('Not authenticated.', 401, 'AUTH_REQUIRED'));
      return;
    }
    res.json({
      success: true,
      data: {
        id: req.user._id,
        name: req.user.name,
        email: req.user.email,
        role: req.user.role,
        avatar: req.user.avatar,
        createdAt: req.user.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
};

export const googleAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { credential, accessToken } = req.body ?? {};
    const validCredential =
      typeof credential === 'string' && credential.trim().length > 0 ? credential.trim() : undefined;
    const validAccessToken =
      typeof accessToken === 'string' && accessToken.trim().length > 0 ? accessToken.trim() : undefined;

    if (!validCredential && !validAccessToken) {
      next(createError('Google credential or access token is required.', 400, 'MISSING_CREDENTIAL'));
      return;
    }

    const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
    if (!clientId) {
      next(createError('Google OAuth is not configured on this server.', 500, 'GOOGLE_NOT_CONFIGURED'));
      return;
    }

    let payload: any;
    if (validAccessToken) {
      try {
        const tokenInfoRes = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(validAccessToken)}`,
          { signal: AbortSignal.timeout(10000) }
        );
        if (!tokenInfoRes.ok) {
          next(createError('Invalid or expired Google access token.', 401, 'INVALID_GOOGLE_TOKEN'));
          return;
        }
        const tokenInfo = (await tokenInfoRes.json()) as Record<string, unknown>;
        if (tokenInfo.aud !== clientId) {
          logger.warn('Google access token audience mismatch.');
          next(
            createError(
              'Invalid Google access token audience.',
              401,
              'INVALID_GOOGLE_TOKEN'
            )
          );
          return;
        }

        const userInfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${validAccessToken}` },
          signal: AbortSignal.timeout(10000),
        });
        if (!userInfoRes.ok) {
          next(createError('Failed to verify Google access token.', 401, 'INVALID_GOOGLE_TOKEN'));
          return;
        }
        payload = await userInfoRes.json();
      } catch (err: any) {
        logger.error(`Google access token verification failed: ${err?.message}`);
        next(createError('Failed to verify Google access token.', 401, 'INVALID_GOOGLE_TOKEN'));
        return;
      }

      if (!payload || !payload.email) {
        next(createError('Unable to extract user profile from Google token.', 400, 'INVALID_GOOGLE_PAYLOAD'));
        return;
      }

      if (payload.email_verified !== true && payload.email_verified !== 'true') {
        next(
          createError(
            'Your Google email address is not verified.',
            401,
            'UNVERIFIED_GOOGLE_EMAIL'
          )
        );
        return;
      }
    } else {
      try {
        const client = new OAuth2Client(clientId);
        const ticket = await client.verifyIdToken({
          idToken: validCredential!,
          audience: clientId,
        });
        payload = ticket.getPayload();
      } catch (verifyErr: any) {
        logger.error(`Google token verification failed: ${verifyErr?.message}`);
        next(createError('Invalid or expired Google token.', 401, 'INVALID_GOOGLE_TOKEN'));
        return;
      }

      if (!payload || !payload.email) {
        next(createError('Unable to extract user profile from Google token.', 400, 'INVALID_GOOGLE_PAYLOAD'));
        return;
      }

      if (payload.email_verified !== true) {
        next(
          createError(
            'Your Google email address is not verified.',
            401,
            'UNVERIFIED_GOOGLE_EMAIL'
          )
        );
        return;
      }
    }

    const { sub: googleId, email, name, picture } = payload;
    const normalizedEmail = String(email).toLowerCase().trim();

    // Find existing user by googleId or email
    const orConditions: Array<Record<string, unknown>> = [{ email: normalizedEmail }];
    if (googleId) {
      orConditions.unshift({ googleId });
    }
    let user = await User.findOne({ $or: orConditions });

    if (user) {
      // Prevent pre-account takeover: refuse silent linking of Google OAuth to an
      // unverified local password account (attacker would otherwise retain password access).
      if (!user.googleId && user.emailVerified !== true) {
        logger.warn('Blocked Google OAuth silent link to unverified local account.');
        next(
          createError(
            'An unverified password account already exists for this email. Please verify or remove it before linking Google Sign-In.',
            409,
            'UNVERIFIED_EMAIL_ACCOUNT_EXISTS'
          )
        );
        return;
      }

      let modified = false;
      if (!user.googleId && googleId) {
        user.googleId = googleId;
        modified = true;
      }
      if (!user.avatar && picture) {
        user.avatar = picture;
        modified = true;
      }
      if (modified) {
        await user.save();
      }
    } else {
      user = await User.create({
        name: name || normalizedEmail.split('@')[0],
        email: normalizedEmail,
        googleId,
        avatar: picture || '',
        role: 'USER',
        emailVerified: true,
      });

      await audit({
        userId: user._id.toString(),
        action: 'USER_REGISTER',
        resource: 'users',
        resourceId: user._id.toString(),
        metadata: { provider: 'google' },
        ipAddress: req.ip as string | undefined,
      });
    }

    await audit({
      userId: user._id.toString(),
      action: 'USER_LOGIN',
      resource: 'auth',
      metadata: { provider: 'google' },
      ipAddress: req.ip as string | undefined,
    });

    const token = generateToken(user._id.toString());
    logger.info(`User logged in via Google OAuth: ${normalizedEmail}`);

    res.json({
      success: true,
      data: {
        token,
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          role: user.role,
          avatar: user.avatar,
        },
      },
    });
  } catch (err) {
    next(err);
  }
};

// ── Send Registration OTP ───────────────────────────────────────────────────
export const sendRegistrationOtp = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { email, name } = req.body;
    const normalizedEmail = email.toLowerCase().trim();

    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      next(createError('An account with this email already exists.', 409, 'EMAIL_EXISTS'));
      return;
    }

    // Generate cryptographically random 6-digit numeric OTP
    const otp = crypto.randomInt(100000, 1000000).toString();
    const otpHash = hashOtp(normalizedEmail, otp);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    // Delete any old OTPs for this email and save new hashed one
    await Otp.deleteMany({ email: normalizedEmail });
    await Otp.create({
      email: normalizedEmail,
      otp: otpHash,
      attempts: 0,
      expiresAt,
    });

    // Send email via emailService
    await emailService.sendOtpEmail(normalizedEmail, otp, name);

    res.json({
      success: true,
      data: {
        message: 'A 6-digit verification code has been sent to your email.',
        expiresInSeconds: 600,
      },
    });
  } catch (err) {
    next(err);
  }
};

// ── Verify OTP and Complete Registration ────────────────────────────────────
export const verifyOtpAndRegister = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { name, email, password, otp } = req.body;
    const normalizedEmail = email.toLowerCase().trim();

    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      next(createError('An account with this email already exists.', 409, 'EMAIL_EXISTS'));
      return;
    }

    const otpRecord = await Otp.findOne({ email: normalizedEmail });
    if (!otpRecord) {
      next(
        createError(
          'No verification code found or code has expired. Please request a new code.',
          400,
          'OTP_EXPIRED'
        )
      );
      return;
    }

    if (new Date() > otpRecord.expiresAt) {
      await Otp.deleteOne({ _id: otpRecord._id });
      next(
        createError(
          'Verification code has expired. Please request a new code.',
          400,
          'OTP_EXPIRED'
        )
      );
      return;
    }

    // Atomically reserve an attempt slot before comparing the hash to prevent
    // concurrent brute-force requests from bypassing MAX_OTP_ATTEMPTS.
    const lockedRecord = await Otp.findOneAndUpdate(
      { _id: otpRecord._id, attempts: { $lt: MAX_OTP_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { new: true }
    );
    if (!lockedRecord) {
      await Otp.deleteOne({ _id: otpRecord._id });
      next(
        createError(
          'Too many invalid verification attempts. Please request a new code.',
          429,
          'OTP_MAX_ATTEMPTS'
        )
      );
      return;
    }

    const submittedOtp = typeof otp === 'string' ? otp.trim() : '';
    const computedHash = hashOtp(normalizedEmail, submittedOtp);
    if (!timingSafeEqualStr(lockedRecord.otp, computedHash)) {
      next(
        createError(
          'Invalid verification code. Please check your email and try again.',
          400,
          'INVALID_OTP'
        )
      );
      return;
    }

    // Atomically delete used OTP to prevent concurrent double-registration race
    const deletedOtp = await Otp.findOneAndDelete({ _id: otpRecord._id });
    if (!deletedOtp) {
      next(
        createError(
          'Verification code has already been used or expired. Please request a new code.',
          400,
          'OTP_EXPIRED'
        )
      );
      return;
    }

    // Hash password & create user
    const passwordHash = await bcrypt.hash(password, 12);
    const user = await User.create({
      name: name.trim(),
      email: normalizedEmail,
      passwordHash,
      role: 'USER',
      emailVerified: true,
    });

    await audit({
      userId: user._id.toString(),
      action: 'USER_REGISTER',
      resource: 'users',
      resourceId: user._id.toString(),
      metadata: { verificationMethod: 'email_otp' },
      ipAddress: req.ip as string | undefined,
    });

    const token = generateToken(user._id.toString());
    logger.info(`User registered with verified OTP: ${normalizedEmail}`);

    res.status(201).json({
      success: true,
      data: {
        token,
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          role: user.role,
        },
      },
    });
  } catch (err) {
    next(err);
  }
};




