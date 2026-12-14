import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const mode = args[0];

function readGitFile(sha, relPath) {
  try {
    return execFileSync('git', ['show', `${sha}:${relPath}`], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

function extractDepsSnapshot(jsonText) {
  if (!jsonText) return null;
  try {
    const parsed = JSON.parse(jsonText);
    return JSON.stringify({
      dependencies: parsed.dependencies ?? {},
      devDependencies: parsed.devDependencies ?? {},
      optionalDependencies: parsed.optionalDependencies ?? {},
      peerDependencies: parsed.peerDependencies ?? {},
    });
  } catch {
    return null;
  }
}

if (mode === '--check-built') {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(rootDir, 'apps', 'desktop', 'package.json'), 'utf8')
    );
    const stampPath = path.join(rootDir, 'apps', 'desktop', 'dist-electron', '.built-version');
    if (!fs.existsSync(stampPath)) {
      process.exit(1);
    }
    const builtVersion = fs.readFileSync(stampPath, 'utf8').trim();
    const wantVersion = typeof pkg.version === 'string' ? pkg.version.trim() : '';
    process.exit(wantVersion && builtVersion === wantVersion ? 0 : 1);
  } catch {
    process.exit(1);
  }
}

if (mode === '--deps-changed') {
  const beforeSha = args[1] ?? '';
  const afterSha = args[2] ?? '';
  if (!beforeSha || !afterSha || beforeSha === afterSha) {
    process.exit(0);
  }
  const pkgPaths = [
    'package.json',
    'apps/desktop/package.json',
    'packages/core/package.json',
    'packages/signaling/package.json',
  ];
  for (const rel of pkgPaths) {
    const beforeDeps = extractDepsSnapshot(readGitFile(beforeSha, rel));
    const afterDeps = extractDepsSnapshot(readGitFile(afterSha, rel));
    if (beforeDeps !== afterDeps) {
      process.exit(1);
    }
  }
  process.exit(0);
}

process.exit(0);
