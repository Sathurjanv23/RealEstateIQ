import {
  isAllowedImageUpload,
  generateSafeUploadFilename,
  ALLOWED_IMAGE_MIME_TYPES,
} from '../middleware/upload';

describe('Upload security hardening (REIQ-025)', () => {
  it('accepts matching JPEG, PNG, and WebP extensions and MIME types', () => {
    expect(isAllowedImageUpload('image/jpeg', 'photo.jpg')).toBe(true);
    expect(isAllowedImageUpload('image/jpeg', 'photo.JPEG')).toBe(true);
    expect(isAllowedImageUpload('image/png', 'floorplan.png')).toBe(true);
    expect(isAllowedImageUpload('image/webp', 'villa.webp')).toBe(true);
  });

  it('rejects mismatched extension and MIME type spoofing', () => {
    expect(isAllowedImageUpload('image/jpeg', 'shell.php')).toBe(false);
    expect(isAllowedImageUpload('image/png', 'image.jpg')).toBe(false);
    expect(isAllowedImageUpload('image/webp', 'image.png')).toBe(false);
    expect(isAllowedImageUpload('image/svg+xml', 'xss.svg')).toBe(false);
    expect(isAllowedImageUpload('text/html', 'evil.jpg')).toBe(false);
    expect(isAllowedImageUpload('image/jpeg', 'no-extension')).toBe(false);
    expect(isAllowedImageUpload('image/jpg', 'legacy.jpg')).toBe(false);
  });

  it('generates safe UUID-based filenames derived solely from validated MIME type', () => {
    const first = generateSafeUploadFilename('image/png');
    const second = generateSafeUploadFilename('image/png');
    expect(first).toMatch(/^property-\d+-[0-9a-f-]{36}\.png$/);
    expect(first).not.toBe(second);
    expect(generateSafeUploadFilename('image/webp')).toMatch(/\.webp$/);
    expect(ALLOWED_IMAGE_MIME_TYPES.has('image/svg+xml')).toBe(false);
  });
});
