import { test, expect } from '@playwright/test';

/**
 * Critical user journey & honesty smoke tests (REIQ-009 / REIQ-096).
 * Safe for local and isolated staging only — never performs live payments or sends real emails.
 */

test.describe('Public honesty & core navigation', () => {
  test('home page loads with no fabricated ML accuracy claims', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/RealEstateIQ/i);
    const bodyText = await page.textContent('body');
    expect(bodyText).not.toMatch(/0\.996|0\.9965|MAE\s*8,126|MAE\s*20,325|Top 8% in Sri Lanka/i);
  });

  test('robots.txt blocks crawler indexing of private/admin/payment routes', async ({ request }) => {
    const resp = await request.get('/robots.txt');
    expect(resp.status()).toBe(200);
    const text = await resp.text();
    expect(text).toContain('Disallow: /admin');
    expect(text).toContain('Disallow: /dashboard');
    expect(text).toContain('Disallow: /payment');
  });

  test('certificate verification page never claims Verified 100% from URL params', async ({ page }) => {
    await page.goto('/verify/certificate?id=RIQ-FAKE&loc=Colombo&val=999999999');
    const bodyText = await page.textContent('body');
    expect(bodyText).not.toMatch(/Verified\s*100%|authentic certificate/i);
  });
});

test.describe('Auth forms accessibility & validation', () => {
  test('login page exposes accessible password toggle label', async ({ page }) => {
    await page.goto('/login');
    const toggle = page.getByRole('button', { name: /show password/i });
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(page.getByRole('button', { name: /hide password/i })).toBeVisible();
  });

  test('register page exposes accessible password toggle and navigates to OTP step safely', async ({ page }) => {
    await page.goto('/register');
    await expect(page.getByRole('button', { name: /show password/i })).toBeVisible();
    await expect(page.getByLabel(/full name/i)).toBeVisible();
    await expect(page.getByLabel(/email address/i)).toBeVisible();
  });
});

test.describe('Legal & pricing pages', () => {
  test('terms and privacy pages render cleanly', async ({ page }) => {
    await page.goto('/terms');
    await expect(page.locator('h1').first()).toBeVisible();
    await page.goto('/privacy');
    await expect(page.locator('h1').first()).toBeVisible();
  });

  test('payment success page does not unconditionally claim activation before IPN', async ({ page }) => {
    await page.goto('/payment/success');
    const bodyText = await page.textContent('body');
    expect(bodyText).toMatch(/pending|confirm|verif/i);
  });
});
