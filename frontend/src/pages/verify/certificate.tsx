import Head from 'next/head';
import { useRouter } from 'next/router';
import Link from 'next/link';
import {
  Info,
  Calendar,
  MapPin,
  Home,
  Bed,
  Bath,
  ArrowRight,
  FileText,
  AlertTriangle,
} from 'lucide-react';
import { WhatsAppButton } from '../../components/ui/WhatsAppButton';
import { getValuationWhatsAppUrl } from '../../utils/whatsapp';
import { BrandLogo } from '../../components/ui/BrandLogo';

export default function CertificateReferencePage() {
  const router = useRouter();
  const { id, loc, val, area, beds, baths, date } = router.query;

  const certId = typeof id === 'string' && id.trim() ? id.trim() : '—';
  const location = typeof loc === 'string' && loc.trim() ? loc.trim() : '—';
  const parsedVal = Number(val);
  const valuationPrice = Number.isFinite(parsedVal) && parsedVal > 0 ? parsedVal : null;
  const parsedArea = Number(area);
  const propertyArea = Number.isFinite(parsedArea) && parsedArea > 0 ? parsedArea : null;
  const parsedBeds = Number(beds);
  const bedrooms = Number.isFinite(parsedBeds) && parsedBeds >= 0 ? parsedBeds : null;
  const parsedBaths = Number(baths);
  const bathrooms = Number.isFinite(parsedBaths) && parsedBaths >= 0 ? parsedBaths : null;
  const issueDate = typeof date === 'string' && date.trim() ? date.trim() : '—';

  const whatsappUrl =
    valuationPrice !== null && location !== '—'
      ? getValuationWhatsAppUrl({
          certificateId: certId,
          location,
          area: propertyArea ?? 0,
          bedrooms: bedrooms ?? 0,
          predictedPrice: valuationPrice,
        })
      : null;

  return (
    <>
      <Head>
        <title>Estimate Summary Reference — RealEstateIQ</title>
        <meta
          name="description"
          content="Shared automated ML property estimate summary reference from RealEstateIQ Sri Lanka. Not a statutory appraisal or independently verified certificate."
        />
      </Head>

      <div className="min-h-screen bg-[#06080C] text-neutral-100 flex flex-col justify-between selection:bg-[#DFBA73] selection:text-black">
        {/* Top Navbar */}
        <header className="border-b border-white/[0.08] bg-[#0A0D14]/80 backdrop-blur-md px-6 py-4">
          <div className="max-w-4xl mx-auto flex items-center justify-between">
            <BrandLogo size="md" variant="luxury" />

            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider bg-amber-500/15 text-amber-300 border border-amber-500/30">
              <Info size={13} /> Reference Summary Only
            </span>
          </div>
        </header>

        {/* Main Reference Summary Card */}
        <main className="max-w-2xl w-full mx-auto px-4 py-10 space-y-6">
          <div className="luxury-glass-card p-8 sm:p-10 text-center relative overflow-hidden border border-amber-500/30 shadow-2xl">
            <div className="w-16 h-16 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-300 flex items-center justify-center mx-auto mb-4">
              <AlertTriangle size={30} />
            </div>

            <span className="inline-block text-[11px] uppercase tracking-widest font-bold px-3 py-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 mb-2">
              Unverified URL Reference
            </span>

            <h1 className="text-2xl sm:text-3xl font-serif font-bold text-white tracking-tight mt-1">
              Automated Estimate Summary
            </h1>
            <p className="text-xs text-neutral-400 mt-2 max-w-md mx-auto leading-relaxed">
              The values below are loaded directly from the shared link parameters and have{' '}
              <strong className="text-neutral-200">not</strong> been cryptographically verified against a
              backend registry. Run a fresh estimate on RealEstateIQ for current output.
            </p>

            {/* Reference ID Pill */}
            <div className="mt-5 inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#090D14] border border-white/[0.1] font-mono text-xs">
              <span className="text-neutral-400">Reference ID:</span>
              <strong className="text-[#DFBA73] font-bold">{certId}</strong>
            </div>

            {/* Valuation Price Highlight */}
            <div className="mt-7 pt-6 border-t border-white/[0.08]">
              <p className="text-[11px] uppercase font-bold text-neutral-400 tracking-wider mb-1">
                Link-Provided Estimated Amount
              </p>
              <div className="text-4xl sm:text-5xl font-serif font-black text-[#DFBA73] tracking-tight">
                {valuationPrice !== null ? `Rs. ${valuationPrice.toLocaleString()}` : '—'}
              </div>
              <p className="text-xs text-neutral-400 mt-1 font-medium">
                Sri Lankan Rupees (LKR) — Estimate Only, Not a Statutory Appraisal
              </p>
            </div>
          </div>

          {/* Link-provided Asset Specifications */}
          <div className="luxury-glass-card p-6 space-y-4">
            <h2 className="text-sm font-serif font-bold text-white uppercase tracking-wider flex items-center gap-2">
              <FileText size={15} className="text-[#DFBA73]" /> Referenced Property Parameters
            </h2>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-[#090D14] border border-white/[0.08]">
                <p className="text-neutral-400 font-medium flex items-center gap-1.5 mb-1">
                  <MapPin size={13} className="text-[#DFBA73]" /> Location
                </p>
                <p className="font-bold text-white text-sm">{location}</p>
              </div>

              <div className="p-3 rounded-xl bg-[#090D14] border border-white/[0.08]">
                <p className="text-neutral-400 font-medium flex items-center gap-1.5 mb-1">
                  <Home size={13} className="text-[#DFBA73]" /> Floor Area
                </p>
                <p className="font-bold text-white text-sm">
                  {propertyArea !== null ? `${propertyArea.toLocaleString()} sqft` : '—'}
                </p>
              </div>

              <div className="p-3 rounded-xl bg-[#090D14] border border-white/[0.08]">
                <p className="text-neutral-400 font-medium flex items-center gap-1.5 mb-1">
                  <Bed size={13} className="text-[#DFBA73]" /> Bedrooms
                </p>
                <p className="font-bold text-white text-sm">
                  {bedrooms !== null ? `${bedrooms} Beds` : '—'}
                </p>
              </div>

              <div className="p-3 rounded-xl bg-[#090D14] border border-white/[0.08]">
                <p className="text-neutral-400 font-medium flex items-center gap-1.5 mb-1">
                  <Bath size={13} className="text-[#DFBA73]" /> Bathrooms
                </p>
                <p className="font-bold text-white text-sm">
                  {bathrooms !== null ? `${bathrooms} Baths` : '—'}
                </p>
              </div>

              <div className="p-3 rounded-xl bg-[#090D14] border border-white/[0.08]">
                <p className="text-neutral-400 font-medium flex items-center gap-1.5 mb-1">
                  <Calendar size={13} className="text-[#DFBA73]" /> Summary Date
                </p>
                <p className="font-bold text-white text-sm">{issueDate}</p>
              </div>

              <div className="p-3 rounded-xl bg-[#090D14] border border-white/[0.08]">
                <p className="text-neutral-400 font-medium flex items-center gap-1.5 mb-1">
                  <Info size={13} className="text-amber-300" /> Verification
                </p>
                <p className="font-bold text-amber-300 text-sm">Not Verified</p>
              </div>
            </div>
          </div>

          {/* Action CTAs */}
          <div className="p-6 rounded-2xl bg-[#090D14] border border-white/[0.08] flex flex-col sm:flex-row items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-serif font-bold text-white">Need a fresh property estimate?</h3>
              <p className="text-xs text-neutral-400 mt-0.5">
                Re-run the live valuation tool with current parameters, or inquire via WhatsApp.
              </p>
            </div>
            {whatsappUrl ? (
              <WhatsAppButton
                href={whatsappUrl}
                label="WhatsApp Inquiry"
                sublabel="Discuss Estimate"
                className="w-full sm:w-auto shrink-0"
              />
            ) : (
              <Link
                href="/predict"
                className="btn-primary text-xs py-2.5 px-5 font-bold w-full sm:w-auto shrink-0"
              >
                Run New Estimate
              </Link>
            )}
          </div>

          {/* Back links */}
          <div className="flex items-center justify-between text-xs text-neutral-400 pt-2">
            <Link href="/predict" className="hover:text-[#DFBA73] transition-colors flex items-center gap-1">
              ← Run another estimate
            </Link>
            <Link href="/properties" className="hover:text-[#DFBA73] transition-colors flex items-center gap-1">
              Browse Sri Lanka properties <ArrowRight size={13} />
            </Link>
          </div>
        </main>

        <footer className="border-t border-white/[0.08] py-6 text-center text-xs text-neutral-500">
          <p>© {new Date().getFullYear()} RealEstateIQ — Automated Real Estate Estimate Platform, Sri Lanka. Not a statutory appraisal.</p>
        </footer>
      </div>
    </>
  );
}
