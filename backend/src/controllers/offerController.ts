import { Response } from 'express';
import mongoose from 'mongoose';
import { AuthRequest } from '../middleware/auth';
import { Offer, OfferStatus, FinancingType } from '../models/Offer';
import { Property } from '../models/Property';
import { logger } from '../utils/logger';

const ALLOWED_OFFER_TRANSITIONS: Record<OfferStatus, OfferStatus[]> = {
  PENDING: ['ACCEPTED', 'COUNTERED', 'REJECTED', 'WITHDRAWN'],
  COUNTERED: ['ACCEPTED', 'COUNTERED', 'REJECTED', 'WITHDRAWN'],
  ACCEPTED: [],
  REJECTED: [],
  WITHDRAWN: [],
};

const VALID_OFFER_STATUSES = new Set<OfferStatus>([
  'ACCEPTED',
  'COUNTERED',
  'REJECTED',
  'WITHDRAWN',
]);

export async function createOffer(req: AuthRequest, res: Response): Promise<void> {
  try {
    const buyerId = req.user?._id;
    if (!buyerId) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    const {
      propertyId,
      offerAmount,
      buyerName,
      buyerEmail,
      buyerPhone,
      financingType = 'CASH',
      targetClosingDays = 30,
      termsMessage,
    } = req.body;

    if (!propertyId || offerAmount === undefined || !buyerName || !buyerPhone || !buyerEmail) {
      res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Missing required fields: propertyId, offerAmount, buyerName, buyerEmail, and buyerPhone are required.',
      });
      return;
    }

    if (typeof propertyId !== 'string' || !mongoose.Types.ObjectId.isValid(propertyId)) {
      res.status(400).json({ success: false, code: 'INVALID_ID', message: 'Invalid property ID.' });
      return;
    }

    const offerAmountNum = Number(offerAmount);
    if (!Number.isFinite(offerAmountNum) || offerAmountNum <= 0) {
      res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Offer amount must be a positive number.',
      });
      return;
    }

    const property = await Property.findById(propertyId);
    if (!property) {
      res.status(404).json({ success: false, message: 'Property not found' });
      return;
    }

    if (property.createdBy?.toString() === buyerId.toString()) {
      res.status(400).json({
        success: false,
        code: 'SELF_OFFER_NOT_ALLOWED',
        message: 'You cannot submit an offer on your own property.',
      });
      return;
    }

    const askingPrice = property.askingPrice || offerAmountNum;
    const differencePercent = askingPrice > 0
      ? Number((((offerAmountNum - askingPrice) / askingPrice) * 100).toFixed(1))
      : 0;

    const offer = await Offer.create({
      propertyId,
      buyerId,
      sellerId: property.createdBy,
      buyerName,
      buyerEmail,
      buyerPhone,
      offerAmount: offerAmountNum,
      askingPrice,
      differencePercent,
      financingType: financingType as FinancingType,
      targetClosingDays: Number(targetClosingDays) || 30,
      termsMessage,
      status: 'PENDING',
    });

    res.status(201).json({
      success: true,
      message: 'Offer submitted successfully to seller.',
      data: { offer },
    });
  } catch (err: any) {
    logger.error(`createOffer error: ${err.message}`);
    res.status(500).json({ success: false, message: 'Failed to submit offer' });
  }
}

export async function getMyOffers(req: AuthRequest, res: Response): Promise<void> {
  try {
    const buyerId = req.user?._id;
    if (!buyerId) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    const offers = await Offer.find({ buyerId })
      .populate('propertyId', 'title location district askingPrice images propertyType listingType')
      .sort({ createdAt: -1 })
      .lean();

    res.json({
      success: true,
      data: { offers },
    });
  } catch (err: any) {
    logger.error(`getMyOffers error: ${err.message}`);
    res.status(500).json({ success: false, message: 'Failed to fetch your offers' });
  }
}

export async function getReceivedOffers(req: AuthRequest, res: Response): Promise<void> {
  try {
    const sellerId = req.user?._id;
    if (!sellerId) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    const offers = await Offer.find({ sellerId })
      .populate('propertyId', 'title location district askingPrice images propertyType listingType')
      .populate('buyerId', 'name email avatar')
      .sort({ createdAt: -1 })
      .lean();

    res.json({
      success: true,
      data: { offers },
    });
  } catch (err: any) {
    logger.error(`getReceivedOffers error: ${err.message}`);
    res.status(500).json({ success: false, message: 'Failed to fetch incoming offers' });
  }
}

export async function updateOfferStatus(req: AuthRequest, res: Response): Promise<void> {
  try {
    const userId = req.user?._id;
    const { id } = req.params;
    const { status, counterOfferAmount, counterMessage } = req.body;

    if (typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, code: 'INVALID_ID', message: 'Invalid offer ID.' });
      return;
    }

    if (typeof status !== 'string' || !VALID_OFFER_STATUSES.has(status as OfferStatus)) {
      res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid offer status.' });
      return;
    }

    const offer = await Offer.findById(id);
    if (!offer) {
      res.status(404).json({ success: false, message: 'Offer not found' });
      return;
    }

    // Ensure only seller, buyer, or admin can update
    const isSeller = offer.sellerId?.toString() === userId?.toString();
    const isBuyer = offer.buyerId.toString() === userId?.toString();
    const isAdmin = req.user?.role === 'ADMIN';

    if (!isSeller && !isBuyer && !isAdmin) {
      res.status(403).json({ success: false, message: 'Unauthorized to modify this offer' });
      return;
    }

    const nextStatus = status as OfferStatus;

    // Enforce state transition state machine
    const allowedNext = ALLOWED_OFFER_TRANSITIONS[offer.status] || [];
    if (!allowedNext.includes(nextStatus)) {
      res.status(409).json({
        success: false,
        code: 'INVALID_STATE_TRANSITION',
        message: `Cannot transition offer from ${offer.status} to ${nextStatus}.`,
      });
      return;
    }

    // Role-based transition permissions
    if (nextStatus === 'WITHDRAWN' && !isBuyer) {
      res.status(403).json({ success: false, message: 'Only the buyer may withdraw an offer' });
      return;
    }
    if (nextStatus !== 'WITHDRAWN' && !isSeller && !isAdmin) {
      res.status(403).json({ success: false, message: 'Buyer may only withdraw an offer' });
      return;
    }

    const updateFields: Record<string, unknown> = { status: nextStatus };
    if (nextStatus === 'COUNTERED' && (isSeller || isAdmin)) {
      if (counterOfferAmount !== undefined) {
        const counterNum = Number(counterOfferAmount);
        if (!Number.isFinite(counterNum) || counterNum <= 0) {
          res.status(400).json({
            success: false,
            code: 'VALIDATION_ERROR',
            message: 'Counter offer amount must be a positive number.',
          });
          return;
        }
        updateFields.counterOfferAmount = counterNum;
      }
      if (typeof counterMessage === 'string') {
        updateFields.counterMessage = counterMessage.trim();
      }
    }

    const updatedOffer = await Offer.findOneAndUpdate(
      { _id: id, status: offer.status },
      { $set: updateFields },
      { new: true, runValidators: true }
    );
    if (!updatedOffer) {
      res.status(409).json({
        success: false,
        code: 'INVALID_STATE_TRANSITION',
        message: 'Offer status changed concurrently. Please refresh and try again.',
      });
      return;
    }

    res.json({
      success: true,
      message: `Offer status updated to ${status}.`,
      data: { offer: updatedOffer },
    });
  } catch (err: any) {
    logger.error(`updateOfferStatus error: ${err.message}`);
    res.status(500).json({ success: false, message: 'Failed to update offer status' });
  }
}
