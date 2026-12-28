import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import QRCode from 'qrcode';
import { Prediction } from '../types';

/**
 * Generate an Automated ML Valuation Estimate Summary PDF
 * with a scannable QR reference link.
 * ESTIMATE ONLY — NOT A STATUTORY OR CERTIFIED BANK APPRAISAL.
 */
export async function generateValuationPDF(prediction: Prediction): Promise<void> {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const {
    predictedPrice,
    pricePerSqft,
    modelVersion,
    algorithm,
    datasetVersion,
    inputFeatures,
    featureImportance,
    predictionInterval,
    lowDataWarning,
    districtSampleCount,
    modelMetrics,
    createdAt,
  } = prediction;

  // Honest empirical prediction interval from backend (never fabricate MAE * 1.96)
  const hasInterval =
    predictionInterval != null &&
    Number.isFinite(predictionInterval.low) &&
    Number.isFinite(predictionInterval.high);
  const intervalLevelPct = hasInterval
    ? Math.round((predictionInterval.level ?? 0.9) * 100)
    : null;
  const lowRange = hasInterval ? Math.max(0, Math.round(predictionInterval.low)) : null;
  const highRange = hasInterval ? Math.round(predictionInterval.high) : null;

  // Document Reference Identification
  const certId = prediction._id
    ? `RIQ-${prediction._id.slice(-8).toUpperCase()}`
    : `RIQ-${Math.random().toString(36).substring(2, 10).toUpperCase()}`;

  // Non-cryptographic deterministic reference checksum (NOT SHA-256)
  const checksumSeed = `${certId}-${inputFeatures.location}-${Math.round(predictedPrice)}-${inputFeatures.area}`;
  let hashNum = 0;
  for (let i = 0; i < checksumSeed.length; i++) {
    hashNum = ((hashNum << 5) - hashNum) + checksumSeed.charCodeAt(i);
    hashNum |= 0;
  }
  const refChecksum = `REF-${Math.abs(hashNum).toString(16).toUpperCase().padStart(8, '0')}E9B4`;

  // Online Verification Portal URL for QR Code
  const baseUrl = typeof window !== 'undefined' && window.location.origin
    ? window.location.origin
    : 'https://realestateiq.vercel.app';

  const issueDateStr = new Date(createdAt || Date.now()).toISOString().split('T')[0];
  const verifyUrl = `${baseUrl}/verify/certificate?id=${certId}&loc=${encodeURIComponent(inputFeatures.location)}&val=${Math.round(predictedPrice)}&area=${inputFeatures.area}&beds=${inputFeatures.bedrooms}&baths=${inputFeatures.bathrooms}&date=${encodeURIComponent(issueDateStr)}`;

  // Generate real scannable QR Code Data URL
  let qrDataUrl = '';
  try {
    qrDataUrl = await QRCode.toDataURL(verifyUrl, {
      width: 250,
      margin: 1,
      color: {
        dark: '#123B2A', // Forest green
        light: '#FFFFFF',
      },
    });
  } catch (err) {
    console.error('QR code generation error:', err);
  }

  // ── Header Banner: Deep Forest Green (#123B2A) ───────────────────────────
  doc.setFillColor(18, 59, 42); // Deep Forest Green
  doc.rect(0, 0, 210, 32, 'F');

  // Luxury Gold Accent line under header
  doc.setFillColor(201, 162, 39); // Luxury Gold
  doc.rect(0, 31, 210, 1.2, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text('RealEstateIQ', 14, 16);

  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(235, 243, 238);
  doc.text('Automated ML Valuation Estimate Summary — Sri Lanka', 14, 24);

  doc.setFontSize(7.5);
  doc.setTextColor(250, 244, 220);
  doc.text(`Issued: ${new Date(createdAt || Date.now()).toLocaleDateString()}`, 145, 16);
  doc.text(`Reference ID: ${certId}`, 145, 24);

  // ── Key Valuation Card: Warm Ivory (#F7F5F0) ─────────────────────────────
  doc.setDrawColor(220, 214, 203);
  doc.setFillColor(247, 245, 240);
  doc.roundedRect(14, 36, 182, 32, 2.5, 2.5, 'FD');

  doc.setTextColor(113, 128, 120);
  doc.setFontSize(7.5);
  doc.setFont('helvetica', 'bold');
  doc.text('AUTOMATED ML MARKET ESTIMATE', 20, 44);

  doc.setTextColor(18, 59, 42);
  doc.setFontSize(20);
  doc.setFont('helvetica', 'bold');
  doc.text(`Rs. ${Math.round(predictedPrice).toLocaleString()}`, 20, 53);

  doc.setFontSize(8);
  doc.setTextColor(113, 128, 120);
  doc.setFont('helvetica', 'normal');
  doc.text(
    `Price per sqft: Rs. ${pricePerSqft ? Math.round(pricePerSqft).toLocaleString() : 'N/A'}`,
    20,
    61
  );

  // Empirical uncertainty range box (no fabricated ±6% / MAE * 1.96)
  doc.setFillColor(235, 244, 238);
  doc.roundedRect(112, 40, 78, 24, 2, 2, 'F');

  doc.setTextColor(47, 107, 79);
  doc.setFontSize(7);
  doc.setFont('helvetica', 'bold');
  if (hasInterval && lowRange !== null && highRange !== null) {
    doc.text(`ESTIMATED ${intervalLevelPct}% EMPIRICAL RANGE`, 116, 46);

    doc.setFontSize(9.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(23, 35, 28);
    doc.text(`Rs. ${lowRange.toLocaleString()} - Rs. ${highRange.toLocaleString()}`, 116, 53);

    doc.setFontSize(6.2);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(113, 128, 120);
    const covNote =
      predictionInterval?.empiricalCoverage != null
        ? ` | Cov: ${(predictionInterval.empiricalCoverage * 100).toFixed(1)}%`
        : '';
    doc.text(
      doc.splitTextToSize(`Method: ${predictionInterval?.method || 'Empirical'}${covNote}`, 70),
      116,
      58.5
    );
  } else {
    doc.text('UNCERTAINTY RANGE', 116, 46);

    doc.setFontSize(9);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(23, 35, 28);
    doc.text('Unavailable — estimate only', 116, 53);

    doc.setFontSize(6.2);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(113, 128, 120);
    doc.text('No calibrated interval returned by model', 116, 59);
  }

  // ── Property Specifications Table ─────────────────────────────────────────
  doc.setTextColor(23, 35, 28);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'bold');
  doc.text('Property Specifications & Characteristics', 14, 74);

  autoTable(doc, {
    startY: 77,
    head: [['Feature', 'Input Value', 'Role in Estimate']],
    body: [
      ['Location (District / City)', inputFeatures.location, 'Location market input'],
      ['Total Floor Area', `${inputFeatures.area.toLocaleString()} sqft`, 'Property size input'],
      ['Bedrooms', `${inputFeatures.bedrooms} Bedrooms`, 'Room count input'],
      ['Bathrooms', `${inputFeatures.bathrooms} Bathrooms`, 'Room count input'],
      ['House Age', `${inputFeatures.house_age} Years`, 'Property age input'],
      ['Parking Spaces', `${inputFeatures.parking} Spaces`, 'Amenity count input'],
    ],
    theme: 'striped',
    headStyles: { fillColor: [18, 59, 42], textColor: [255, 255, 255], fontStyle: 'bold' },
    styles: { fontSize: 7.5, cellPadding: 1.8 },
    margin: { left: 14, right: 14 },
  });

  // ── Feature Importance Table ──────────────────────────────────────────────
  const finalY1 = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY || 128;

  doc.setTextColor(23, 35, 28);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'bold');
  doc.text('Valuation Attribution & Factor Weights', 14, finalY1 + 6);

  const importanceEntries = Object.entries(featureImportance || {}).sort(([, a], [, b]) => b - a);
  const importanceBody =
    importanceEntries.length > 0
      ? importanceEntries.map(([feat, val]) => [
          feat.replace('location_', 'Location: ').replace('_', ' '),
          `${(val * 100).toFixed(2)}%`,
          val > 0.1 ? 'High Impact' : val > 0.03 ? 'Moderate Impact' : 'Low Impact',
        ])
      : [['No feature weights returned', '—', '—']];

  autoTable(doc, {
    startY: finalY1 + 9,
    head: [['Factor / Attribute', 'Relative Weight (%)', 'Impact Level']],
    body: importanceBody,
    theme: 'grid',
    headStyles: { fillColor: [47, 107, 79], textColor: [255, 255, 255], fontStyle: 'bold' },
    styles: { fontSize: 7, cellPadding: 1.6 },
    margin: { left: 14, right: 14 },
  });

  // ── Model Calibration & Audit Box ─────────────────────────────────────────
  const finalY2 = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY || 178;

  doc.setFillColor(247, 245, 240);
  doc.roundedRect(14, finalY2 + 5, 182, 17, 2, 2, 'F');

  doc.setFontSize(7.5);
  doc.setTextColor(18, 59, 42);
  const r2Text = modelMetrics?.r2 != null ? Number(modelMetrics.r2).toFixed(4) : null;
  const maeText = modelMetrics?.mae != null ? `Rs. ${Math.round(modelMetrics.mae).toLocaleString()}` : null;
  const metricsLine =
    r2Text || maeText
      ? `Metrics: ${r2Text ? `R² ${r2Text}` : ''}${r2Text && maeText ? ' | ' : ''}${maeText ? `MAE ${maeText}` : ''}`
      : 'Metrics: See live /model-info';
  const coverageLine = lowDataWarning
    ? `Data Note: Low sample count${districtSampleCount != null ? ` (${districtSampleCount})` : ''}`
    : 'Source: Sri Lanka housing listings dataset';

  doc.setFont('helvetica', 'bold');
  doc.text('MODEL METADATA & DATA NOTES', 18, finalY2 + 10);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(23, 35, 28);
  doc.text(`Algorithm: ${algorithm || 'Unavailable'}`, 18, finalY2 + 15, { maxWidth: 60 });
  doc.text(`Model Version: ${modelVersion || 'Unavailable'}`, 18, finalY2 + 19, { maxWidth: 60 });
  doc.text(metricsLine, 82, finalY2 + 15, { maxWidth: 59 });
  doc.text(coverageLine, 82, finalY2 + 19, { maxWidth: 59 });
  doc.text(`Dataset: ${datasetVersion || 'Unavailable'}`, 145, finalY2 + 15, { maxWidth: 47 });
  doc.text(`Report Date: ${issueDateStr}`, 145, finalY2 + 19, { maxWidth: 47 });

  // ── Official QR Code Verification Seal 📄 (SCAN TO VERIFY) ────────────────
  const qrSectionY = finalY2 + 25;

  doc.setDrawColor(18, 59, 42);
  doc.setFillColor(252, 253, 252);
  doc.roundedRect(14, qrSectionY, 182, 28, 2, 2, 'FD');

  // Embed QR Code Image
  if (qrDataUrl) {
    doc.addImage(qrDataUrl, 'PNG', 18, qrSectionY + 2.5, 23, 23);
  }

  // QR Code Verification Details
  doc.setTextColor(18, 59, 42);
  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'bold');
  doc.text('ESTIMATE REFERENCE & QR LINK (SCAN WITH CAMERA)', 45, qrSectionY + 8);

  doc.setFontSize(7);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(70, 85, 78);
  doc.text(
    'Scan this QR code to open the estimate summary reference link on RealEstateIQ.',
    45,
    qrSectionY + 13
  );

  doc.setFont('helvetica', 'bold');
  doc.text(`Estimate Reference ID:`, 45, qrSectionY + 18);
  doc.setFont('helvetica', 'normal');
  doc.text(certId, 80, qrSectionY + 18);

  doc.setFont('helvetica', 'bold');
  doc.text(`Ref Checksum:`, 45, qrSectionY + 23);
  doc.setFont('helvetica', 'normal');
  doc.text(refChecksum, 80, qrSectionY + 23);

  // Right-side Honest Status Badge
  doc.setFillColor(18, 59, 42);
  doc.roundedRect(145, qrSectionY + 7, 46, 14, 1.5, 1.5, 'F');
  doc.setTextColor(250, 244, 220);
  doc.setFontSize(7);
  doc.setFont('helvetica', 'bold');
  doc.text('ESTIMATE ONLY', 157, qrSectionY + 12.5);
  doc.setFontSize(5.2);
  doc.setFont('helvetica', 'normal');
  doc.text('NOT A STATUTORY APPRAISAL', 150.5, qrSectionY + 17.5);

  // ── Footer / Legal Disclaimer ─────────────────────────────────────────────
  doc.setFontSize(6.5);
  doc.setTextColor(120, 135, 128);
  const disclaimer =
    'DISCLAIMER: Automated ML Valuation Estimate Summary generated by RealEstateIQ from a Sri Lanka housing listings dataset. ' +
    'ESTIMATE ONLY — NOT A STATUTORY OR CERTIFIED BANK APPRAISAL. Model accuracy varies by district and available data. ' +
    'Reference link: ' + baseUrl + '/verify/certificate';
  doc.text(doc.splitTextToSize(disclaimer, 182), 14, 284);

  // Save PDF
  const filename = `RealEstateIQ_Estimate_${inputFeatures.location}_${Math.round(predictedPrice)}.pdf`;
  doc.save(filename);
}
