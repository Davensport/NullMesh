import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = process.env.NULLMESH_ROOT
  ? path.resolve(process.env.NULLMESH_ROOT)
  : path.resolve(__dirname, '..');

const electronCandidates = [
  path.join(rootDir, 'node_modules', 'electron'),
  path.join(rootDir, 'apps', 'desktop', 'node_modules', 'electron'),
];

const electronDir = electronCandidates.find((dir) =>
  fs.existsSync(path.join(dir, 'package.json'))
);

if (!electronDir) {
  console.error('[NullMesh] ERROR: node_modules/electron/package.json not found. Run npm install first.');
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(path.join(electronDir, 'package.json'), 'utf8'));
const version = String(pkg.version ?? '').replace(/^v/, '');
if (!version) {
  console.error('[NullMesh] ERROR: Could not determine Electron version.');
  process.exit(1);
}

function getPlatformBin() {
  switch (process.platform) {
    case 'win32':
      return 'electron.exe';
    case 'linux':
      return 'electron';
    case 'darwin':
      return 'Electron.app/Contents/MacOS/Electron';
    default:
      throw new Error(`Unsupported platform: ${process.platform}`);
  }
}

const platformBin = getPlatformBin();
const distDir = path.join(electronDir, 'dist');
const pathTxtFile = path.join(electronDir, 'path.txt');

function isElectronReady() {
  try {
    const installedVer = fs
      .readFileSync(path.join(distDir, 'version'), 'utf8')
      .replace(/^v/, '')
      .trim();
    if (installedVer !== version) return false;
    const recordedPath = fs.readFileSync(pathTxtFile, 'utf8').trim();
    if (recordedPath !== platformBin) return false;
    return fs.existsSync(path.join(distDir, platformBin));
  } catch {
    return false;
  }
}

if (isElectronReady()) {
  process.exit(0);
}

const zipName = `electron-v${version}-${process.platform}-${process.arch}.zip`;
let expectedSha256 = null;
const checksumsPath = path.join(electronDir, 'checksums.json');
if (fs.existsSync(checksumsPath)) {
  const checksums = JSON.parse(fs.readFileSync(checksumsPath, 'utf8'));
  if (typeof checksums[zipName] === 'string') {
    expectedSha256 = checksums[zipName].toLowerCase();
  }
}

const mirrorBase =
  process.env.ELECTRON_MIRROR?.replace(/\/+$/, '') ||
  'https://github.com/electron/electron/releases/download';
const downloadUrl =
  process.env.ELECTRON_MIRROR
    ? `${mirrorBase}/v${version}/${zipName}`
    : `${mirrorBase}/v${version}/${zipName}`;

const tempZip = path.join(os.tmpdir(), `nullmesh-${zipName}-${process.pid}.zip`);

async function downloadWithSha256(url, destPath) {
  console.log(`[NullMesh] Downloading ${zipName}...`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} ${res.statusText} fetching ${url}`);
  }

  const totalBytes = Number(res.headers.get('content-length') || 0);
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(destPath);
  let received = 0;
  let lastLoggedPct = -10;

  await new Promise((resolve, reject) => {
    const reader = Readable.fromWeb(res.body);
    reader.on('data', (chunk) => {
      hash.update(chunk);
      received += chunk.length;
      if (totalBytes > 0) {
        const pct = Math.floor((received / totalBytes) * 100);
        if (pct >= lastLoggedPct + 20) {
          lastLoggedPct = pct;
          console.log(`[NullMesh] Download progress: ${pct}%`);
        }
      }
    });
    reader.on('error', reject);
    out.on('error', reject);
    out.on('finish', resolve);
    reader.pipe(out);
  });

  return hash.digest('hex').toLowerCase();
}

function extractArchive(zipPath, targetDir) {
  if (process.platform === 'win32') {
    try {
      execFileSync('tar.exe', ['-xf', zipPath, '-C', targetDir], {
        stdio: 'inherit',
        windowsHide: true,
      });
      return;
    } catch {
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          'Expand-Archive -LiteralPath $env:NM_ZIP -DestinationPath $env:NM_DEST -Force',
        ],
        {
          stdio: 'inherit',
          windowsHide: true,
          env: { ...process.env, NM_ZIP: zipPath, NM_DEST: targetDir },
        }
      );
      return;
    }
  }

  const candidates = [
    ['unzip', ['-q', '-o', zipPath, '-d', targetDir]],
    ['bsdtar', ['-xf', zipPath, '-C', targetDir]],
    ['python3', ['-m', 'zipfile', '-e', zipPath, targetDir]],
  ];

  let lastErr = null;
  for (const [cmd, args] of candidates) {
    try {
      execFileSync(cmd, args, { stdio: 'inherit' });
      return;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error('No archive extractor available (unzip, bsdtar, python3)');
}

try {
  const actualSha256 = await downloadWithSha256(downloadUrl, tempZip);
  if (expectedSha256 && actualSha256 !== expectedSha256) {
    throw new Error(
      `SHA-256 checksum mismatch for ${zipName}: expected ${expectedSha256}, got ${actualSha256}`
    );
  }

  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });

  console.log('[NullMesh] Extracting Electron runtime...');
  extractArchive(tempZip, distDir);

  const srcDts = path.join(distDir, 'electron.d.ts');
  const dstDts = path.join(electronDir, 'electron.d.ts');
  if (fs.existsSync(srcDts)) {
    fs.renameSync(srcDts, dstDts);
  }

  fs.writeFileSync(pathTxtFile, platformBin, 'utf8');

  if (!isElectronReady()) {
    throw new Error(`Electron binary verification failed under ${distDir}`);
  }
  console.log(`[NullMesh] Electron v${version} runtime verified.`);
} finally {
  fs.rmSync(tempZip, { force: true });
}
