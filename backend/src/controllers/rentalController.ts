import { Response } from 'express';
import mongoose from 'mongoose';
import { AuthRequest } from '../middleware/auth';
import { RentalApplication, ApplicationStatus, EmploymentStatus } from '../models/RentalApplication';
import { Property } from '../models/Property';
import { logger } from '../utils/logger';

const ALLOWED_RENTAL_TRANSITIONS: Record<ApplicationStatus, ApplicationStatus[]> = {
  PENDING: ['APPROVED', 'DECLINED', 'WITHDRAWN'],
  APPROVED: [],
  DECLINED: [],
  WITHDRAWN: [],
};

const VALID_RENTAL_STATUSES = new Set<ApplicationStatus>([
  'APPROVED',
  'DECLINED',
  'WITHDRAWN',
]);

export async function createRentalApplication(req: AuthRequest, res: Response): Promise<void> {
  try {
    const tenantId = req.user?._id;
    if (!tenantId) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    const {
      propertyId,
      fullName,
      email,
      phone,
      monthlyIncome,
      employmentStatus = 'EMPLOYED',
      employerOrBusinessName,
      occupantsCount = 1,
      hasPets = false,
      moveInDate,
      leaseDurationMonths = 12,
      additionalNotes,
      identityVerificationConsent,
    } = req.body;

    if (!propertyId || !fullName || !email || !phone || monthlyIncome === undefined || !moveInDate) {
      res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Missing required fields: propertyId, fullName, email, phone, monthlyIncome, and moveInDate are required.',
      });
      return;
    }

    if (identityVerificationConsent !== true) {
      res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Identity verification consent must be explicitly granted (true).',
      });
      return;
    }

    if (typeof propertyId !== 'string' || !mongoose.Types.ObjectId.isValid(propertyId)) {
      res.status(400).json({ success: false, code: 'INVALID_ID', message: 'Invalid property ID.' });
      return;
    }

    const monthlyIncomeNum = Number(monthlyIncome);
    if (!Number.isFinite(monthlyIncomeNum) || monthlyIncomeNum < 0) {
      res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Monthly income must be non-negative.',
      });
      return;
    }

    const parsedMoveInDate = new Date(moveInDate);
    if (Number.isNaN(parsedMoveInDate.getTime())) {
      res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'moveInDate must be a valid ISO8601 date.',
      });
      return;
    }

    const property = await Property.findById(propertyId);
    if (!property) {
      res.status(404).json({ success: false, message: 'Property not found' });
      return;
    }

    const application = await RentalApplication.create({
      propertyId,
      tenantId,
      landlordId: property.createdBy,
      fullName,
      email,
      phone,
      monthlyIncome: monthlyIncomeNum,
      employmentStatus: employmentStatus as EmploymentStatus,
      employerOrBusinessName,
      occupantsCount: Number(occupantsCount) || 1,
      hasPets: Boolean(hasPets),
      moveInDate: parsedMoveInDate,
      leaseDurationMonths: Number(leaseDurationMonths) || 12,
      additionalNotes,
      identityVerificationConsent: true,
      status: 'PENDING',
    });

    res.status(201).json({
      success: true,
      message: 'Rental application submitted successfully to landlord.',
      data: { application },
    });
  } catch (err: any) {
    logger.error(`createRentalApplication error: ${err.message}`);
    res.status(500).json({ success: false, message: 'Failed to submit rental application' });
  }
}

export async function getMyApplications(req: AuthRequest, res: Response): Promise<void> {
  try {
    const tenantId = req.user?._id;
    if (!tenantId) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    const applications = await RentalApplication.find({ tenantId })
      .populate('propertyId', 'title location district askingPrice images propertyType listingType rentalPeriod')
      .sort({ createdAt: -1 })
      .lean();

    res.json({
      success: true,
      data: { applications },
    });
  } catch (err: any) {
    logger.error(`getMyApplications error: ${err.message}`);
    res.status(500).json({ success: false, message: 'Failed to fetch rental applications' });
  }
}

export async function getReceivedApplications(req: AuthRequest, res: Response): Promise<void> {
  try {
    const landlordId = req.user?._id;
    if (!landlordId) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    const applications = await RentalApplication.find({ landlordId })
      .populate('propertyId', 'title location district askingPrice images propertyType listingType rentalPeriod')
      .populate('tenantId', 'name email avatar')
      .sort({ createdAt: -1 })
      .lean();

    res.json({
      success: true,
      data: { applications },
    });
  } catch (err: any) {
    logger.error(`getReceivedApplications error: ${err.message}`);
    res.status(500).json({ success: false, message: 'Failed to fetch received applications' });
  }
}

export async function updateApplicationStatus(req: AuthRequest, res: Response): Promise<void> {
  try {
    const userId = req.user?._id;
    const { id } = req.params;
    const { status } = req.body;

    if (typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, code: 'INVALID_ID', message: 'Invalid application ID.' });
      return;
    }

    if (typeof status !== 'string' || !VALID_RENTAL_STATUSES.has(status as ApplicationStatus)) {
      res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid application status.' });
      return;
    }

    const application = await RentalApplication.findById(id);
    if (!application) {
      res.status(404).json({ success: false, message: 'Application not found' });
      return;
    }

    const isLandlord = application.landlordId?.toString() === userId?.toString();
    const isTenant = application.tenantId.toString() === userId?.toString();
    const isAdmin = req.user?.role === 'ADMIN';

    if (!isLandlord && !isTenant && !isAdmin) {
      res.status(403).json({ success: false, message: 'Unauthorized to modify this application' });
      return;
    }

    const nextStatus = status as ApplicationStatus;

    // Enforce state transition state machine
    const allowedNext = ALLOWED_RENTAL_TRANSITIONS[application.status] || [];
    if (!allowedNext.includes(nextStatus)) {
      res.status(409).json({
        success: false,
        code: 'INVALID_STATE_TRANSITION',
        message: `Cannot transition application from ${application.status} to ${nextStatus}.`,
      });
      return;
    }

    if (nextStatus === 'WITHDRAWN' && !isTenant) {
      res.status(403).json({ success: false, message: 'Only the tenant may withdraw an application' });
      return;
    }
    if (nextStatus !== 'WITHDRAWN' && !isLandlord && !isAdmin) {
      res.status(403).json({ success: false, message: 'Tenant may only withdraw an application' });
      return;
    }

    const updatedApplication = await RentalApplication.findOneAndUpdate(
      { _id: id, status: application.status },
      { $set: { status: nextStatus } },
      { new: true, runValidators: true }
    );
    if (!updatedApplication) {
      res.status(409).json({
        success: false,
        code: 'INVALID_STATE_TRANSITION',
        message: 'Application status changed concurrently. Please refresh and try again.',
      });
      return;
    }

    res.json({
      success: true,
      message: `Rental application marked as ${status}.`,
      data: { application: updatedApplication },
    });
  } catch (err: any) {
    logger.error(`updateApplicationStatus error: ${err.message}`);
    res.status(500).json({ success: false, message: 'Failed to update application status' });
  }
}
