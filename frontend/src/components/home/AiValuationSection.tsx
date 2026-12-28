import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/router';
import { Brain, Sparkles, ShieldCheck, ArrowRight, TrendingUp, Layers, CheckCircle2, RefreshCw } from 'lucide-react';
import { SL_LOCATIONS } from '../../utils/sriLankaLocations';
import { predictionService } from '../../services/services';

interface MlPredictionResult {
  predictedPrice: number;
  pricePerSqft: number | null;
  modelVersion: string;
  algorithm: string;
  datasetVersion: string;
  featureImportance: Record<string, number>;
  predictionInterval?: {
    low: number;
    high: number;
    level: number;
    method: string;
    empiricalCoverage?: number | null;
  } | null;
  lowDataWarning?: boolean;
  districtSampleCount?: number | null;
  modelMetrics?: {
    mae?: number | null;
    rmse?: number | null;
    r2?: number | null;
    log_r2?: number | null;
  } | null;
  disclaimer?: string;
}

export function AiValuationSection() {
  const router = useRouter();
  const [location, setLocation] = useState('Colombo');
  const [area, setArea] = useState<number>(2400);
  const [bedrooms, setBedrooms] = useState<number>(3);
  const [bathrooms, setBathrooms] = useState<number>(2);
  const [houseAge, setHouseAge] = useState<number>(10);
  const [propertyType, setPropertyType] = useState('villa');

  const [loading, setLoading] = useState<boolean>(false);
  const [prediction, setPrediction] = useState<MlPredictionResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Fetch authentic prediction directly from Python ML service via backend
  const fetchRealPrediction = async () => {
    if (!area || area <= 0) return;
    setLoading(true);
    setError(null);
    try {
      const res = await predictionService.estimate({
        area,
        bedrooms,
        bathrooms,
        location,
        house_age: houseAge,
        parking: 1,
      });
      if (res.data?.data?.prediction) {
        setPrediction(res.data.data.prediction);
      }
    } catch (err: unknown) {
      console.warn('ML Service estimate query note:', err);
      setError('ML valuation service calibrating. Please verify connection.');
    } finally {
      setLoading(false);
    }
  };

  // Trigger real prediction on mount and on debounced change
  useEffect(() => {
    const timer = setTimeout(() => {
      fetchRealPrediction();
    }, 400);
    return () => clearTimeout(timer);
  }, [location, area, bedrooms, bathrooms, houseAge]);

  const handleLaunchEngine = () => {
    router.push({
      pathname: '/predict',
      query: {
        location,
        area: area.toString(),
        bedrooms: bedrooms.toString(),
        bathrooms: bathrooms.toString(),
        house_age: houseAge.toString(),
        propertyType,
      },
    });
  };

  // Honest empirical interval from backend if available (never fabricate ±6%)
  const predictedValue =
    prediction?.predictedPrice != null &&
    Number.isFinite(prediction.predictedPrice) &&
    prediction.predictedPrice > 0
      ? prediction.predictedPrice
      : null;
  const pricePerSqft =
    prediction?.pricePerSqft != null && Number.isFinite(prediction.pricePerSqft)
      ? Math.round(prediction.pricePerSqft)
      : predictedValue && area > 0
      ? Math.round(predictedValue / area)
      : null;
  const interval = prediction?.predictionInterval;
  const hasInterval =
    interval != null && Number.isFinite(interval.low) && Number.isFinite(interval.high);
  const intervalLevelPct = hasInterval ? Math.round((interval.level ?? 0.9) * 100) : null;

  const featImportance = prediction?.featureImportance || {};
  const formatWeight = (key: string): string | null => {
    const val = featImportance[key];
    return typeof val === 'number' && Number.isFinite(val) ? (val * 100).toFixed(1) : null;
  };
  const areaWeight = formatWeight('area');
  const bathWeight = formatWeight('bathrooms');
  const ageWeight = formatWeight('house_age');
  const distWeight = formatWeight('district_rate');

  return (
    <section id="ai-valuation" className="py-20 sm:py-28 px-4 sm:px-6 max-w-7xl mx-auto border-t border-white/[0.08]">
      {/* Section Header */}
      <div className="text-center max-w-3xl mx-auto mb-14 sm:mb-18">
        <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-[#DFBA73]/10 border border-[#DFBA73]/30 text-[#DFBA73] text-[11px] font-bold uppercase tracking-[0.2em] mb-4">
          <Brain size={13} className="text-[#DFBA73]" />
          <span>Automated ML Estimate Engine</span>
        </div>
        <h2 className="text-3xl sm:text-4xl md:text-5xl font-serif font-normal text-white tracking-tight">
          AI-Powered Property Estimate
        </h2>
        <p className="text-xs sm:text-sm text-neutral-400 mt-3 leading-relaxed">
          RealEstateIQ generates automated market estimates from a Sri Lanka housing listings dataset using our live machine learning service. Estimate only — not a certified or statutory bank appraisal.
        </p>
      </div>

      {/* Two-Column Responsive Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Column: Interactive Parameters */}
        <div className="lg:col-span-7 luxury-glass-card p-6 sm:p-8 rounded-2xl md:rounded-3xl border border-white/[0.1] relative">
          <div className="flex items-center justify-between pb-4 mb-6 border-b border-white/[0.08]">
            <div>
              <h3 className="text-base sm:text-lg font-serif font-normal text-white">
                Valuation Parameters
              </h3>
              <p className="text-[11px] text-neutral-400 mt-0.5">
                Inputs evaluated by the authentic Sri Lanka trained ML model
              </p>
            </div>
            <span className="text-[10px] font-bold text-[#DFBA73] uppercase tracking-wider px-2.5 py-1 rounded bg-[#DFBA73]/10 border border-[#DFBA73]/20">
              Live Model
            </span>
          </div>

          <div className="space-y-5">
            {/* Row 1: Location & Property Type */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="text-[11px] font-bold uppercase tracking-wider text-neutral-400 mb-1.5 block">
                  District / Location
                </label>
                <div className="relative">
                  <select
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    className="w-full bg-[#090D14] border border-white/[0.12] hover:border-[#DFBA73]/50 focus:border-[#DFBA73] text-white text-xs sm:text-sm rounded-xl px-3.5 py-2.5 pr-8 appearance-none focus:outline-none transition-all font-medium cursor-pointer"
                  >
                    {SL_LOCATIONS.map((loc) => (
                      <option key={loc.value} value={loc.value} className="bg-[#090D14] text-white">
                        {loc.label} ({loc.province})
                      </option>
                    ))}
                  </select>
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-neutral-400 text-xs">▼</span>
                </div>
              </div>

              <div>
                <label className="text-[11px] font-bold uppercase tracking-wider text-neutral-400 mb-1.5 block">
                  Asset Classification
                </label>
                <div className="relative">
                  <select
                    value={propertyType}
                    onChange={(e) => setPropertyType(e.target.value)}
                    className="w-full bg-[#090D14] border border-white/[0.12] hover:border-[#DFBA73]/50 focus:border-[#DFBA73] text-white text-xs sm:text-sm rounded-xl px-3.5 py-2.5 pr-8 appearance-none focus:outline-none transition-all font-medium cursor-pointer"
                  >
                    <option value="villa" className="bg-[#090D14] text-white">Luxury Villa</option>
                    <option value="house" className="bg-[#090D14] text-white">Single-Family House</option>
                    <option value="apartment" className="bg-[#090D14] text-white">Apartment / Penthouse</option>
                  </select>
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-neutral-400 text-xs">▼</span>
                </div>
              </div>
            </div>

            {/* Row 2: Floor Area */}
            <div>
              <div className="flex justify-between items-center mb-1.5">
                <label className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">
                  Floor Area: <span className="text-[#DFBA73] font-bold">{area.toLocaleString()} sqft</span>
                </label>
                <span className="text-[10px] text-neutral-400">
                  Weight: {areaWeight ? `~${areaWeight}%` : 'Unavailable'}
                </span>
              </div>
              <input
                type="range"
                min="400"
                max="10000"
                step="50"
                value={area}
                onChange={(e) => setArea(Number(e.target.value))}
                className="w-full h-1.5 bg-neutral-800 rounded-lg appearance-none cursor-pointer accent-[#DFBA73]"
              />
              <div className="flex justify-between text-[10px] text-neutral-500 mt-1">
                <span>400 sqft</span>
                <span>5,000 sqft</span>
                <span>10,000 sqft</span>
              </div>
            </div>

            {/* Row 3: Bedrooms, Bathrooms, House Age (up to 50 years authentic range) */}
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-neutral-400 mb-1.5 block">
                  Beds
                </label>
                <select
                  value={bedrooms}
                  onChange={(e) => setBedrooms(Number(e.target.value))}
                  className="w-full bg-[#090D14] border border-white/[0.12] text-white text-xs sm:text-sm rounded-xl px-3 py-2 font-medium"
                >
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                    <option key={n} value={n} className="bg-[#090D14] text-white">{n} Beds</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-neutral-400 mb-1.5 block">
                  Baths
                </label>
                <select
                  value={bathrooms}
                  onChange={(e) => setBathrooms(Number(e.target.value))}
                  className="w-full bg-[#090D14] border border-white/[0.12] text-white text-xs sm:text-sm rounded-xl px-3 py-2 font-medium"
                >
                  {[1, 2, 3, 4, 5, 6].map((n) => (
                    <option key={n} value={n} className="bg-[#090D14] text-white">{n} Baths</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-neutral-400 mb-1.5 block">
                  House Age
                </label>
                <select
                  value={houseAge}
                  onChange={(e) => setHouseAge(Number(e.target.value))}
                  className="w-full bg-[#090D14] border border-white/[0.12] text-white text-xs sm:text-sm rounded-xl px-3 py-2 font-medium"
                >
                  <option value={0} className="bg-[#090D14] text-white">Brand New (0 Yr)</option>
                  <option value={5} className="bg-[#090D14] text-white">5 Years</option>
                  <option value={10} className="bg-[#090D14] text-white">10 Years</option>
                  <option value={20} className="bg-[#090D14] text-white">20 Years</option>
                  <option value={30} className="bg-[#090D14] text-white">30 Years</option>
                  <option value={40} className="bg-[#090D14] text-white">40 Years</option>
                  <option value={50} className="bg-[#090D14] text-white">50 Years (Max)</option>
                </select>
              </div>
            </div>

            {/* Live Model Feature Importance Weights */}
            <div className="pt-2">
              <span className="text-[10px] uppercase font-bold tracking-wider text-neutral-400 block mb-2">
                ML Feature Weights ({prediction?.algorithm || 'Unavailable'})
              </span>
              <div className="grid grid-cols-4 gap-2 text-center text-[10px]">
                <div className="p-2 rounded-lg bg-white/[0.03] border border-white/[0.06]">
                  <p className="text-neutral-400">Area</p>
                  <p className="font-bold text-[#DFBA73] mt-0.5">{areaWeight ? `${areaWeight}%` : 'Unavailable'}</p>
                </div>
                <div className="p-2 rounded-lg bg-white/[0.03] border border-white/[0.06]">
                  <p className="text-neutral-400">Bathrooms</p>
                  <p className="font-bold text-white mt-0.5">{bathWeight ? `${bathWeight}%` : 'Unavailable'}</p>
                </div>
                <div className="p-2 rounded-lg bg-white/[0.03] border border-white/[0.06]">
                  <p className="text-neutral-400">House Age</p>
                  <p className="font-bold text-white mt-0.5">{ageWeight ? `${ageWeight}%` : 'Unavailable'}</p>
                </div>
                <div className="p-2 rounded-lg bg-white/[0.03] border border-white/[0.06]">
                  <p className="text-neutral-400">District Rate</p>
                  <p className="font-bold text-white mt-0.5">{distWeight ? `${distWeight}%` : 'Unavailable'}</p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: AI Valuation Output */}
        <div className="lg:col-span-5 luxury-glass-card p-6 sm:p-8 rounded-2xl md:rounded-3xl border border-[#DFBA73]/30 bg-gradient-to-b from-[#121722]/90 to-[#0A0D14]/95 shadow-2xl relative overflow-hidden">
          {/* Subtle Ambient Gold Glow in corner */}
          <div className="absolute top-0 right-0 w-44 h-44 bg-[#DFBA73]/10 rounded-full blur-3xl pointer-events-none" />

          {/* Card Top Pill */}
          <div className="flex items-center justify-between mb-4">
            <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-[#DFBA73] flex items-center gap-1.5">
              <Sparkles size={12} />
              Real ML Output
            </span>
            <div className="flex items-center gap-2">
              {loading && <RefreshCw size={12} className="animate-spin text-[#DFBA73]" />}
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[#DFBA73]/15 text-[#DFBA73] border border-[#DFBA73]/30">
                {prediction?.modelVersion || 'Unavailable'}
              </span>
            </div>
          </div>

          {/* Primary Predicted Value */}
          <div className="mb-6">
            <p className="text-xs text-neutral-400 mb-1 font-medium">Automated ML Market Estimate</p>
            {error && !predictedValue ? (
              <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-200 space-y-2">
                <p>{error}</p>
                <button
                  type="button"
                  onClick={fetchRealPrediction}
                  className="text-[#DFBA73] underline font-semibold"
                >
                  Retry estimate
                </button>
              </div>
            ) : loading && !predictedValue ? (
              <div className="h-12 w-48 bg-white/[0.05] rounded-xl animate-pulse my-2" />
            ) : predictedValue ? (
              <>
                <h4 className="text-3xl sm:text-4xl md:text-5xl font-bold text-white tracking-tight">
                  <span className="text-[#DFBA73] font-serif">Rs. </span>
                  {(predictedValue / 1000000).toFixed(2)}
                  <span className="text-lg sm:text-xl font-normal text-neutral-400 ml-1">Million</span>
                </h4>
                <p className="text-xs text-[#DFBA73]/90 mt-1 font-semibold">
                  ≈ Rs. {Math.round(predictedValue).toLocaleString()} LKR
                </p>
                {prediction?.lowDataWarning && (
                  <p className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-2.5 py-1.5 mt-2">
                    Limited training data for {location}
                    {prediction.districtSampleCount != null
                      ? ` (${prediction.districtSampleCount} samples)`
                      : ''}
                    . Verify with local comparables.
                  </p>
                )}
              </>
            ) : (
              <div className="p-4 rounded-xl bg-white/[0.03] border border-white/[0.06] text-xs text-neutral-400">
                Connecting to ML Service (Sri Lanka housing listings dataset)...
              </div>
            )}
          </div>

          {/* Empirical Uncertainty Range or Honest Unavailable State */}
          {predictedValue && (
            <div className="p-4 rounded-xl bg-black/40 border border-white/[0.08] mb-6 space-y-2">
              {hasInterval && interval ? (
                <>
                  <div className="flex justify-between text-xs gap-2">
                    <span className="text-neutral-400">Estimated {intervalLevelPct}% Empirical Range</span>
                    <span className="text-white font-medium text-right">
                      Rs. {(interval.low / 1000000).toFixed(2)}M – {(interval.high / 1000000).toFixed(2)}M
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-neutral-800 overflow-hidden relative">
                    <div className="h-full bg-gradient-to-r from-[#C5A880] via-[#DFBA73] to-[#F5E6C8] rounded-full w-4/5 mx-auto" />
                  </div>
                  <p className="text-[10px] text-neutral-400 pt-0.5">
                    Method: {interval.method}
                    {interval.empiricalCoverage != null
                      ? ` · Empirical coverage: ${(interval.empiricalCoverage * 100).toFixed(1)}%`
                      : ''}
                  </p>
                </>
              ) : (
                <div className="text-xs text-neutral-400">
                  <span className="font-semibold text-neutral-200 block mb-0.5">
                    Uncertainty range unavailable for this estimate
                  </span>
                  <span className="text-[10px] text-neutral-500">
                    Automated estimate only — no calibrated interval returned by the model.
                  </span>
                </div>
              )}
            </div>
          )}

          {/* District Metric Breakdown */}
          <div className="grid grid-cols-2 gap-3 mb-6 text-xs">
            <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.06]">
              <span className="text-neutral-400 text-[11px] block">Model Rate / Sqft</span>
              <span className="font-bold text-white text-sm sm:text-base mt-0.5 block">
                {pricePerSqft ? `Rs. ${pricePerSqft.toLocaleString()}` : 'Unavailable'}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.06]">
              <span className="text-neutral-400 text-[11px] block">Model Holdout R²</span>
              <span className="font-bold text-[#DFBA73] text-sm sm:text-base mt-0.5 block">
                {typeof prediction?.modelMetrics?.r2 === 'number' &&
                Number.isFinite(prediction.modelMetrics.r2)
                  ? prediction.modelMetrics.r2.toFixed(4)
                  : 'See live metrics'}
              </span>
            </div>
          </div>

          {/* Action CTA */}
          <button
            type="button"
            onClick={handleLaunchEngine}
            className="w-full btn-luxury-gold py-3.5 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 shadow-btn-gold"
          >
            <span>Open Full Estimate & PDF Summary</span>
            <ArrowRight size={15} />
          </button>
        </div>
      </div>
    </section>
  );
}
