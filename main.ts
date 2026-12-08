// TokenScope's entrypoint, radar-3 (Node 22, standard library only).
//
// The program reads the sealed snapshot from /input/snapshot.json (or --input <file|dir>),
// fits the radar-3 model on the snapshot's own live-token protocols (Huber size-curve +
// launch-odds logistic model, both validated held-out twice — see lib/validation.json),
// writes the ranked board to /output/board.json, writes the dashboard's data beside the
// page as /output/data.js, and copies this repository's dashboard/ and screenshots/ to
// /output. Last, it writes /output/dossier.json, the summary the judge reads, with the
// vendored make.fun library.
//
// The grader runs this file twice; both runs must write identical bytes. Nothing here reads
// the clock, the network or a random source: the same snapshot in gives the same bytes out.
// The bootstrap's resamples come from a seeded PRNG (mulberry32, fixed seed), never from
// Math.random.
//
// Run it locally with:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's own caps: the text cap shapes the bytes, the rest refuse. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** --name <value> out of the arguments, or the fallback. */
function flag(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

/** The pixel size of a PNG or JPEG image, read from its header; null when the file is neither. */
function imageSize(bytes: Buffer): { width: number; height: number } | null {
  // PNG: an 8-byte signature, then the IHDR chunk's width and height at bytes 16 and 20.
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  // JPEG: walk the segments until a start-of-frame marker (0xC0-0xCF except 0xC4, 0xC8, 0xCC).
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1]!;
      const size = bytes.readUInt16BE(at + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
      }
      at += 2 + size;
    }
  }
  return null;
}

/** Fail fast with a message on stderr and a non-zero exit. */
function fail(message: string): never {
  process.stderr.write(`tokenscope radar-3: ${message}\n`);
  process.exit(1);
}

const inputArg = flag('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  fail(`no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input`);
}
const out = flag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

// The held-out validation numbers come from the harness that ran before this build
// (validation/harness.mjs); they are data, read at run time, never re-typed here.
const validationPath = join(here, 'lib', 'validation.json');
if (!existsSync(validationPath)) fail(`no validation record at ${validationPath}: run validation/harness.mjs first`);
let validation: unknown;
try {
  validation = JSON.parse(readFileSync(validationPath, 'utf8'));
} catch {
  fail(`lib/validation.json is not JSON`);
}
if (typeof validation !== 'object' || validation === null || !('keptTerms' in validation)) {
  fail('lib/validation.json holds no keptTerms: run validation/harness.mjs first');
}

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot, validation);
const issue = boardIssue(board, snapshot);
if (issue !== null) fail(`the model wrote a board the gate refuses: ${issue}`);
// The accounting must name every protocol of the snapshot, none twice, none missing.
if (radar.accounting_total !== snapshot.protocols.length) {
  fail(`protocol accounting sums to ${radar.accounting_total}, not ${snapshot.protocols.length}`);
}
const unclassified = radar.accounting.find((b) => b.label.startsWith('Unclassified'));
if (unclassified !== undefined && unclassified.count !== 0) {
  fail(`protocol accounting leaves ${unclassified.count} protocols unclassified`);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

/** Copy one directory's regular files into `to`, skipping names that start with a dot. */
function copyTree(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  // Clear the destination first: a previous run's leftover files would otherwise ride
  // along into the dossier and break the two-runs-identical promise. Only entries
  // inside /output are ever cleared; /output itself is never deleted.
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    const st = statSync(path);
    if (st.isDirectory()) {
      for (const sub of copyTree(path, join(to, name))) copied.push(`${name}/${sub}`);
    } else if (st.isFile()) {
      copyFileSync(path, join(to, name));
      copied.push(name);
    }
  }
  return copied;
}

const dashboardFiles = copyTree(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyTree(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  fail(`screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3 or 4, the board, a detail view, a filtered view and the accounting view`);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) fail(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters`);
  // The gate caps each screenshot's bytes and pixels; refuse here, with the reason, rather
  // than handing in a dossier the submission check would reject.
  const bytes = readFileSync(join(here, 'screenshots', name));
  if (bytes.length > SCREENSHOT_CAPS.max_bytes) {
    fail(`screenshots/${name} is ${bytes.length} bytes: the gate caps a screenshot at ${SCREENSHOT_CAPS.max_bytes} bytes`);
  }
  const size = imageSize(bytes);
  if (size === null) fail(`screenshots/${name}: not a PNG or JPEG image`);
  const long = Math.max(size.width, size.height);
  const short = Math.min(size.width, size.height);
  if (long > 1440 || short < 800) {
    fail(`screenshots/${name} is ${size.width}x${size.height}: the gate wants the long side at most 1440 px and the short side at least 800 px`);
  }
}

// The dossier is written last: the scorer rebuilds it from this /output and compares bytes.
const dossierPath = join(out, 'dossier.json');
writeFileSync(
  dossierPath,
  buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }),
);
const dossierBytes = statSync(dossierPath).size;
const dashboardBytes = dashboardFiles.reduce((s, f) => s + statSync(join(here, 'dashboard', f)).size, 0);

process.stdout.write(
  `tokenscope radar-3: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.early_size} early, ${radar.live_size} live shown of ${radar.live_total} with a token)\n` +
    `tokenscope radar-3: value = Huber size-curve only (slope ${radar.value_fit.beta[1]!.toFixed(4)}, intercept ${radar.value_fit.beta[0]!.toFixed(4)} on ${radar.value_fit.n} live rows); odds AUC A ${String((validation as { odds: { A1: number; A2: number } }).odds.A1.toFixed(3))}/${String((validation as { odds: { A1: number; A2: number } }).odds.A2.toFixed(3))}\n` +
    `tokenscope radar-3: verdicts FARM ${radar.verdict_counts.FARM} / WATCH ${radar.verdict_counts.WATCH} / SKIP ${radar.verdict_counts.SKIP}; accounting sums to ${radar.accounting_total}\n` +
    `tokenscope radar-3: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')} (${dashboardFiles.length} files, ${dashboardBytes} bytes of source), ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')} (${dossierBytes} bytes; cap 1,572,864)\n`,
);
