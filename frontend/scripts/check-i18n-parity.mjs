import fs from 'node:fs';
import path from 'node:path';

const filePath = path.resolve(process.cwd(), 'src/utils/translations.ts');
const source = fs.readFileSync(filePath, 'utf8');

function extractLocaleKeys(src, code) {
  const startMarker = `  ${code}: {`;
  const start = src.indexOf(startMarker);
  if (start === -1) throw new Error(`Missing locale block: ${code}`);
  const bodyStart = start + startMarker.length;
  const nextClose = src.indexOf('\n  },', bodyStart);
  const block = src.slice(bodyStart, nextClose === -1 ? src.length : nextClose);
  return [...block.matchAll(/^\s{4}([a-zA-Z0-9_]+)\s*:/gm)].map((m) => m[1]);
}

const en = extractLocaleKeys(source, 'en');
const ta = extractLocaleKeys(source, 'ta');
const si = extractLocaleKeys(source, 'si');

const enSet = new Set(en);
const check = (name, keys) => {
  const keySet = new Set(keys);
  const missing = en.filter((k) => !keySet.has(k));
  const extra = keys.filter((k) => !enSet.has(k));
  if (missing.length || extra.length) {
    console.error(`[FAIL] ${name}: missing=${JSON.stringify(missing)} extra=${JSON.stringify(extra)}`);
    return false;
  }
  console.log(`[PASS] ${name}: ${keys.length} keys match en`);
  return true;
};

const ok = check('ta', ta) & check('si', si);
const forbidden = [/Valuation Certificate/i, /மதிப்பீட்டு சான்றிதழ்/, /තක්සේරු සහතිකය/];
let copyOk = true;
for (const pat of forbidden) {
  if (pat.test(source)) {
    console.error(`[FAIL] Misleading certificate wording detected: ${pat}`);
    copyOk = false;
  }
}
if (copyOk) {
  console.log('[PASS] No misleading valuation certificate wording in translations.ts');
}

process.exit(ok && copyOk ? 0 : 1);
