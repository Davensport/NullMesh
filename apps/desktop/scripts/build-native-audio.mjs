import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const outDir = path.join(desktopRoot, 'dist-electron');

fs.mkdirSync(outDir, { recursive: true });

try {
  const pkg = JSON.parse(fs.readFileSync(path.join(desktopRoot, 'package.json'), 'utf8'));
  if (typeof pkg.version === 'string' && pkg.version.trim()) {
    fs.writeFileSync(path.join(outDir, '.built-version'), `${pkg.version.trim()}\n`, 'utf8');
  }
} catch {
  // ignore version stamp failure
}

if (process.platform !== 'win32') {
  // Arch Linux / CachyOS uses native pw-cat / parec directly at runtime
  process.exit(0);
}

const cscCandidates = [
  'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
  'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
];

const csc = cscCandidates.find((p) => fs.existsSync(p));
if (!csc) {
  throw new Error(
    'Unable to locate .NET Framework csc.exe to build Windows WASAPI loopback helper.'
  );
}

function compileWinHelper(cscPath, srcPath, outExePath) {
  // Skip recompiling if the output executable already exists and is newer than source
  if (fs.existsSync(outExePath)) {
    const srcMtime = fs.statSync(srcPath).mtimeMs;
    const exeMtime = fs.statSync(outExePath).mtimeMs;
    if (exeMtime >= srcMtime) {
      return;
    }
  }

  execFileSync(
    cscPath,
    ['/nologo', '/optimize+', '/platform:x64', '/target:exe', `/out:${outExePath}`, srcPath],
    { stdio: 'inherit', windowsHide: true }
  );
}

compileWinHelper(
  csc,
  path.join(desktopRoot, 'electron', 'native', 'wasapi-loopback.cs'),
  path.join(outDir, 'wasapi-loopback.exe')
);
compileWinHelper(
  csc,
  path.join(desktopRoot, 'electron', 'native', 'key-hold-monitor.cs'),
  path.join(outDir, 'key-hold-monitor.exe')
);
