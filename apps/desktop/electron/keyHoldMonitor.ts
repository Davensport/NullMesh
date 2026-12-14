import { spawn, type ChildProcessByStdio } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import {
  formatWinVkCommand,
  formatX11KeysymCommand,
  parseKeyHoldBinding,
} from './keyHoldCodec.js';

export interface KeyHoldBindResult {
  ok: boolean;
  globalActive: boolean;
}

const LINUX_X11_POLLER_SCRIPT = `
import ctypes, ctypes.util, sys, threading, time

lib_name = ctypes.util.find_library("X11") or "libX11.so.6"
x11 = ctypes.CDLL(lib_name)
x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
x11.XOpenDisplay.restype = ctypes.c_void_p
x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
x11.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
x11.XKeysymToKeycode.restype = ctypes.c_ubyte
x11.XQueryKeymap.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ubyte)]
x11.XQueryKeymap.restype = ctypes.c_int

dpy = x11.XOpenDisplay(None)
if not dpy:
    sys.exit(2)

lock = threading.Lock()
active_groups = []
running = True
binding_changed = False

def parse_groups(payload):
    groups = []
    for grp_tok in payload.split(","):
        grp_tok = grp_tok.strip()
        if not grp_tok:
            continue
        kcs = []
        for sym_tok in grp_tok.split("|"):
            sym_tok = sym_tok.strip()
            if not sym_tok:
                continue
            try:
                ks = int(sym_tok, 16) if sym_tok.startswith("0x") else int(sym_tok, 10)
            except ValueError:
                continue
            kc = int(x11.XKeysymToKeycode(dpy, ks))
            if 0 < kc < 256:
                kcs.append(kc)
        if kcs:
            groups.append(kcs)
    return groups

def reader():
    global active_groups, running, binding_changed
    try:
        for raw in sys.stdin:
            line = raw.strip()
            if not line:
                continue
            upper = line.upper()
            if upper == "QUIT":
                running = False
                break
            if upper == "CLEAR":
                with lock:
                    active_groups = []
                    binding_changed = True
                continue
            if upper.startswith("SET "):
                parsed = parse_groups(line[4:].strip())
                with lock:
                    active_groups = parsed
                    binding_changed = True
    except Exception:
        pass
    running = False

t = threading.Thread(target=reader, daemon=True)
t.start()

keymap = (ctypes.c_ubyte * 32)()
last_down = False
try:
    while running:
        with lock:
            snapshot = active_groups
            changed = binding_changed
            binding_changed = False
        if changed and last_down:
            last_down = False
            print("0", flush=True)
        has_binding = len(snapshot) > 0
        is_down = False
        if has_binding:
            x11.XQueryKeymap(dpy, keymap)
            all_groups = True
            for grp in snapshot:
                if not any((keymap[kc >> 3] & (1 << (kc & 7))) != 0 for kc in grp):
                    all_groups = False
                    break
            is_down = all_groups
        if is_down != last_down:
            last_down = is_down
            print("1" if is_down else "0", flush=True)
        time.sleep(0.015 if has_binding else 0.06)
finally:
    try:
        x11.XCloseDisplay(dpy)
    except Exception:
        pass
`.trim();

export class KeyHoldMonitor {
  private proc: ChildProcessByStdio<Writable, Readable, null> | null = null;
  private procPlatform: 'win32' | 'linux' | null = null;
  private stdoutBuffer = '';
  private activeCommand: string | null = null;
  private currentPressed = false;
  private respawnCount = 0;
  private respawnTimer: NodeJS.Timeout | null = null;
  private linuxDisabled = false;
  private stopping = false;

  constructor(private readonly onStateChange: (pressed: boolean) => void) {}

  private emitPressed(pressed: boolean): void {
    if (this.currentPressed === pressed) return;
    this.currentPressed = pressed;
    this.onStateChange(pressed);
  }

  private clearRespawnTimer(): void {
    if (this.respawnTimer) {
      clearTimeout(this.respawnTimer);
      this.respawnTimer = null;
    }
  }

  private writeCommand(cmd: string): void {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) return;
    try {
      this.proc.stdin.write(`${cmd}\n`);
    } catch {
      // ignore broken pipe
    }
  }

  private detachProcess(sendQuit: boolean): void {
    this.clearRespawnTimer();
    const proc = this.proc;
    this.proc = null;
    this.procPlatform = null;
    this.stdoutBuffer = '';
    if (!proc) return;
    if (sendQuit) {
      try {
        if (proc.stdin && !proc.stdin.destroyed) {
          proc.stdin.write('QUIT\n');
          proc.stdin.end();
        }
      } catch {
        // ignore
      }
    }
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }

  private ensureProcess(platform: 'win32' | 'linux'): boolean {
    if (this.proc && this.procPlatform === platform) {
      return true;
    }
    if (this.proc && this.procPlatform !== platform) {
      this.detachProcess(true);
    }

    let child: ChildProcessByStdio<Writable, Readable, null>;
    if (platform === 'win32') {
      const exePath = path.join(__dirname, 'key-hold-monitor.exe');
      if (!fs.existsSync(exePath)) {
        return false;
      }
      child = spawn(exePath, [], {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } else {
      if (this.linuxDisabled || !process.env.DISPLAY) {
        return false;
      }
      child = spawn('python3', ['-u', '-c', LINUX_X11_POLLER_SCRIPT], {
        stdio: ['pipe', 'pipe', 'ignore'],
      });
    }

    this.proc = child;
    this.procPlatform = platform;
    this.stdoutBuffer = '';

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      this.respawnCount = 0;
      this.stdoutBuffer += chunk;
      let nlIdx = this.stdoutBuffer.indexOf('\n');
      while (nlIdx !== -1) {
        const line = this.stdoutBuffer.slice(0, nlIdx).trim();
        this.stdoutBuffer = this.stdoutBuffer.slice(nlIdx + 1);
        if (line === '1') {
          this.emitPressed(true);
        } else if (line === '0') {
          this.emitPressed(false);
        }
        nlIdx = this.stdoutBuffer.indexOf('\n');
      }
    });

    child.on('error', () => {
      if (this.proc !== child) return;
      this.proc = null;
      this.procPlatform = null;
      this.emitPressed(false);
      if (platform === 'linux') {
        this.linuxDisabled = true;
      }
    });

    child.on('exit', (code) => {
      if (this.proc !== child) return;
      this.proc = null;
      this.procPlatform = null;
      this.emitPressed(false);
      if (this.stopping || !this.activeCommand) {
        return;
      }
      if (platform === 'linux') {
        if (code !== 0) {
          this.linuxDisabled = true;
        }
        return;
      }
      if (this.respawnCount < 3) {
        this.respawnCount += 1;
        this.clearRespawnTimer();
        this.respawnTimer = setTimeout(() => {
          this.respawnTimer = null;
          if (!this.stopping && this.activeCommand && this.ensureProcess('win32')) {
            this.writeCommand(this.activeCommand);
          }
        }, 400);
      }
    });

    return true;
  }

  setBinding(accelerator: string | null): KeyHoldBindResult {
    this.stopping = false;
    this.clearRespawnTimer();
    const clean = typeof accelerator === 'string' ? accelerator.trim() : '';
    if (!clean) {
      this.activeCommand = null;
      this.emitPressed(false);
      this.writeCommand('CLEAR');
      return { ok: true, globalActive: false };
    }

    const parsed = parseKeyHoldBinding(clean);
    if (!parsed) {
      this.activeCommand = null;
      this.emitPressed(false);
      this.writeCommand('CLEAR');
      return { ok: false, globalActive: false };
    }

    if (process.platform === 'win32') {
      const cmd = formatWinVkCommand(parsed);
      this.activeCommand = cmd;
      this.emitPressed(false);
      if (this.ensureProcess('win32')) {
        this.writeCommand(cmd);
        return { ok: true, globalActive: true };
      }
      return { ok: true, globalActive: false };
    }

    if (process.platform === 'linux') {
      const cmd = formatX11KeysymCommand(parsed);
      if (!cmd || !process.env.DISPLAY || this.linuxDisabled) {
        this.activeCommand = null;
        this.emitPressed(false);
        this.writeCommand('CLEAR');
        return { ok: true, globalActive: false };
      }
      this.activeCommand = cmd;
      this.emitPressed(false);
      if (this.ensureProcess('linux')) {
        this.writeCommand(cmd);
        return { ok: true, globalActive: true };
      }
      return { ok: true, globalActive: false };
    }

    this.activeCommand = null;
    this.emitPressed(false);
    return { ok: true, globalActive: false };
  }

  stop(): void {
    this.stopping = true;
    this.activeCommand = null;
    this.emitPressed(false);
    this.detachProcess(true);
  }
}
