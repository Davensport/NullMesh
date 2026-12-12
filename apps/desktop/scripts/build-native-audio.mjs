import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const outDir = path.join(desktopRoot, 'dist-electron');

fs.mkdirSync(outDir, { recursive: true });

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

const src = path.join(desktopRoot, 'electron', 'native', 'wasapi-loopback.cs');
const outExe = path.join(outDir, 'wasapi-loopback.exe');

// Skip recompiling if wasapi-loopback.exe already exists and is newer than source
if (fs.existsSync(outExe)) {
  const srcMtime = fs.statSync(src).mtimeMs;
  const exeMtime = fs.statSync(outExe).mtimeMs;
  if (exeMtime >= srcMtime) {
    process.exit(0);
  }
}

execFileSync(
  csc,
  ['/nologo', '/optimize+', '/platform:x64', '/target:exe', `/out:${outExe}`, src],
  { stdio: 'inherit', windowsHide: true }
);
