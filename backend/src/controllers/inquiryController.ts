import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { Inquiry, INQUIRY_STATUSES, InquiryStatus } from '../models/Inquiry';
import { Property } from '../models/Property';
import { AuthRequest } from '../middleware/auth';
import { emailService } from '../services/emailService';
import { logger } from '../utils/logger';

const DEFAULT_PAGE = 1;
const MAX_PAGE = 1000;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function isInquiryStatus(value: unknown): value is InquiryStatus {
  return typeof value === 'string' && (INQUIRY_STATUSES as readonly string[]).includes(value);
}

export async function createInquiry(req: Request, res: Response): Promise<void> {
  try {
    const {
      propertyId,
      propertyName,
      propertyLocation,
      name,
      phone,
      email,
      preferredDate,
      message,
    } = req.body;

    if (!propertyId || !propertyName || !name || !phone) {
      res.status(400).json({
        success: false,
        message: 'Missing required fields: propertyId, propertyName, name, and phone are required.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    if (typeof propertyId !== 'string' || !mongoose.Types.ObjectId.isValid(propertyId)) {
      res.status(400).json({
        success: false,
        message: 'Invalid propertyId.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const sanitizedLocation = typeof propertyLocation === 'string' && propertyLocation.length > 0
      ? propertyLocation
      : undefined;
    const sanitizedEmail = typeof email === 'string' && email.length > 0
      ? email
      : undefined;
    const sanitizedPreferredDate = typeof preferredDate === 'string' && preferredDate.length > 0
      ? preferredDate
      : undefined;
    const sanitizedMessage = typeof message === 'string' && message.length > 0
      ? message
      : undefined;

    // Verify referenced property exists and is eligible; derive title/location from DB
    const property = await Property.findOne({ _id: propertyId, status: { $ne: 'rejected' } })
      .select('createdBy title location')
      .lean();
    if (!property) {
      res.status(404).json({
        success: false,
        message: 'Property not found.',
        code: 'NOT_FOUND',
      });
      return;
    }

    const verifiedPropertyName = property.title || propertyName;
    const verifiedLocation = property.location || sanitizedLocation;

    const inquiry = await Inquiry.create({
      propertyId,
      ...(property.createdBy ? { propertyOwnerId: property.createdBy } : {}),
      propertyName: verifiedPropertyName,
      propertyLocation: verifiedLocation,
      name,
      phone,
      email: sanitizedEmail,
      preferredDate: sanitizedPreferredDate,
      message: sanitizedMessage,
    });

    // Send email notification asynchronously
    emailService.sendInquiryNotification({
      propertyName: verifiedPropertyName,
      propertyLocation: verifiedLocation,
      inquirerName: name,
      inquirerPhone: phone,
      inquirerEmail: sanitizedEmail,
      preferredDate: sanitizedPreferredDate,
      message: sanitizedMessage,
    }).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`Error in background inquiry email: ${msg}`);
    });

    const publicInquiry =
      typeof (inquiry as { toObject?: () => Record<string, unknown> }).toObject === 'function'
        ? { ...(inquiry as { toObject: () => Record<string, unknown> }).toObject() }
        : { ...(inquiry as unknown as Record<string, unknown>) };
    delete publicInquiry.propertyOwnerId;

    res.status(201).json({
      success: true,
      message: 'Viewing inquiry submitted successfully.',
      data: { inquiry: publicInquiry },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`createInquiry error: ${msg}`);
    res.status(500).json({
      success: false,
      message: 'Failed to submit inquiry.',
      code: 'INTERNAL_ERROR',
    });
  }
}

export async function getInquiries(req: Request, res: Response): Promise<void> {
  try {
    const { propertyId, status, page, limit } = req.query;
    const filter: Record<string, string> = {};

    if (propertyId !== undefined) {
      if (typeof propertyId !== 'string' || !mongoose.Types.ObjectId.isValid(propertyId)) {
        res.status(400).json({
          success: false,
          message: 'Invalid propertyId filter.',
          code: 'VALIDATION_ERROR',
        });
        return;
      }
      filter.propertyId = propertyId;
    }

    if (status !== undefined) {
      if (!isInquiryStatus(status)) {
        res.status(400).json({
          success: false,
          message: 'Invalid status. Must be one of: new, contacted, resolved, cancelled.',
          code: 'VALIDATION_ERROR',
        });
        return;
      }
      filter.status = status;
    }

    const parsedPage = typeof page === 'string' ? parseInt(page, 10) : NaN;
    const parsedLimit = typeof limit === 'string' ? parseInt(limit, 10) : NaN;
    const pageNum = Number.isFinite(parsedPage)
      ? Math.min(Math.max(parsedPage, 1), MAX_PAGE)
      : DEFAULT_PAGE;
    const limitNum = Number.isFinite(parsedLimit)
      ? Math.min(Math.max(parsedLimit, 1), MAX_LIMIT)
      : DEFAULT_LIMIT;
    const skip = (pageNum - 1) * limitNum;

    const [inquiries, total] = await Promise.all([
      Inquiry.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limitNum),
      Inquiry.countDocuments(filter),
    ]);

    res.json({
      success: true,
      data: {
        inquiries,
        pagination: {
          page: pageNum,
          limit: limitNum,
          total,
          pages: Math.ceil(total / limitNum),
        },
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`getInquiries error: ${msg}`);
    res.status(500).json({
      success: false,
      message: 'Failed to retrieve inquiries.',
      code: 'INTERNAL_ERROR',
    });
  }
}

export async function updateInquiryStatus(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({
        success: false,
        message: 'Invalid inquiry ID.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    if (!isInquiryStatus(status)) {
      res.status(400).json({
        success: false,
        message: 'Invalid status. Must be one of: new, contacted, resolved, cancelled.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const inquiry = await Inquiry.findByIdAndUpdate(
      id,
      { $set: { status } },
      { new: true, runValidators: true }
    );

    if (!inquiry) {
      res.status(404).json({
        success: false,
        message: 'Inquiry not found.',
        code: 'NOT_FOUND',
      });
      return;
    }

    logger.info(
      `Inquiry status updated: id=${id} status=${status} actor=${req.user?._id?.toString() ?? 'unknown'}`
    );

    res.json({
      success: true,
      message: `Inquiry status updated to ${status}`,
      data: { inquiry },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`updateInquiryStatus error: ${msg}`);
    res.status(500).json({
      success: false,
      message: 'Failed to update inquiry status.',
      code: 'INTERNAL_ERROR',
    });
  }
}

export async function deleteInquiry(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { id } = req.params;

    if (typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({
        success: false,
        message: 'Invalid inquiry ID.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const inquiry = await Inquiry.findByIdAndDelete(id);

    if (!inquiry) {
      res.status(404).json({
        success: false,
        message: 'Inquiry not found.',
        code: 'NOT_FOUND',
      });
      return;
    }

    logger.info(
      `Inquiry deleted: id=${id} actor=${req.user?._id?.toString() ?? 'unknown'}`
    );

    res.json({
      success: true,
      message: 'Inquiry deleted successfully',
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`deleteInquiry error: ${msg}`);
    res.status(500).json({
      success: false,
      message: 'Failed to delete inquiry.',
      code: 'INTERNAL_ERROR',
    });
  }
}
