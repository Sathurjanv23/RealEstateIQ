import crypto from 'crypto';
import multer from 'multer';
import { v2 as cloudinary } from 'cloudinary';
import path from 'path';
import fs from 'fs';
import { createError } from './errorHandler';
import { logger } from '../utils/logger';

const CLOUDINARY_CONFIGURED =
  !!(process.env.CLOUDINARY_CLOUD_NAME &&
    process.env.CLOUDINARY_API_KEY &&
    process.env.CLOUDINARY_API_SECRET);

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export const MIME_TO_EXTENSION: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

export const ALLOWED_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

export function isAllowedImageUpload(mimetype: string, originalname: string): boolean {
  const normalizedMime = mimetype.toLowerCase().trim();
  const ext = path.extname(originalname).toLowerCase();
  if (!ALLOWED_IMAGE_MIME_TYPES.has(normalizedMime)) {
    return false;
  }
  if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    return false;
  }
  if (normalizedMime === 'image/png' && ext !== '.png') return false;
  if (normalizedMime === 'image/webp' && ext !== '.webp') return false;
  if (normalizedMime === 'image/jpeg' && ext !== '.jpg' && ext !== '.jpeg') return false;
  return true;
}

export function generateSafeUploadFilename(mimetype: string): string {
  const ext = MIME_TO_EXTENSION[mimetype.toLowerCase().trim()] || '.jpg';
  return `property-${Date.now()}-${crypto.randomUUID()}${ext}`;
}

if (CLOUDINARY_CONFIGURED) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME!,
    api_key:    process.env.CLOUDINARY_API_KEY!,
    api_secret: process.env.CLOUDINARY_API_SECRET!,
    secure: true,
  });
  logger.info('Upload: Cloudinary v2 storage configured.');
} else {
  logger.warn('Upload: Cloudinary env vars not set — falling back to local disk storage.');
}

// ── Local disk storage (fallback for development) ────────────────────────────
const uploadDir = path.join(__dirname, '../../uploads');
if (!CLOUDINARY_CONFIGURED && !fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const diskStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, uploadDir);
  },
  filename: (_req, file, cb) => {
    cb(null, generateSafeUploadFilename(file.mimetype));
  },
});

const fileFilter = (
  _req: unknown,
  file: Express.Multer.File,
  cb: multer.FileFilterCallback
) => {
  if (isAllowedImageUpload(file.mimetype, file.originalname)) {
    cb(null, true);
  } else {
    cb(
      createError(
        'Only valid JPEG, PNG, and WebP image files with matching extensions are allowed.',
        400,
        'INVALID_FILE_TYPE'
      ) as unknown as Error
    );
  }
};

/**
 * upload middleware:
 *  - Uses memoryStorage in production (streamed directly to Cloudinary v2)
 *  - Falls back to local disk storage in development
 */
export const upload = multer({
  storage: CLOUDINARY_CONFIGURED ? multer.memoryStorage() : diskStorage,
  limits: { fileSize: 5 * 1024 * 1024, files: 8 }, // 5 MB max, 8 files max
  fileFilter,
});

/** Stream an uploaded file buffer to Cloudinary v2 and return its secure URL. */
export async function uploadToCloudinary(file: Express.Multer.File): Promise<string> {
  if (!file.buffer) {
    throw createError('Missing image buffer for cloud upload.', 400, 'FILE_MISSING');
  }

  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: 'realestate-iq/properties',
        resource_type: 'image',
        transformation: [{ quality: 'auto:best', fetch_format: 'auto' }],
      },
      (error, result) => {
        if (error || !result?.secure_url) {
          reject(error || new Error('Cloudinary upload returned no URL.'));
          return;
        }
        resolve(result.secure_url);
      }
    );
    stream.end(file.buffer);
  });
}

/** True when Cloudinary is the active storage provider */
export const isCloudinaryActive = CLOUDINARY_CONFIGURED;
