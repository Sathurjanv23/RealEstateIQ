import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { Property } from '../models/Property';
import { SavedProperty } from '../models/SavedProperty';
import { Prediction } from '../models/Prediction';
import { audit } from '../utils/auditLogger';
import { createError } from '../middleware/errorHandler';
import { AuthRequest } from '../middleware/auth';
import { mapToMlHub } from '../utils/sriLankaLocations';
import { isCloudinaryActive, uploadToCloudinary } from '../middleware/upload';

const escapeRegex = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const parseNonNegativeNumber = (value: unknown): number | null => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : null;
};

const VALID_PROPERTY_STATUSES = new Set(['active', 'pending', 'sold', 'rejected']);

const ALLOWED_PROPERTY_FIELDS = [
  'title',
  'description',
  'propertyType',
  'listingType',
  'rentalPeriod',
  'depositAmount',
  'location',
  'district',
  'area',
  'landSize',
  'bedrooms',
  'bathrooms',
  'parking',
  'houseAge',
  'amenities',
  'askingPrice',
  'latitude',
  'longitude',
  'images',
] as const;

const isValidImageUrl = (value: unknown): boolean => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 1000) return false;
  if (trimmed.startsWith('/uploads/')) {
    return (
      !trimmed.includes('..') &&
      !trimmed.includes('\\') &&
      !/%2e%2e/i.test(trimmed)
    );
  }
  try {
    const parsed = new URL(trimmed);
    const isProd = (process.env.NODE_ENV || '').trim().toLowerCase() === 'production';
    return parsed.protocol === 'https:' || (!isProd && parsed.protocol === 'http:');
  } catch {
    return false;
  }
};

const pickAllowedPropertyFields = (body: unknown): Record<string, unknown> => {
  const picked: Record<string, unknown> = {};
  if (!body || typeof body !== 'object') return picked;
  const record = body as Record<string, unknown>;
  for (const field of ALLOWED_PROPERTY_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(record, field) && record[field] !== undefined) {
      if (field === 'images') {
        if (Array.isArray(record.images)) {
          picked.images = record.images
            .slice(0, 20)
            .filter(isValidImageUrl)
            .map((url) => (url as string).trim());
        }
        continue;
      }
      picked[field] = record[field];
    }
  }
  return picked;
};

const isValidObjectId = (id: unknown): boolean =>
  typeof id === 'string' && mongoose.Types.ObjectId.isValid(id);

// ── List / Search / Filter ─────────────────────────────────────────────────
export const getProperties = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const {
      location,
      district,
      propertyType,
      minPrice,
      maxPrice,
      bedrooms,
      bathrooms,
      minArea,
      maxArea,
      page = '1',
      limit = '12',
      search,
      featured,
      status,
      listingType,
    } = req.query;

    const filter: Record<string, unknown> = {};

    // For non-admin, default to only active/non-rejected listings
    if (typeof status === 'string' && status.trim() && req.user?.role === 'ADMIN') {
      filter.status = status.trim();
    } else {
      filter.status = { $ne: 'rejected' }; // Show active and pending (or active by default)
    }

    const andClauses: Record<string, unknown>[] = [];

    if (typeof location === 'string' && location.trim()) {
      const escapedLocation = escapeRegex(location.trim());
      andClauses.push({
        $or: [
          { location: { $regex: new RegExp(`^${escapedLocation}$`, 'i') } },
          { district: { $regex: new RegExp(`^${escapedLocation}$`, 'i') } },
        ],
      });
    }

    if (typeof district === 'string' && district.trim()) {
      const escapedDistrict = escapeRegex(district.trim());
      andClauses.push({
        district: { $regex: new RegExp(`^${escapedDistrict}$`, 'i') },
      });
    }

    if (typeof propertyType === 'string' && propertyType.trim()) {
      filter.propertyType = propertyType.trim();
    }
    if (typeof listingType === 'string' && (listingType === 'sale' || listingType === 'rent')) {
      filter.listingType = listingType;
    }
    if (featured === 'true') filter.featured = true;

    const bedroomsNum = parseNonNegativeNumber(bedrooms);
    if (bedroomsNum !== null) filter.bedrooms = { $gte: bedroomsNum };

    const bathroomsNum = parseNonNegativeNumber(bathrooms);
    if (bathroomsNum !== null) filter.bathrooms = { $gte: bathroomsNum };

    const minAreaNum = parseNonNegativeNumber(minArea);
    const maxAreaNum = parseNonNegativeNumber(maxArea);
    if (minAreaNum !== null || maxAreaNum !== null) {
      const areaFilter: Record<string, number> = {};
      if (minAreaNum !== null) areaFilter.$gte = minAreaNum;
      if (maxAreaNum !== null) areaFilter.$lte = maxAreaNum;
      filter.area = areaFilter;
    }

    const minPriceNum = parseNonNegativeNumber(minPrice);
    const maxPriceNum = parseNonNegativeNumber(maxPrice);
    if (minPriceNum !== null || maxPriceNum !== null) {
      const priceFilter: Record<string, number> = {};
      if (minPriceNum !== null) priceFilter.$gte = minPriceNum;
      if (maxPriceNum !== null) priceFilter.$lte = maxPriceNum;
      filter.askingPrice = priceFilter;
    }

    if (typeof search === 'string' && search.trim()) {
      const sanitized = escapeRegex(search.trim().slice(0, 100));
      andClauses.push({
        $or: [
          { title: { $regex: sanitized, $options: 'i' } },
          { description: { $regex: sanitized, $options: 'i' } },
          { district: { $regex: sanitized, $options: 'i' } },
          { location: { $regex: sanitized, $options: 'i' } },
        ],
      });
    }

    if (andClauses.length > 0) {
      filter.$and = andClauses;
    }

    const parsedPage = typeof page === 'string' ? parseInt(page, 10) : NaN;
    const pageNum = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
    const parsedLimit = typeof limit === 'string' ? parseInt(limit, 10) : NaN;
    const limitNum = Number.isFinite(parsedLimit) && parsedLimit >= 1 ? Math.min(50, parsedLimit) : 12;
    const skip = (pageNum - 1) * limitNum;

    // Use .lean() and projection for 10K+ zero-lag queries
    const [properties, total] = await Promise.all([
      Property.find(filter)
        .select('title description propertyType location district area landSize bedrooms bathrooms parking houseAge askingPrice images featured status createdAt createdBy')
        .populate('createdBy', 'name')
        .sort({ featured: -1, createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      Property.countDocuments(filter),
    ]);

    res.json({
      success: true,
      data: {
        properties,
        pagination: {
          total,
          page: pageNum,
          limit: limitNum,
          pages: Math.ceil(total / limitNum),
        },
      },
    });
  } catch (err) {
    next(err);
  }
};

// ── Get single property ────────────────────────────────────────────────────
export const getProperty = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!isValidObjectId(req.params.id)) {
      next(createError('Invalid property ID.', 400, 'INVALID_ID'));
      return;
    }

    const property = await Property.findOne({ _id: req.params.id, status: { $ne: 'rejected' } })
      .populate('createdBy', 'name')
      .lean();

    if (!property) {
      next(createError('Property not found.', 404, 'NOT_FOUND'));
      return;
    }
    res.json({ success: true, data: { property } });
  } catch (err) {
    next(err);
  }
};

// ── List authenticated user's own properties ────────────────────────────────
export const getMyProperties = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const rawPage = typeof req.query.page === 'string' ? parseInt(req.query.page, 10) : NaN;
    const rawLimit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : NaN;
    const pageNum = Number.isFinite(rawPage) ? Math.min(Math.max(rawPage, 1), 1000) : 1;
    const limitNum = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 50) : 20;
    const skip = (pageNum - 1) * limitNum;

    const filter = { createdBy: req.user!._id };
    const [properties, total] = await Promise.all([
      Property.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      Property.countDocuments(filter),
    ]);

    res.json({
      success: true,
      data: {
        properties,
        pagination: {
          total,
          page: pageNum,
          limit: limitNum,
          pages: Math.ceil(total / limitNum),
        },
      },
    });
  } catch (err) {
    next(err);
  }
};

// ── Create property ────────────────────────────────────────────────────────
export const createProperty = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const propertyData = pickAllowedPropertyFields(req.body);
    if (!propertyData.district && typeof propertyData.location === 'string') {
      propertyData.district = propertyData.location;
    }

    const property = await Property.create({
      ...propertyData,
      status: 'active',
      createdBy: req.user!._id,
    });

    await audit({
      userId: req.user!._id.toString(),
      action: 'PROPERTY_CREATED',
      resource: 'properties',
      resourceId: property._id.toString(),
      metadata: { title: property.title, location: property.location },
      ipAddress: req.ip as string | undefined,
    });

    res.status(201).json({ success: true, data: { property } });
  } catch (err) {
    next(err);
  }
};

// ── Update property ────────────────────────────────────────────────────────
export const updateProperty = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!isValidObjectId(req.params.id)) {
      next(createError('Invalid property ID.', 400, 'INVALID_ID'));
      return;
    }

    const property = await Property.findById(req.params.id);
    if (!property) {
      next(createError('Property not found.', 404, 'NOT_FOUND'));
      return;
    }

    // Only creator or ADMIN can update
    const isOwner = property.createdBy.toString() === req.user!._id.toString();
    const isAdmin = req.user!.role === 'ADMIN';
    if (!isOwner && !isAdmin) {
      next(createError('Not authorized to update this property.', 403, 'FORBIDDEN'));
      return;
    }

    const updateData = pickAllowedPropertyFields(req.body);
    if (
      isAdmin &&
      typeof req.body?.status === 'string' &&
      VALID_PROPERTY_STATUSES.has(req.body.status)
    ) {
      updateData.status = req.body.status;
    }
    if (typeof updateData.location === 'string' && !updateData.district) {
      updateData.district = updateData.location;
    }

    const updated = await Property.findByIdAndUpdate(req.params.id, updateData, {
      new: true,
      runValidators: true,
    });

    await audit({
      userId: req.user!._id.toString(),
      action: 'PROPERTY_UPDATED',
      resource: 'properties',
      resourceId: String(req.params.id),
      ipAddress: req.ip as string | undefined,
    });

    res.json({ success: true, data: { property: updated } });
  } catch (err) {
    next(err);
  }
};

// ── Delete property ────────────────────────────────────────────────────────
export const deleteProperty = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!isValidObjectId(req.params.id)) {
      next(createError('Invalid property ID.', 400, 'INVALID_ID'));
      return;
    }

    const property = await Property.findById(req.params.id);
    if (!property) {
      next(createError('Property not found.', 404, 'NOT_FOUND'));
      return;
    }

    const isOwner = property.createdBy.toString() === req.user!._id.toString();
    const isAdmin = req.user!.role === 'ADMIN';
    if (!isOwner && !isAdmin) {
      next(createError('Not authorized to delete this property.', 403, 'FORBIDDEN'));
      return;
    }

    await property.deleteOne();

    await audit({
      userId: req.user!._id.toString(),
      action: 'PROPERTY_DELETED',
      resource: 'properties',
      resourceId: String(req.params.id),
      ipAddress: req.ip as string | undefined,
    });

    res.json({ success: true, data: { message: 'Property deleted.' } });
  } catch (err) {
    next(err);
  }
};

// ── Save property ──────────────────────────────────────────────────────────
export const saveProperty = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id: propertyId } = req.params;
    if (!isValidObjectId(propertyId)) {
      next(createError('Invalid property ID.', 400, 'INVALID_ID'));
      return;
    }
    const userId = req.user!._id.toString();

    const property = await Property.findById(propertyId);
    if (!property) {
      next(createError('Property not found.', 404, 'NOT_FOUND'));
      return;
    }

    try {
      await SavedProperty.create({ userId, propertyId: String(propertyId) });
    } catch (err: unknown) {
      const mongoErr = err as { code?: number };
      if (mongoErr.code === 11000) {
        next(createError('Property is already saved.', 409, 'ALREADY_SAVED'));
        return;
      }
      throw err;
    }

    await audit({ userId, action: 'PROPERTY_SAVED', resource: 'saved_properties', resourceId: String(propertyId), ipAddress: req.ip as string | undefined });

    res.status(201).json({ success: true, data: { message: 'Property saved.' } });
  } catch (err) {
    next(err);
  }
};

// ── Unsave property ────────────────────────────────────────────────────────
export const unsaveProperty = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id: propertyId } = req.params;
    if (!isValidObjectId(propertyId)) {
      next(createError('Invalid property ID.', 400, 'INVALID_ID'));
      return;
    }
    const userId = req.user!._id.toString();

    const deleted = await SavedProperty.findOneAndDelete({ userId, propertyId });
    if (!deleted) {
      next(createError('Property is not saved.', 404, 'NOT_FOUND'));
      return;
    }

    await audit({ userId, action: 'PROPERTY_UNSAVED', resource: 'saved_properties', resourceId: String(propertyId), ipAddress: req.ip as string | undefined });

    res.json({ success: true, data: { message: 'Property removed from saved.' } });
  } catch (err) {
    next(err);
  }
};

// ── Get saved properties ───────────────────────────────────────────────────
export const getSavedProperties = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = req.user!._id.toString();
    const saved = await SavedProperty.find({ userId })
      .populate({ path: 'propertyId', populate: { path: 'createdBy', select: 'name' } })
      .sort({ createdAt: -1 });

    res.json({
      success: true,
      data: { savedProperties: saved.map((s) => s.propertyId) },
    });
  } catch (err) {
    next(err);
  }
};

// ── Compare properties ─────────────────────────────────────────────────────
export const compareProperties = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { ids } = req.body as { ids: string[] };
    if (!ids || ids.length < 2) {
      next(createError('Provide at least 2 property IDs to compare.', 400, 'VALIDATION_ERROR'));
      return;
    }
    if (ids.length > 5) {
      next(createError('Cannot compare more than 5 properties at once.', 400, 'VALIDATION_ERROR'));
      return;
    }
    if (!ids.every((id) => isValidObjectId(id))) {
      next(createError('One or more property IDs are invalid.', 400, 'INVALID_ID'));
      return;
    }

    const properties = await Property.find({ _id: { $in: ids }, status: { $ne: 'rejected' } });

    // Fetch latest prediction scoped strictly to the authenticated user (no cross-user leak)
    const comparisons = await Promise.all(
      properties.map(async (prop) => {
        const latestPrediction = await Prediction.findOne({
          propertyId: prop._id,
          userId: req.user!._id,
        }).sort({ createdAt: -1 });

        const pricePerSqft = prop.askingPrice && prop.area > 0
          ? Math.round(prop.askingPrice / prop.area)
          : null;

        return {
          property: prop,
          estimatedValue: latestPrediction?.predictedPrice ?? null,
          estimatedPricePerSqft: latestPrediction?.pricePerSqft ?? null,
          pricePerSqft,
        };
      })
    );

    res.json({ success: true, data: { comparisons } });
  } catch (err) {
    next(err);
  }
};

// ── Upload Property Image ──────────────────────────────────────────────────
export const uploadPropertyImage = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.file) {
      next(createError('No image file provided.', 400, 'FILE_MISSING'));
      return;
    }

    // Upload buffer via Cloudinary v2 stream when active; otherwise serve local disk path.
    const imageUrl: string = isCloudinaryActive
      ? await uploadToCloudinary(req.file)
      : `/uploads/${req.file.filename}`;

    res.status(201).json({
      success: true,
      data: {
        url: imageUrl,
        filename: req.file.filename || imageUrl.split('/').pop(),
        size: req.file.size,
        mimetype: req.file.mimetype,
      },
    });
  } catch (err) {
    next(err);
  }
};

// ── Upload Multiple Property Images (Cloudinary / Local) ───────────────────
export const uploadMultiplePropertyImages = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const files = req.files as Express.Multer.File[];
    if (!files || files.length === 0) {
      next(createError('No image files provided.', 400, 'FILE_MISSING'));
      return;
    }

    const uploaded = await Promise.all(
      files.map(async (file) => {
        const imageUrl: string = isCloudinaryActive
          ? await uploadToCloudinary(file)
          : `/uploads/${file.filename}`;
        return {
          url: imageUrl,
          filename: file.filename || imageUrl.split('/').pop(),
          size: file.size,
          mimetype: file.mimetype,
        };
      })
    );

    res.status(201).json({
      success: true,
      data: {
        images: uploaded,
        urls: uploaded.map((u) => u.url),
      },
    });
  } catch (err) {
    next(err);
  }
};

// ── Get Storage / Cloudinary Upload Status ───────────────────────────────────
export const getUploadStatus = async (
  _req: Request,
  res: Response
): Promise<void> => {
  res.json({
    success: true,
    data: {
      provider: isCloudinaryActive ? 'cloudinary' : 'local-disk',
      isCloudinaryActive,
      cloudName: process.env.CLOUDINARY_CLOUD_NAME || null,
      maxFileSizeMb: 5,
      maxFiles: 8,
      allowedFormats: ['jpg', 'jpeg', 'png', 'webp'],
    },
  });
};


