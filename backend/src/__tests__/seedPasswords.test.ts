import crypto from 'crypto';
import { resolveSeedPasswords } from '../config/env';

describe('resolveSeedPasswords (REIQ-015)', () => {
  it('refuses default passwords in development when env vars are missing', () => {
    const result = resolveSeedPasswords({ NODE_ENV: 'development' });
    expect(result.allowed).toBe(false);
    expect(result.reason).toMatch(/explicitly set/i);
  });

  it('rejects short explicit passwords (< 12 characters)', () => {
    const result = resolveSeedPasswords({
      NODE_ENV: 'development',
      SEED_ADMIN_PASSWORD: 'short',
      SEED_USER_PASSWORD: 'short',
    });
    expect(result.allowed).toBe(false);
    expect(result.reason).toMatch(/12 characters/i);
  });

  it('accepts strong explicit passwords in non-production environments', () => {
    const adminPw = crypto.randomBytes(12).toString('hex');
    const userPw = crypto.randomBytes(12).toString('hex');
    const result = resolveSeedPasswords({
      NODE_ENV: 'development',
      SEED_ADMIN_PASSWORD: adminPw,
      SEED_USER_PASSWORD: userPw,
    });
    expect(result).toEqual({
      allowed: true,
      adminPassword: adminPw,
      userPassword: userPw,
    });
  });

  it('permits test fixture fallback strictly when NODE_ENV=test', () => {
    const result = resolveSeedPasswords({ NODE_ENV: 'test' });
    expect(result.allowed).toBe(true);
    expect(result.adminPassword).toBeTruthy();
    expect(result.userPassword).toBeTruthy();
  });
});
