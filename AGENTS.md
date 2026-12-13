# NullMesh Workspace Rules

## Mandatory Auto-Versioning & Auto-Commit Policy

For **every** code change in `D:\NullMesh`, you **MUST** automatically follow the release workflow defined in `VERSION.md` before completing your turn:

1. **Bump the version** across all 5 locations (and update `VERSION.md`):
   - `package.json`
   - `apps/desktop/package.json`
   - `packages/core/package.json`
   - `packages/signaling/package.json`
   - `apps/desktop/src/webrtc/peerMesh.ts` (`__NULLMESH_VERSION__` fallback literal)
2. **Verify** by running `npm.cmd run typecheck`, `npm.cmd run build`, and `npm.cmd test`.
3. **Automatically commit** all changes to git (`git -C D:\NullMesh add -A` then `git commit -m "<type>: <summary> (vX.Y.Z)"`).
   - If `git` is not on `PATH`, resolve GitHub Desktop's bundled `git.exe` at `$env:LOCALAPPDATA\GitHubDesktop\app-*\resources\app\git\cmd\git.exe` (or `C:\Program Files\Git\cmd\git.exe`).
   - Never leave changes uncommitted at the end of a task. Do not push to `origin` unless explicitly asked.
