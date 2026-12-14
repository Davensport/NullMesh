import { spawn, type ChildProcessByStdio } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import {
  formatLinuxEvdevCommand,
  formatWinVkCommand,
  formatX11KeysymCommand,
  parseKeyHoldBinding,
} from './keyHoldCodec.js';

export type KeyHoldBackend =
  | 'win32-async'
  | 'linux-evdev'
  | 'linux-x11'
  | 'linux-wayland-x11'
  | 'window-only'
  | 'none';

export interface KeyHoldBindResult {
  ok: boolean;
  globalActive: boolean;
  backend: KeyHoldBackend;
}

const LINUX_EVDEV_POLLER_SCRIPT = `
import os, re, select, struct, sys, time

EV_STRUCT = struct.Struct("llHHi")
EVENT_RE = re.compile(r"^event\\d+$")

def supports_ev_key(dev_name):
    cap_path = f"/sys/class/input/{dev_name}/device/capabilities/ev"
    try:
        with open(cap_path, "r") as f:
            raw = f.read().strip().split()[-1]
        return (int(raw, 16) & 2) != 0
    except Exception:
        return True

def scan_devices(path_to_fd, fd_to_path, held_by_fd):
    try:
        names = sorted(n for n in os.listdir("/dev/input") if EVENT_RE.match(n))
    except OSError:
        return
    for name in names:
        dev_path = f"/dev/input/{name}"
        if dev_path in path_to_fd:
            continue
        if not supports_ev_key(name):
            continue
        try:
            fd = os.open(dev_path, os.O_RDONLY | os.O_NONBLOCK)
            path_to_fd[dev_path] = fd
            fd_to_path[fd] = dev_path
            held_by_fd[fd] = set()
        except OSError:
            pass

def parse_groups(payload):
    groups = []
    for grp_tok in payload.split(","):
        grp_tok = grp_tok.strip()
        if not grp_tok:
            continue
        codes = []
        for code_tok in grp_tok.split("|"):
            code_tok = code_tok.strip()
            if not code_tok:
                continue
            try:
                c = int(code_tok, 10)
            except ValueError:
                continue
            if c > 0:
                codes.append(c)
        if codes:
            groups.append(codes)
    return groups

def evaluate_pressed(groups, held_by_fd):
    if not groups:
        return False
    all_held = set()
    for s in held_by_fd.values():
        all_held.update(s)
    for grp in groups:
        if not any(c in all_held for c in grp):
            return False
    return True

def close_dev(fd, path_to_fd, fd_to_path, held_by_fd):
    p = fd_to_path.pop(fd, None)
    if p is not None:
        path_to_fd.pop(p, None)
    held_by_fd.pop(fd, None)
    try:
        os.close(fd)
    except OSError:
        pass

os.set_blocking(0, False)
path_to_fd = {}
fd_to_path = {}
held_by_fd = {}
scan_devices(path_to_fd, fd_to_path, held_by_fd)
if not fd_to_path:
    sys.exit(3)

active_groups = []
last_down = False
stdin_buf = b""
last_scan = time.monotonic()
running = True

try:
    while running:
        now = time.monotonic()
        if now - last_scan >= 5.0:
            last_scan = now
            scan_devices(path_to_fd, fd_to_path, held_by_fd)

        watch_fds = [0] + list(fd_to_path.keys())
        try:
            readable, _, _ = select.select(watch_fds, [], [], 0.25)
        except (ValueError, OSError):
            for fd in list(fd_to_path.keys()):
                try:
                    os.fstat(fd)
                except OSError:
                    close_dev(fd, path_to_fd, fd_to_path, held_by_fd)
            continue

        state_dirty = False
        for fd in readable:
            if fd == 0:
                while True:
                    try:
                        chunk = os.read(0, 4096)
                    except BlockingIOError:
                        break
                    except OSError:
                        running = False
                        break
                    if not chunk:
                        running = False
                        break
                    stdin_buf += chunk
                while b"\\n" in stdin_buf:
                    raw_line, stdin_buf = stdin_buf.split(b"\\n", 1)
                    line = raw_line.decode("utf-8", "ignore").strip()
                    if not line:
                        continue
                    upper = line.upper()
                    if upper == "QUIT":
                        running = False
                        break
                    if upper == "CLEAR":
                        active_groups = []
                        if last_down:
                            last_down = False
                            print("0", flush=True)
                        state_dirty = True
                    elif upper.startswith("SET "):
                        active_groups = parse_groups(line[4:].strip())
                        if last_down:
                            last_down = False
                            print("0", flush=True)
                        state_dirty = True
            else:
                held = held_by_fd.get(fd)
                if held is None:
                    continue
                closed = False
                while True:
                    try:
                        data = os.read(fd, EV_STRUCT.size * 64)
                    except BlockingIOError:
                        break
                    except OSError:
                        closed = True
                        break
                    if not data:
                        closed = True
                        break
                    usable = (len(data) // EV_STRUCT.size) * EV_STRUCT.size
                    for offset in range(0, usable, EV_STRUCT.size):
                        _, _, ev_type, code, value = EV_STRUCT.unpack_from(data, offset)
                        if ev_type == 1:
                            if value == 1 or value == 2:
                                held.add(code)
                                state_dirty = True
                            elif value == 0:
                                held.discard(code)
                                state_dirty = True
                if closed:
                    close_dev(fd, path_to_fd, fd_to_path, held_by_fd)
                    state_dirty = True

        if not running:
            break
        if state_dirty:
            is_down = evaluate_pressed(active_groups, held_by_fd)
            if is_down != last_down:
                last_down = is_down
                print("1" if is_down else "0", flush=True)
finally:
    for fd in list(fd_to_path.keys()):
        try:
            os.close(fd)
        except OSError:
            pass
`.trim();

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

function isWaylandSession(): boolean {
  return Boolean(process.env.WAYLAND_DISPLAY) || process.env.XDG_SESSION_TYPE === 'wayland';
}

function hasReadableLinuxEvdevDevices(): boolean {
  let entries: string[];
  try {
    entries = fs.readdirSync('/dev/input');
  } catch {
    return false;
  }
  for (const name of entries) {
    if (!/^event\d+$/.test(name)) continue;
    try {
      fs.accessSync(`/dev/input/${name}`, fs.constants.R_OK);
    } catch {
      continue;
    }
    try {
      const evHex = fs
        .readFileSync(`/sys/class/input/${name}/device/capabilities/ev`, 'utf8')
        .trim()
        .split(/\s+/)
        .pop();
      if (evHex) {
        const mask = Number.parseInt(evHex, 16);
        if (Number.isFinite(mask) && (mask & 2) !== 0) {
          return true;
        }
      }
    } catch {
      // If sysfs attribute is unavailable for a readable event node, allow attempting it
      return true;
    }
  }
  return false;
}

type ProcMode = 'win32' | 'linux-evdev' | 'linux-x11';

export class KeyHoldMonitor {
  private proc: ChildProcessByStdio<Writable, Readable, null> | null = null;
  private procMode: ProcMode | null = null;
  private stdoutBuffer = '';
  private activeCommand: string | null = null;
  private currentPressed = false;
  private respawnCount = 0;
  private respawnTimer: NodeJS.Timeout | null = null;
  private evdevDisabled = false;
  private x11Disabled = false;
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
    this.procMode = null;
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

  private ensureProcess(mode: ProcMode): boolean {
    if (this.proc && this.procMode === mode) {
      return true;
    }
    if (this.proc && this.procMode !== mode) {
      this.detachProcess(true);
    }

    let child: ChildProcessByStdio<Writable, Readable, null>;
    if (mode === 'win32') {
      const exePath = path.join(__dirname, 'key-hold-monitor.exe');
      if (!fs.existsSync(exePath)) {
        return false;
      }
      child = spawn(exePath, [], {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } else if (mode === 'linux-evdev') {
      if (this.evdevDisabled) {
        return false;
      }
      child = spawn('python3', ['-u', '-c', LINUX_EVDEV_POLLER_SCRIPT], {
        stdio: ['pipe', 'pipe', 'ignore'],
      });
    } else {
      if (this.x11Disabled || !process.env.DISPLAY) {
        return false;
      }
      child = spawn('python3', ['-u', '-c', LINUX_X11_POLLER_SCRIPT], {
        stdio: ['pipe', 'pipe', 'ignore'],
      });
    }

    this.proc = child;
    this.procMode = mode;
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
      this.procMode = null;
      this.emitPressed(false);
      if (mode === 'linux-evdev') {
        this.evdevDisabled = true;
      } else if (mode === 'linux-x11') {
        this.x11Disabled = true;
      }
    });

    child.on('exit', (code) => {
      if (this.proc !== child) return;
      this.proc = null;
      this.procMode = null;
      this.emitPressed(false);
      if (this.stopping || !this.activeCommand) {
        return;
      }
      if (mode === 'linux-evdev') {
        if (code !== 0) {
          this.evdevDisabled = true;
        }
        return;
      }
      if (mode === 'linux-x11') {
        if (code !== 0) {
          this.x11Disabled = true;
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
      return { ok: true, globalActive: false, backend: 'none' };
    }

    const parsed = parseKeyHoldBinding(clean);
    if (!parsed) {
      this.activeCommand = null;
      this.emitPressed(false);
      this.writeCommand('CLEAR');
      return { ok: false, globalActive: false, backend: 'none' };
    }

    if (process.platform === 'win32') {
      const cmd = formatWinVkCommand(parsed);
      this.activeCommand = cmd;
      this.emitPressed(false);
      if (this.ensureProcess('win32')) {
        this.writeCommand(cmd);
        return { ok: true, globalActive: true, backend: 'win32-async' };
      }
      return { ok: true, globalActive: false, backend: 'window-only' };
    }

    if (process.platform === 'linux') {
      // Tier 1: Direct /dev/input/event* evdev (true global non-blocking keyboard + mouse on Wayland & X11)
      const evdevCmd = formatLinuxEvdevCommand(parsed);
      if (!this.evdevDisabled && evdevCmd && hasReadableLinuxEvdevDevices()) {
        this.activeCommand = evdevCmd;
        this.emitPressed(false);
        if (this.ensureProcess('linux-evdev')) {
          this.writeCommand(evdevCmd);
          return { ok: true, globalActive: true, backend: 'linux-evdev' };
        }
      }

      const x11Cmd = formatX11KeysymCommand(parsed);
      const wayland = isWaylandSession();
      // Tier 2 (pure X11) & Tier 3 (Wayland auxiliary XWayland + renderer DOM union)
      if (!this.x11Disabled && x11Cmd && process.env.DISPLAY) {
        this.activeCommand = x11Cmd;
        this.emitPressed(false);
        if (this.ensureProcess('linux-x11')) {
          this.writeCommand(x11Cmd);
          if (wayland) {
            // Keep globalActive=false so NullMesh renderer DOM listener handles native Wayland window focus too
            return { ok: true, globalActive: false, backend: 'linux-wayland-x11' };
          }
          return { ok: true, globalActive: true, backend: 'linux-x11' };
        }
      }

      this.activeCommand = null;
      this.emitPressed(false);
      if (this.proc) {
        this.writeCommand('CLEAR');
      }
      return { ok: true, globalActive: false, backend: 'window-only' };
    }

    this.activeCommand = null;
    this.emitPressed(false);
    return { ok: true, globalActive: false, backend: 'window-only' };
  }

  stop(): void {
    this.stopping = true;
    this.activeCommand = null;
    this.emitPressed(false);
    this.detachProcess(true);
  }
}
