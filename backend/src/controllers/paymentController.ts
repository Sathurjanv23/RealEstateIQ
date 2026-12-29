import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { Payment, PackageType, IPayment } from '../models/Payment';
import { Property } from '../models/Property';
import { User } from '../models/User';
import { AuthRequest } from '../middleware/auth';
import { createError } from '../middleware/errorHandler';
import { logger } from '../utils/logger';

export const PRICING_PACKAGES = [
  {
    id: 'featured_listing_7d',
    title: 'Gold Boost (7 Days)',
    description: 'Pin your property to the top of search results and category pages for 7 days. 5x more buyer views.',
    price: 2500,
    currency: 'LKR',
    durationDays: 7,
    badge: 'Gold Featured',
    features: [
      'Top placement in search results',
      'Golden Featured luxury badge',
      '5x more buyer inquiries',
      'Active for 7 full days',
    ],
  },
  {
    id: 'featured_listing_30d',
    title: 'Platinum Boost (30 Days)',
    description: 'Maximum exposure for premium properties. Pinned on homepage, social media highlights, and top search ranking.',
    price: 7500,
    currency: 'LKR',
    durationDays: 30,
    badge: 'Platinum Luxury',
    popular: true,
    features: [
      'Homepage premium carousel spotlight',
      'Guaranteed #1 search ranking',
      'Platinum Luxury Shield badge',
      'Direct 1-click WhatsApp leads',
      'Active for 30 full days',
    ],
  },
  {
    id: 'agent_pro_monthly',
    title: 'Agent Pro Membership',
    description: 'Designed for top-producing Sri Lankan real estate agents, brokers, and developers.',
    price: 15000,
    currency: 'LKR',
    durationDays: 30,
    badge: 'Verified Agent',
    features: [
      'Verified Agent Official Blue Badge',
      'Unlimited property listings',
      '5 complimentary Platinum Boosts',
      'Direct buyer lead routing & CRM',
      'Priority telephone support',
    ],
  },
];

interface PayHereConfig {
  merchantId: string;
  merchantSecret: string;
  sandbox: boolean;
}

const ALLOWED_WEBHOOK_STATUS_CODES = new Set(['2', '0', '-1', '-2', '-3']);
const TWO_DECIMAL_AMOUNT_REGEX = /^\d+\.\d{2}$/;
const MD5_HEX_REGEX = /^[A-Fa-f0-9]{32}$/;
const PHONE_REGEX = /^\+?[0-9()\-\s]{7,25}$/;

// Read PayHere credentials dynamically from env; never fall back to hardcoded defaults.
function getPayHereConfig(): PayHereConfig | null {
  const merchantId = process.env.PAYHERE_MERCHANT_ID?.trim();
  const merchantSecret = process.env.PAYHERE_MERCHANT_SECRET?.trim();
  if (!merchantId || !merchantSecret) {
    return null;
  }

  return {
    merchantId,
    merchantSecret,
    sandbox: process.env.PAYHERE_SANDBOX === 'true',
  };
}

function getValidatedBaseUrl(rawUrl: string | undefined, fallback: string): string | null {
  const candidate = (rawUrl?.trim() || fallback).replace(/\/+$/, '');
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isExactNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim();
}

const ENTITLEMENT_LEASE_MS = 5 * 60 * 1000; // 5 minutes

async function grantPaymentEntitlement(payment: IPayment, now: Date): Promise<boolean> {
  const pkg = PRICING_PACKAGES.find((p) => p.id === payment.packageType);

  // Guard boost entitlement by both packageType and propertyId to prevent double-entitlement.
  if (payment.packageType.startsWith('featured_listing')) {
    if (!payment.propertyId) {
      return false;
    }
    const durationMs = (pkg?.durationDays || 7) * 24 * 60 * 60 * 1000;
    const updatedProperty = await Property.findByIdAndUpdate(
      payment.propertyId,
      [
        {
          $set: {
            featured: true,
            featuredExpiresAt: {
              $add: [{ $max: [now, { $ifNull: ['$featuredExpiresAt', now] }] }, durationMs],
            },
          },
        },
      ],
      { new: true }
    );
    if (!updatedProperty) {
      return false;
    }

    logger.info(
      `Property ${payment.propertyId} boosted to Featured until ${updatedProperty.featuredExpiresAt?.toISOString() ?? 'updated'}`
    );
    return true;
  }

  if (payment.packageType === 'agent_pro_monthly') {
    const durationMs = (pkg?.durationDays || 30) * 24 * 60 * 60 * 1000;
    const updatedUser = await User.findByIdAndUpdate(
      payment.userId,
      [
        {
          $set: {
            isVerifiedAgent: true,
            subscriptionTier: 'pro',
            subscriptionExpiresAt: {
              $add: [{ $max: [now, { $ifNull: ['$subscriptionExpiresAt', now] }] }, durationMs],
            },
          },
        },
      ],
      { new: true }
    );
    if (!updatedUser) {
      return false;
    }

    logger.info(
      `User ${payment.userId} upgraded to Agent Pro until ${updatedUser.subscriptionExpiresAt?.toISOString() ?? 'updated'}`
    );
    return true;
  }

  return true;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

// Helper to compute MD5 hash for PayHere
function generatePayHereHash(
  merchantId: string,
  orderId: string,
  amount: number,
  currency: string,
  merchantSecret: string
): string {
  const formattedAmount = amount.toFixed(2);
  const secretHash = crypto.createHash('md5').update(merchantSecret).digest('hex').toUpperCase();
  const rawString = `${merchantId}${orderId}${formattedAmount}${currency}${secretHash}`;
  return crypto.createHash('md5').update(rawString).digest('hex').toUpperCase();
}

// ── GET /api/payments/packages ──────────────────────────────────────────────
export const getPackages = (req: Request, res: Response): void => {
  res.json({
    success: true,
    data: {
      packages: PRICING_PACKAGES,
      currency: 'LKR',
    },
  });
};

// ── POST /api/payments/checkout ─────────────────────────────────────────────
export const createCheckout = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const config = getPayHereConfig();
    if (!config) {
      next(createError('Payment gateway is not configured.', 503, 'PAYMENT_NOT_CONFIGURED'));
      return;
    }

    const frontendUrl = getValidatedBaseUrl(
      process.env.FRONTEND_URL,
      'https://real-estate-iq-pi.vercel.app'
    );
    const backendUrl = getValidatedBaseUrl(
      process.env.BACKEND_URL,
      'https://realestateiq-1.onrender.com'
    );
    if (!frontendUrl || !backendUrl) {
      next(createError('Payment gateway callback URLs are not properly configured.', 503, 'PAYMENT_NOT_CONFIGURED'));
      return;
    }

    const { packageId, propertyId, phone } = req.body;

    const pkg = PRICING_PACKAGES.find((p) => p.id === packageId);
    if (!pkg) {
      next(createError('Invalid pricing package selected.', 400, 'INVALID_PACKAGE'));
      return;
    }

    if (packageId.startsWith('featured_listing') && !propertyId) {
      next(createError('Property ID is required for a listing boost.', 400, 'PROPERTY_REQUIRED'));
      return;
    }

    if (!packageId.startsWith('featured_listing') && propertyId !== undefined) {
      next(createError('Property ID cannot be provided for this package.', 400, 'INVALID_REQUEST'));
      return;
    }

    let sanitizedPhone: string | undefined;
    if (phone !== undefined) {
      if (typeof phone !== 'string') {
        next(createError('Phone number must be a string.', 400, 'INVALID_PHONE'));
        return;
      }
      const trimmedPhone = phone.trim();
      if (trimmedPhone.length > 0) {
        if (trimmedPhone.length > 25 || !PHONE_REGEX.test(trimmedPhone)) {
          next(createError('Invalid phone number format.', 400, 'INVALID_PHONE'));
          return;
        }
        sanitizedPhone = trimmedPhone;
      }
    }

    let propertyTitle = 'RealEstateIQ Premium Package';
    if (propertyId !== undefined) {
      if (typeof propertyId !== 'string' || !mongoose.Types.ObjectId.isValid(propertyId)) {
        next(createError('Valid property ID is required.', 400, 'INVALID_PROPERTY_ID'));
        return;
      }

      const property = await Property.findById(propertyId);
      if (!property) {
        next(createError('Target property not found.', 404, 'PROPERTY_NOT_FOUND'));
        return;
      }

      if (property.status === 'sold' || property.status === 'rejected') {
        next(
          createError(
            'Only active or pending properties can be boosted.',
            400,
            'PROPERTY_NOT_BOOSTABLE'
          )
        );
        return;
      }

      const isOwner = property.createdBy.toString() === req.user!._id.toString();
      const isAdmin = req.user!.role === 'ADMIN';
      if (!isOwner && !isAdmin) {
        next(createError('You do not have permission to boost this property.', 403, 'FORBIDDEN'));
        return;
      }

      propertyTitle = property.title;
    }

    const orderId = `REQ_${Date.now()}_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;

    const payment = await Payment.create({
      userId: req.user!._id,
      propertyId: propertyId || undefined,
      orderId,
      amount: pkg.price,
      currency: pkg.currency as 'LKR' | 'USD',
      packageType: pkg.id as PackageType,
      status: 'pending',
      paymentMethod: 'PAYHERE',
      sandbox: config.sandbox,
      customerDetails: {
        name: req.user!.name,
        email: req.user!.email,
        ...(sanitizedPhone ? { phone: sanitizedPhone } : {}),
      },
      metadata: {
        propertyTitle,
        durationDays: pkg.durationDays,
      },
    });

    const hash = generatePayHereHash(
      config.merchantId,
      orderId,
      pkg.price,
      pkg.currency,
      config.merchantSecret
    );

    const encodedOrderId = encodeURIComponent(orderId);

    const payhereParams = {
      sandbox: config.sandbox,
      merchant_id: config.merchantId,
      return_url: `${frontendUrl}/payment/success?order_id=${encodedOrderId}`,
      cancel_url: `${frontendUrl}/payment/cancel?order_id=${encodedOrderId}`,
      notify_url: `${backendUrl}/api/payments/payhere-notify`,
      order_id: orderId,
      items: `${pkg.title} — ${propertyTitle}`,
      amount: pkg.price.toFixed(2),
      currency: pkg.currency,
      hash,
      first_name: req.user!.name.split(' ')[0] || req.user!.name,
      last_name: req.user!.name.split(' ').slice(1).join(' ') || 'Customer',
      email: req.user!.email,
      phone: sanitizedPhone || '',
      address: 'Colombo, Sri Lanka',
      city: 'Colombo',
      country: 'Sri Lanka',
    };

    res.json({
      success: true,
      data: {
        orderId,
        paymentId: payment._id,
        payhereParams,
      },
    });
  } catch (err) {
    next(err);
  }
};

// ── POST /api/payments/payhere-notify (IPN Webhook) ─────────────────────────
export const handlePayHereNotify = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const config = getPayHereConfig();
    if (!config) {
      next(createError('Payment gateway is not configured.', 503, 'PAYMENT_NOT_CONFIGURED'));
      return;
    }

    const {
      merchant_id,
      order_id,
      payhere_amount,
      payhere_currency,
      status_code,
      md5sig,
      payment_id,
    } = req.body ?? {};

    if (
      !isExactNonEmptyString(merchant_id) ||
      !isExactNonEmptyString(order_id) ||
      !isExactNonEmptyString(payhere_amount) ||
      !isExactNonEmptyString(payhere_currency) ||
      !isExactNonEmptyString(status_code) ||
      !isExactNonEmptyString(md5sig)
    ) {
      res.status(400).send('Missing or malformed required parameters');
      return;
    }

    const sanitizedPaymentId = isNonEmptyString(payment_id) ? payment_id.trim() : undefined;

    if (merchant_id !== config.merchantId) {
      logger.warn('PayHere merchant_id mismatch');
      res.status(400).send('Invalid merchant ID');
      return;
    }

    if (!MD5_HEX_REGEX.test(md5sig)) {
      logger.warn('PayHere malformed signature');
      res.status(400).send('Signature verification failed');
      return;
    }

    const secretHash = crypto
      .createHash('md5')
      .update(config.merchantSecret)
      .digest('hex')
      .toUpperCase();
    const localHash = crypto
      .createHash('md5')
      .update(`${merchant_id}${order_id}${payhere_amount}${payhere_currency}${status_code}${secretHash}`)
      .digest('hex')
      .toUpperCase();

    if (!timingSafeStringEqual(localHash, md5sig.toUpperCase())) {
      logger.warn('PayHere signature verification failed');
      res.status(400).send('Signature verification failed');
      return;
    }

    logger.info(`Received PayHere notification for Order: ${order_id}, Status: ${status_code}`);

    if (!ALLOWED_WEBHOOK_STATUS_CODES.has(status_code)) {
      logger.warn(`PayHere unrecognized status_code ${status_code} for Order ${order_id}`);
      res.status(400).send('Invalid status code');
      return;
    }

    const payment = await Payment.findOne({ orderId: order_id });
    if (!payment) {
      logger.warn(`Payment not found for orderId: ${order_id}`);
      res.status(404).send('Payment not found');
      return;
    }

    if (payhere_currency !== payment.currency) {
      logger.warn(`PayHere currency mismatch for Order ${order_id}: expected ${payment.currency}, got ${payhere_currency}`);
      res.status(400).send('Currency mismatch');
      return;
    }

    const expectedAmountStr = payment.amount.toFixed(2);
    if (!TWO_DECIMAL_AMOUNT_REGEX.test(payhere_amount) || payhere_amount !== expectedAmountStr) {
      logger.warn(`PayHere amount mismatch for Order ${order_id}: expected ${expectedAmountStr}, got ${payhere_amount}`);
      res.status(400).send('Amount mismatch');
      return;
    }

    const now = new Date();

    // Status code 2 = Success in PayHere
    if (status_code === '2') {
      // Atomic conditional transition claiming entitlement processing:
      // only ONE concurrent call can move a non-completed payment into completed/processing.
      let claimedPayment = await Payment.findOneAndUpdate(
        { orderId: order_id, status: { $ne: 'completed' } },
        {
          $set: {
            status: 'completed',
            ...(sanitizedPaymentId ? { payherePaymentId: sanitizedPaymentId } : {}),
            paidAt: now,
            lastWebhookStatusCode: status_code,
            webhookProcessedAt: now,
            entitlementStatus: 'processing',
            entitlementClaimedAt: now,
          },
        },
        { new: true }
      );

      // Retry-safe claim for a previously completed payment whose entitlement grant failed,
      // stayed pending, or crashed while processing (stale lease).
      if (!claimedPayment) {
        const staleBefore = new Date(now.getTime() - ENTITLEMENT_LEASE_MS);
        claimedPayment = await Payment.findOneAndUpdate(
          {
            orderId: order_id,
            status: 'completed',
            $or: [
              { entitlementStatus: { $in: ['pending', 'failed'] } },
              {
                entitlementStatus: 'processing',
                $or: [
                  { entitlementClaimedAt: { $lt: staleBefore } },
                  { entitlementClaimedAt: null },
                ],
              },
            ],
          },
          {
            $set: {
              entitlementStatus: 'processing',
              entitlementClaimedAt: now,
              ...(sanitizedPaymentId ? { payherePaymentId: sanitizedPaymentId } : {}),
              lastWebhookStatusCode: status_code,
              webhookProcessedAt: now,
            },
          },
          { new: true }
        );
      }

      if (!claimedPayment) {
        logger.info(`Duplicate PayHere success notification ignored for Order ${order_id}`);
        res.status(200).send('OK');
        return;
      }

      try {
        const granted = await grantPaymentEntitlement(claimedPayment, now);
        if (!granted) {
          logger.error(`Entitlement target missing for completed Order ${order_id}; marking entitlementStatus=failed`);
          await Payment.findOneAndUpdate(
            { orderId: order_id, status: 'completed' },
            {
              $set: {
                entitlementStatus: 'failed',
                webhookProcessedAt: new Date(),
              },
            },
            { new: true }
          );
          res.status(500).send('Entitlement target not found');
          return;
        }

        await Payment.findOneAndUpdate(
          { orderId: order_id, status: 'completed' },
          {
            $set: {
              entitlementStatus: 'granted',
              entitlementGrantedAt: new Date(),
              webhookProcessedAt: new Date(),
            },
          },
          { new: true }
        );
      } catch (grantErr) {
        logger.error(`Failed to grant entitlement for Order ${order_id}; marking entitlementStatus=failed`, grantErr);
        await Payment.findOneAndUpdate(
          { orderId: order_id, status: 'completed' },
          {
            $set: {
              entitlementStatus: 'failed',
              webhookProcessedAt: new Date(),
            },
          },
          { new: true }
        );
        next(grantErr);
        return;
      }
    } else if (status_code === '0') {
      // Only update metadata when still pending — never downgrade completed/failed/cancelled.
      await Payment.findOneAndUpdate(
        { orderId: order_id, status: 'pending' },
        {
          $set: {
            ...(sanitizedPaymentId ? { payherePaymentId: sanitizedPaymentId } : {}),
            lastWebhookStatusCode: status_code,
            webhookProcessedAt: now,
          },
        },
        { new: true }
      );
    } else {
      // Status codes -1 (cancelled), -2 (failed), -3 (charged back): never overwrite completed.
      const terminalStatus = status_code === '-1' ? 'cancelled' : 'failed';
      const updatedPayment = await Payment.findOneAndUpdate(
        { orderId: order_id, status: { $ne: 'completed' } },
        {
          $set: {
            status: terminalStatus,
            ...(sanitizedPaymentId ? { payherePaymentId: sanitizedPaymentId } : {}),
            lastWebhookStatusCode: status_code,
            webhookProcessedAt: now,
          },
        },
        { new: true }
      );

      if (!updatedPayment && status_code === '-3') {
        await Payment.findOneAndUpdate(
          { orderId: order_id, status: 'completed' },
          {
            $set: {
              ...(sanitizedPaymentId ? { payherePaymentId: sanitizedPaymentId } : {}),
              lastWebhookStatusCode: status_code,
              webhookProcessedAt: now,
            },
          },
          { new: true }
        );
        logger.warn(`PayHere chargeback (-3) received for already-completed Order ${order_id}; manual review required`);
      }
    }

    res.status(200).send('OK');
  } catch (err) {
    logger.error('Error handling PayHere notification:', err);
    next(err);
  }
};

// ── GET /api/payments/history ───────────────────────────────────────────────
export const getPaymentHistory = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const payments = await Payment.find({ userId: req.user!._id })
      .populate('propertyId', 'title location askingPrice images')
      .sort({ createdAt: -1 })
      .lean();

    res.json({
      success: true,
      data: { payments },
    });
  } catch (err) {
    next(err);
  }
};
