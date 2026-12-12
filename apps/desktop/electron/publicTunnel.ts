import { spawn, type ChildProcess } from 'node:child_process';

export interface PublicTunnelResult {
  active: boolean;
  wssUrl: string | null;
  provider: string;
  error?: string;
}

const TUNNEL_URL_REGEX = /https:\/\/[a-z0-9.-]+\.(?:lhr\.life|trycloudflare\.com)/i;

/**
 * Manages a hidden, zero-trace temporary HTTPS/WSS tunnel to NullMesh's local
 * RAM-only signaling server so friends anywhere on the internet can join via a
 * single invite link with zero router port forwarding.
 *
 * Prefers `cloudflared` if installed, otherwise uses OS built-in OpenSSH
 * (`localhost.run`) with `UserKnownHostsFile` pointed at NUL / /dev/null.
 */
export class PublicTunnelManager {
  private proc: ChildProcess | null = null;
  private activeWssUrl: string | null = null;
  private activeProvider = 'none';

  getWssUrl(): string | null {
    return this.activeWssUrl;
  }

  async start(port = 8443): Promise<PublicTunnelResult> {
    if (this.proc && this.activeWssUrl) {
      return {
        active: true,
        wssUrl: this.activeWssUrl,
        provider: this.activeProvider,
      };
    }

    this.stop();

    // 1. Try cloudflared quick tunnel if installed
    const cfResult = await this.trySpawnTunnel(
      'cloudflared',
      ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`],
      'cloudflare-quick-tunnel',
      9000
    );
    if (cfResult.active) {
      return cfResult;
    }

    // 2. Fallback to built-in OpenSSH (zero install on Windows 10/11 & Arch Linux)
    const nullHosts = process.platform === 'win32' ? 'NUL' : '/dev/null';
    return this.trySpawnTunnel(
      'ssh',
      [
        '-T',
        '-o',
        'StrictHostKeyChecking=no',
        '-o',
        `UserKnownHostsFile=${nullHosts}`,
        '-o',
        'ServerAliveInterval=20',
        '-o',
        'ExitOnForwardFailure=yes',
        '-R',
        `80:127.0.0.1:${port}`,
        'nokey@localhost.run',
      ],
      'ssh-localhost-run',
      12000
    );
  }

  private trySpawnTunnel(
    cmd: string,
    args: string[],
    provider: string,
    timeoutMs: number
  ): Promise<PublicTunnelResult> {
    return new Promise((resolve) => {
      let settled = false;
      let combinedLog = '';

      const child = spawn(cmd, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      const finish = (res: PublicTunnelResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!res.active) {
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
          if (this.proc === child) {
            this.proc = null;
            this.activeWssUrl = null;
            this.activeProvider = 'none';
          }
        }
        resolve(res);
      };

      const timer = setTimeout(() => {
        finish({
          active: false,
          wssUrl: null,
          provider,
          error: `Timed out waiting for ${provider} URL`,
        });
      }, timeoutMs);

      const handleChunk = (chunk: Buffer) => {
        combinedLog += chunk.toString('utf8');
        const match = TUNNEL_URL_REGEX.exec(combinedLog);
        if (match) {
          const wssUrl = match[0].replace(/^https:/i, 'wss:');
          this.proc = child;
          this.activeWssUrl = wssUrl;
          this.activeProvider = provider;
          finish({
            active: true,
            wssUrl,
            provider,
          });
        }
      };

      child.stdout?.on('data', handleChunk);
      child.stderr?.on('data', handleChunk);

      child.once('error', (err) => {
        finish({
          active: false,
          wssUrl: null,
          provider,
          error: err.message,
        });
      });

      child.once('exit', (code) => {
        if (this.proc === child) {
          this.proc = null;
          this.activeWssUrl = null;
          this.activeProvider = 'none';
        }
        if (!settled) {
          finish({
            active: false,
            wssUrl: null,
            provider,
            error: `${provider} exited (${code ?? -1})`,
          });
        }
      });
    });
  }

  stop(): void {
    const child = this.proc;
    this.proc = null;
    this.activeWssUrl = null;
    this.activeProvider = 'none';
    if (child) {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  }
}
