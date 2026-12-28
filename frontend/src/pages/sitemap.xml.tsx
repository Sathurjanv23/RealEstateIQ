import { GetServerSideProps } from 'next';
import axios from 'axios';

const OBJECT_ID_PATTERN = /^[a-fA-F0-9]{24}$/;

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getSiteUrl(): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  const raw = configured || 'https://real-estate-iq-pi.vercel.app';
  return raw.replace(/\/+$/, '');
}

function generateSiteMap(siteUrl: string, propertyIds: string[]): string {
  const safeBase = escapeXml(siteUrl);
  const staticPages = [
    { url: '', priority: '1.0', changefreq: 'daily' },
    { url: '/properties', priority: '0.9', changefreq: 'daily' },
    { url: '/predict', priority: '0.9', changefreq: 'weekly' },
    { url: '/market', priority: '0.8', changefreq: 'daily' },
    { url: '/pricing', priority: '0.8', changefreq: 'weekly' },
    { url: '/compare', priority: '0.7', changefreq: 'monthly' },
    { url: '/recommendations', priority: '0.7', changefreq: 'weekly' },
    { url: '/terms', priority: '0.4', changefreq: 'yearly' },
    { url: '/privacy', priority: '0.4', changefreq: 'yearly' },
  ];

  const currentDate = new Date().toISOString().split('T')[0];

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  ${staticPages
    .map(
      (page) => `
    <url>
      <loc>${safeBase}${page.url}</loc>
      <lastmod>${currentDate}</lastmod>
      <changefreq>${page.changefreq}</changefreq>
      <priority>${page.priority}</priority>
    </url>`
    )
    .join('')}
  ${propertyIds
    .map(
      (id) => `
    <url>
      <loc>${safeBase}/properties/${escapeXml(id)}</loc>
      <lastmod>${currentDate}</lastmod>
      <changefreq>weekly</changefreq>
      <priority>0.8</priority>
    </url>`
    )
    .join('')}
</urlset>`;
}

export default function SiteMap() {
  return null;
}

export const getServerSideProps: GetServerSideProps = async ({ res }) => {
  let propertyIds: string[] = [];
  const siteUrl = getSiteUrl();
  const apiUrl = process.env.NEXT_PUBLIC_API_URL?.trim();

  if (apiUrl) {
    try {
      const { data } = await axios.get(`${apiUrl.replace(/\/+$/, '')}/api/properties?limit=200`, {
        timeout: 4000,
      });
      if (Array.isArray(data?.data?.properties)) {
        propertyIds = data.data.properties
          .map((p: { _id?: unknown }) => (typeof p?._id === 'string' ? p._id : ''))
          .filter((id: string) => OBJECT_ID_PATTERN.test(id));
      }
    } catch {
      // Do not emit hardcoded or nonexistent property IDs when the API is unavailable.
      propertyIds = [];
    }
  }

  const sitemap = generateSiteMap(siteUrl, propertyIds);

  res.setHeader('Content-Type', 'text/xml');
  res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=7200');
  res.write(sitemap);
  res.end();

  return {
    props: {},
  };
};
