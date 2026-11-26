#!/usr/bin/env node
/**
 * CI / pre-commit guard: fails if restricted source material is tracked by git
 * (spec §3, §12: FM+336.pdf, workbook, serials, supplier prices, unapproved images).
 */
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const files = execSync('git ls-files --cached --others --exclude-standard', { encoding: 'utf8' }).split('\n').filter(Boolean);
const problems = [];
const BAD_PATH = /\.(pdf|xlsx|xls|csv)$|(^|\/)(gwv-restricted|restricted|source_images)\/|inventory_restricted|image_manifest\.json|contact_sheet\.html|\.data\/|(^|\/)\.env($|\.(?!example$))/i;
const BAD_CONTENT = [/RESTRICTED — pdz_commercial/, /"source_retail_hkd"\s*:\s*\d/, /"serial"\s*:\s*"[^"]+"/, /sk-ant-[a-z0-9-]{10,}/i, /EAA[A-Za-z0-9]{40,}/];

for (const f of files) {
  if (BAD_PATH.test(f)) { problems.push(`restricted path: ${f}`); continue; }
  if (/\.(png|jpe?g|webp|gif)$/i.test(f) && !f.startsWith('public/brand/')) { problems.push(`image file outside public/brand: ${f}`); continue; }
  if (!/\.(ts|tsx|js|mjs|json|md|sql|py|css|yml|yaml|txt)$/.test(f) || f === 'package-lock.json') continue;
  let text = '';
  try { text = readFileSync(f, 'utf8'); } catch { continue; }
  for (const re of BAD_CONTENT) if (re.test(text) && !f.startsWith('scripts/') && !f.startsWith('tests/')) problems.push(`restricted content ${re} in ${f}`);
}

if (problems.length) {
  console.error('Restricted material detected — do not commit:\n  ' + problems.join('\n  '));
  process.exit(1);
}
console.log(`check:restricted OK (${files.length} files scanned)`);
