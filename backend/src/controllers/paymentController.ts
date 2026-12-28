import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { Payment, PackageType } from '../models/Payment';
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
      currency: pkg.currency,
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
      !isNonEmptyString(merchant_id) ||
      !isNonEmptyString(order_id) ||
      !isNonEmptyString(payhere_amount) ||
      !isNonEmptyString(payhere_currency) ||
      !isNonEmptyString(status_code) ||
      !isNonEmptyString(md5sig)
    ) {
      res.status(400).send('Missing or malformed required parameters');
      return;
    }

    const merchantId = merchant_id.trim();
    const orderId = order_id.trim();
    const payhereAmount = payhere_amount.trim();
    const payhereCurrency = payhere_currency.trim();
    const statusCode = status_code.trim();
    const receivedSig = md5sig.trim().toUpperCase();
    const sanitizedPaymentId = isNonEmptyString(payment_id) ? payment_id.trim() : undefined;

    logger.info(`Received PayHere notification for Order: ${orderId}, Status: ${statusCode}`);

    if (merchantId !== config.merchantId) {
      logger.warn(`PayHere merchant_id mismatch for Order ${orderId}`);
      res.status(400).send('Invalid merchant ID');
      return;
    }

    if (!MD5_HEX_REGEX.test(receivedSig)) {
      logger.warn(`PayHere malformed signature for Order ${orderId}`);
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
      .update(`${merchantId}${orderId}${payhereAmount}${payhereCurrency}${statusCode}${secretHash}`)
      .digest('hex')
      .toUpperCase();

    if (!timingSafeStringEqual(localHash, receivedSig)) {
      logger.warn(`PayHere signature mismatch for Order ${orderId}`);
      res.status(400).send('Signature verification failed');
      return;
    }

    if (!ALLOWED_WEBHOOK_STATUS_CODES.has(statusCode)) {
      logger.warn(`PayHere unrecognized status_code ${statusCode} for Order ${orderId}`);
      res.status(400).send('Invalid status code');
      return;
    }

    const payment = await Payment.findOne({ orderId });
    if (!payment) {
      logger.warn(`Payment not found for orderId: ${orderId}`);
      res.status(404).send('Payment not found');
      return;
    }

    if (payhereCurrency !== payment.currency) {
      logger.warn(`PayHere currency mismatch for Order ${orderId}: expected ${payment.currency}, got ${payhereCurrency}`);
      res.status(400).send('Currency mismatch');
      return;
    }

    const parsedAmount = Number(payhereAmount);
    if (
      !TWO_DECIMAL_AMOUNT_REGEX.test(payhereAmount) ||
      !Number.isFinite(parsedAmount) ||
      Math.abs(parsedAmount - payment.amount) >= 0.005
    ) {
      logger.warn(`PayHere amount mismatch for Order ${orderId}: expected ${payment.amount}, got ${payhereAmount}`);
      res.status(400).send('Amount mismatch');
      return;
    }

    const now = new Date();

    // Status code 2 = Success in PayHere
    if (statusCode === '2') {
      // Atomic conditional transition: only ONE webhook call can move a payment into 'completed'.
      const updatedPayment = await Payment.findOneAndUpdate(
        { orderId, status: { $ne: 'completed' } },
        {
          $set: {
            status: 'completed',
            ...(sanitizedPaymentId ? { payherePaymentId: sanitizedPaymentId } : {}),
            paidAt: now,
            lastWebhookStatusCode: statusCode,
            webhookProcessedAt: now,
          },
        },
        { new: true }
      );

      if (!updatedPayment) {
        logger.info(`Duplicate PayHere success notification ignored for Order ${orderId}`);
        res.status(200).send('OK');
        return;
      }

      const pkg = PRICING_PACKAGES.find((p) => p.id === updatedPayment.packageType);

      // If featured listing, boost property and extend from max(now, existingFeaturedExpiresAt)
      if (updatedPayment.propertyId) {
        const durationDays = pkg?.durationDays || 7;
        const existingProperty = await Property.findById(updatedPayment.propertyId);
        const existingExpiryMs =
          existingProperty?.featuredExpiresAt instanceof Date
            ? existingProperty.featuredExpiresAt.getTime()
            : 0;
        const baseTimeMs = Math.max(now.getTime(), existingExpiryMs);
        const expiresAt = new Date(baseTimeMs + durationDays * 24 * 60 * 60 * 1000);

        await Property.findByIdAndUpdate(updatedPayment.propertyId, {
          featured: true,
          featuredExpiresAt: expiresAt,
        });

        logger.info(`Property ${updatedPayment.propertyId} boosted to Featured until ${expiresAt.toISOString()}`);
      }

      // If Agent Pro subscription, upgrade user and extend subscriptionExpiresAt
      if (updatedPayment.packageType === 'agent_pro_monthly') {
        const durationDays = pkg?.durationDays || 30;
        const existingUser = await User.findById(updatedPayment.userId);
        const existingSubExpiryMs =
          existingUser?.subscriptionExpiresAt instanceof Date
            ? existingUser.subscriptionExpiresAt.getTime()
            : 0;
        const baseTimeMs = Math.max(now.getTime(), existingSubExpiryMs);
        const subscriptionExpiresAt = new Date(baseTimeMs + durationDays * 24 * 60 * 60 * 1000);

        await User.findByIdAndUpdate(updatedPayment.userId, {
          isVerifiedAgent: true,
          subscriptionTier: 'pro',
          subscriptionExpiresAt,
        });
        logger.info(`User ${updatedPayment.userId} upgraded to Agent Pro until ${subscriptionExpiresAt.toISOString()}`);
      }
    } else if (statusCode === '0') {
      // Only update metadata when still pending — never downgrade completed/failed/cancelled.
      await Payment.findOneAndUpdate(
        { orderId, status: 'pending' },
        {
          $set: {
            ...(sanitizedPaymentId ? { payherePaymentId: sanitizedPaymentId } : {}),
            lastWebhookStatusCode: statusCode,
            webhookProcessedAt: now,
          },
        },
        { new: true }
      );
    } else {
      // Status codes -1 (cancelled), -2 (failed), -3 (charged back): never overwrite completed.
      const terminalStatus = statusCode === '-1' ? 'cancelled' : 'failed';
      await Payment.findOneAndUpdate(
        { orderId, status: { $ne: 'completed' } },
        {
          $set: {
            status: terminalStatus,
            ...(sanitizedPaymentId ? { payherePaymentId: sanitizedPaymentId } : {}),
            lastWebhookStatusCode: statusCode,
            webhookProcessedAt: now,
          },
        },
        { new: true }
      );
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
