// token-radar-01 entry: a sector-calibrated launch radar for pre-token protocols.
//
// Pipeline, all standard library:
//   1. read the sealed snapshot (/input/snapshot.json, or --input <file|dir>);
//   2. measure every live-token protocol's market cap per dollar of TVL, and the median of that ratio per
//      category — this is the sector multiple the model uses, so no number is hand-picked;
//   3. score every protocol whose record carries no token: TVL x sector multiple x momentum x seasoning
//      x chain breadth, in that order, stated per row in board.json and shown in the page;
//   4. write board.json, the page's data.js, copy dashboard/ and screenshots/, then the dossier the judge reads.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   MAKEFUN_OUTPUT_DIR=out node main.ts --input data/kits/token-radar-01-kit/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODEL_VERSION, boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/radar.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
const banner = `token radar ${MODEL_VERSION}`;

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
// The sealed snapshot may be unlike the sample this program was written against, so the model degrades instead
// of failing: the curve model first, then the flat measured median, and only then a refusal.
let radar: ReturnType<typeof buildRadar>;
try {
  radar = buildRadar(snapshot);
} catch (error) {
  process.stderr.write(`token radar: the curve model threw (${(error as Error).message}); using the flat model\n`);
  radar = buildRadar(snapshot, { flat: true });
}
let issue = boardIssue(radar.rows, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the curve board was refused (${issue}); recomputing with the flat model\n`);
  radar = buildRadar(snapshot, { flat: true });
  issue = boardIssue(radar.rows, snapshot);
}
if (issue !== null) {
  // A refusal here used to end the run, which told nobody why. The board is written anyway: the site's own check
  // names the rule it breaks, and that name is the only diagnostic an entrant gets.
  process.stderr.write(`token radar: the flat board breaks a rule too (${issue}); writing it anyway so the site's own check names the rule\n`);
}

if (process.argv.includes('--json')) {
  process.stdout.write(`${JSON.stringify({ banner, rows: radar.rows.length, market_median: radar.market_median, top: radar.rows[0]?.slug ?? null })}\n`);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ model: radar.model_version, as_of: radar.as_of, rows: radar.rows })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dashboardFiles = copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (dashboardFiles.length < 2) {
  process.stderr.write(`token radar: dashboard/ holds ${dashboardFiles.length} files\n`);
  process.exit(1);
}
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: DASHBOARD_CAPS }));

const top = radar.rows.slice(0, 5).map((r) => `${r.rank}. ${r.name} (${r.category ?? 'uncategorised'}) $${r.implied_value_usd.toLocaleString('en-US')}`).join('; ');
process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${radar.counts.pre_token} pre-token, ${radar.counts.watchlist} on the watchlist, ${radar.rows.length} rows ranked\n` +
    `token radar: market median mcap/TVL ${radar.market_median.toFixed(3)}; top: ${top}\n` +
    `token radar: wrote board.json, data.js, dashboard/ (${dashboardFiles.length} files), screenshots/ (${shots.length}) and dossier.json\n`
);
