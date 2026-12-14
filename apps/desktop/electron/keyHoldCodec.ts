export const DEFAULT_PTM_ACCELERATOR = 'V';

export interface ParsedKeyHoldBinding {
  canonical: string;
  winVks: number[][];      // AND of OR-groups, e.g. V -> [[0x56]], Super+V -> [[0x5B, 0x5C], [0x56]]
  x11Keysyms: number[][];  // AND of OR-groups for X11 XKeysymToKeycode; empty for mouse buttons
  linuxKeyCodes: number[][]; // AND of OR-groups for Linux evdev EV_KEY codes
  domCodes: string[][];    // AND of OR-groups of KeyboardEvent.code (empty if mouse-only)
  mouseButton: number | null; // 1 = Mouse3, 3 = Mouse4, 4 = Mouse5
}

interface KeyTokenSpec {
  canonical: string;
  winVks: number[];
  x11Keysyms: number[];
  linuxKeyCodes: number[];
  domCodes: string[];
  isModifier?: boolean;
  mouseButton?: number;
}

const TOKEN_MAP = new Map<string, KeyTokenSpec>();

function registerToken(aliases: string[], spec: KeyTokenSpec): void {
  for (const alias of aliases) {
    TOKEN_MAP.set(alias.toLowerCase(), spec);
  }
}

const LINUX_LETTER_CODES: Record<string, number> = {
  Q: 16, W: 17, E: 18, R: 19, T: 20, Y: 21, U: 22, I: 23, O: 24, P: 25,
  A: 30, S: 31, D: 32, F: 33, G: 34, H: 35, J: 36, K: 37, L: 38,
  Z: 44, X: 45, C: 46, V: 47, B: 48, N: 49, M: 50,
};
const LINUX_DIGIT_CODES = [11, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const LINUX_NUMPAD_DIGIT_CODES = [82, 79, 80, 81, 75, 76, 77, 71, 72, 73];

// Letters A-Z
for (let i = 0; i < 26; i++) {
  const upper = String.fromCharCode(65 + i);
  const lower = String.fromCharCode(97 + i);
  const vk = 0x41 + i;
  const x11 = 0x0061 + i;
  const dom = `Key${upper}`;
  registerToken([upper, dom], {
    canonical: upper,
    winVks: [vk],
    x11Keysyms: [x11],
    linuxKeyCodes: [LINUX_LETTER_CODES[upper]!],
    domCodes: [dom],
  });
  void lower;
}

// Digits 0-9
for (let i = 0; i <= 9; i++) {
  const ch = String(i);
  const dom = `Digit${ch}`;
  registerToken([ch, dom], {
    canonical: ch,
    winVks: [0x30 + i],
    x11Keysyms: [0x0030 + i],
    linuxKeyCodes: [LINUX_DIGIT_CODES[i]!],
    domCodes: [dom],
  });
}

// Function keys F1-F24
for (let i = 1; i <= 24; i++) {
  const name = `F${i}`;
  const linuxCode = i <= 10 ? 59 + (i - 1) : i === 11 ? 87 : i === 12 ? 88 : 183 + (i - 13);
  registerToken([name], {
    canonical: name,
    winVks: [0x70 + (i - 1)],
    x11Keysyms: [0xffbe + (i - 1)],
    linuxKeyCodes: [linuxCode],
    domCodes: [name],
  });
}

// Numpad keys
for (let i = 0; i <= 9; i++) {
  const name = `Num${i}`;
  registerToken([name, `Numpad${i}`], {
    canonical: name,
    winVks: [0x60 + i],
    x11Keysyms: [0xffb0 + i],
    linuxKeyCodes: [LINUX_NUMPAD_DIGIT_CODES[i]!],
    domCodes: [`Numpad${i}`],
  });
}

registerToken(['NumAdd', 'NumpadAdd'], {
  canonical: 'NumAdd',
  winVks: [0x6b],
  x11Keysyms: [0xffab],
  linuxKeyCodes: [78],
  domCodes: ['NumpadAdd'],
});
registerToken(['NumSub', 'NumpadSubtract'], {
  canonical: 'NumSub',
  winVks: [0x6d],
  x11Keysyms: [0xffad],
  linuxKeyCodes: [74],
  domCodes: ['NumpadSubtract'],
});
registerToken(['NumMult', 'NumpadMultiply'], {
  canonical: 'NumMult',
  winVks: [0x6a],
  x11Keysyms: [0xffaa],
  linuxKeyCodes: [55],
  domCodes: ['NumpadMultiply'],
});
registerToken(['NumDiv', 'NumpadDivide'], {
  canonical: 'NumDiv',
  winVks: [0x6f],
  x11Keysyms: [0xffaf],
  linuxKeyCodes: [98],
  domCodes: ['NumpadDivide'],
});
registerToken(['NumDec', 'NumpadDecimal'], {
  canonical: 'NumDec',
  winVks: [0x6e],
  x11Keysyms: [0xffae],
  linuxKeyCodes: [83],
  domCodes: ['NumpadDecimal'],
});

// Special keys
registerToken(['Space', 'Spacebar'], {
  canonical: 'Space',
  winVks: [0x20],
  x11Keysyms: [0x0020],
  linuxKeyCodes: [57],
  domCodes: ['Space'],
});
registerToken(['Tab'], {
  canonical: 'Tab',
  winVks: [0x09],
  x11Keysyms: [0xff09],
  linuxKeyCodes: [15],
  domCodes: ['Tab'],
});
registerToken(['CapsLock'], {
  canonical: 'CapsLock',
  winVks: [0x14],
  x11Keysyms: [0xffe5],
  linuxKeyCodes: [58],
  domCodes: ['CapsLock'],
});
registerToken(['Backquote', '`', '~'], {
  canonical: '`',
  winVks: [0xc0],
  x11Keysyms: [0x0060],
  linuxKeyCodes: [41],
  domCodes: ['Backquote'],
});
registerToken(['Minus', '-'], {
  canonical: '-',
  winVks: [0xbd],
  x11Keysyms: [0x002d],
  linuxKeyCodes: [12],
  domCodes: ['Minus'],
});
registerToken(['Equal', '='], {
  canonical: '=',
  winVks: [0xbb],
  x11Keysyms: [0x003d],
  linuxKeyCodes: [13],
  domCodes: ['Equal'],
});
registerToken(['BracketLeft', '['], {
  canonical: '[',
  winVks: [0xdb],
  x11Keysyms: [0x005b],
  linuxKeyCodes: [26],
  domCodes: ['BracketLeft'],
});
registerToken(['BracketRight', ']'], {
  canonical: ']',
  winVks: [0xdd],
  x11Keysyms: [0x005d],
  linuxKeyCodes: [27],
  domCodes: ['BracketRight'],
});
registerToken(['Backslash', '\\'], {
  canonical: '\\',
  winVks: [0xdc],
  x11Keysyms: [0x005c],
  linuxKeyCodes: [43],
  domCodes: ['Backslash'],
});
registerToken(['Semicolon', ';'], {
  canonical: ';',
  winVks: [0xba],
  x11Keysyms: [0x003b],
  linuxKeyCodes: [39],
  domCodes: ['Semicolon'],
});
registerToken(['Quote', "'"], {
  canonical: "'",
  winVks: [0xde],
  x11Keysyms: [0x0027],
  linuxKeyCodes: [40],
  domCodes: ['Quote'],
});
registerToken(['Comma', ','], {
  canonical: ',',
  winVks: [0xbc],
  x11Keysyms: [0x002c],
  linuxKeyCodes: [51],
  domCodes: ['Comma'],
});
registerToken(['Period', '.'], {
  canonical: '.',
  winVks: [0xbe],
  x11Keysyms: [0x002e],
  linuxKeyCodes: [52],
  domCodes: ['Period'],
});
registerToken(['Slash', '/'], {
  canonical: '/',
  winVks: [0xbf],
  x11Keysyms: [0x002f],
  linuxKeyCodes: [53],
  domCodes: ['Slash'],
});
registerToken(['Insert'], {
  canonical: 'Insert',
  winVks: [0x2d],
  x11Keysyms: [0xff63],
  linuxKeyCodes: [110],
  domCodes: ['Insert'],
});
registerToken(['Delete', 'Del'], {
  canonical: 'Delete',
  winVks: [0x2e],
  x11Keysyms: [0xffff],
  linuxKeyCodes: [111],
  domCodes: ['Delete'],
});
registerToken(['Home'], {
  canonical: 'Home',
  winVks: [0x24],
  x11Keysyms: [0xff50],
  linuxKeyCodes: [102],
  domCodes: ['Home'],
});
registerToken(['End'], {
  canonical: 'End',
  winVks: [0x23],
  x11Keysyms: [0xff57],
  linuxKeyCodes: [107],
  domCodes: ['End'],
});
registerToken(['PageUp'], {
  canonical: 'PageUp',
  winVks: [0x21],
  x11Keysyms: [0xff55],
  linuxKeyCodes: [104],
  domCodes: ['PageUp'],
});
registerToken(['PageDown'], {
  canonical: 'PageDown',
  winVks: [0x22],
  x11Keysyms: [0xff56],
  linuxKeyCodes: [109],
  domCodes: ['PageDown'],
});
registerToken(['Up', 'ArrowUp'], {
  canonical: 'Up',
  winVks: [0x26],
  x11Keysyms: [0xff52],
  linuxKeyCodes: [103],
  domCodes: ['ArrowUp'],
});
registerToken(['Down', 'ArrowDown'], {
  canonical: 'Down',
  winVks: [0x28],
  x11Keysyms: [0xff54],
  linuxKeyCodes: [108],
  domCodes: ['ArrowDown'],
});
registerToken(['Left', 'ArrowLeft'], {
  canonical: 'Left',
  winVks: [0x25],
  x11Keysyms: [0xff51],
  linuxKeyCodes: [105],
  domCodes: ['ArrowLeft'],
});
registerToken(['Right', 'ArrowRight'], {
  canonical: 'Right',
  winVks: [0x27],
  x11Keysyms: [0xff53],
  linuxKeyCodes: [106],
  domCodes: ['ArrowRight'],
});
registerToken(['Pause'], {
  canonical: 'Pause',
  winVks: [0x13],
  x11Keysyms: [0xff13],
  linuxKeyCodes: [119],
  domCodes: ['Pause'],
});
registerToken(['ScrollLock'], {
  canonical: 'ScrollLock',
  winVks: [0x91],
  x11Keysyms: [0xff14],
  linuxKeyCodes: [70],
  domCodes: ['ScrollLock'],
});
registerToken(['PrintScreen'], {
  canonical: 'PrintScreen',
  winVks: [0x2c],
  x11Keysyms: [0xff61],
  linuxKeyCodes: [99],
  domCodes: ['PrintScreen'],
});
registerToken(['Backspace'], {
  canonical: 'Backspace',
  winVks: [0x08],
  x11Keysyms: [0xff08],
  linuxKeyCodes: [14],
  domCodes: ['Backspace'],
});
registerToken(['Enter', 'Return'], {
  canonical: 'Enter',
  winVks: [0x0d],
  x11Keysyms: [0xff0d],
  linuxKeyCodes: [28],
  domCodes: ['Enter'],
});

// Modifiers (combo prefixes OR standalone hold keys)
registerToken(['Ctrl', 'Control', 'CommandOrControl'], {
  canonical: 'Ctrl',
  winVks: [0x11],
  x11Keysyms: [0xffe3, 0xffe4],
  linuxKeyCodes: [29, 97],
  domCodes: ['ControlLeft', 'ControlRight'],
  isModifier: true,
});
registerToken(['LeftControl', 'ControlLeft'], {
  canonical: 'LeftControl',
  winVks: [0xa2],
  x11Keysyms: [0xffe3],
  linuxKeyCodes: [29],
  domCodes: ['ControlLeft'],
  isModifier: true,
});
registerToken(['RightControl', 'ControlRight'], {
  canonical: 'RightControl',
  winVks: [0xa3],
  x11Keysyms: [0xffe4],
  linuxKeyCodes: [97],
  domCodes: ['ControlRight'],
  isModifier: true,
});
registerToken(['Alt', 'Option'], {
  canonical: 'Alt',
  winVks: [0x12],
  x11Keysyms: [0xffe9, 0xffea],
  linuxKeyCodes: [56, 100],
  domCodes: ['AltLeft', 'AltRight'],
  isModifier: true,
});
registerToken(['LeftAlt', 'AltLeft'], {
  canonical: 'LeftAlt',
  winVks: [0xa4],
  x11Keysyms: [0xffe9],
  linuxKeyCodes: [56],
  domCodes: ['AltLeft'],
  isModifier: true,
});
registerToken(['RightAlt', 'AltRight', 'AltGr'], {
  canonical: 'RightAlt',
  winVks: [0xa5],
  x11Keysyms: [0xffea],
  linuxKeyCodes: [100],
  domCodes: ['AltRight'],
  isModifier: true,
});
registerToken(['Shift'], {
  canonical: 'Shift',
  winVks: [0x10],
  x11Keysyms: [0xffe1, 0xffe2],
  linuxKeyCodes: [42, 54],
  domCodes: ['ShiftLeft', 'ShiftRight'],
  isModifier: true,
});
registerToken(['LeftShift', 'ShiftLeft'], {
  canonical: 'LeftShift',
  winVks: [0xa0],
  x11Keysyms: [0xffe1],
  linuxKeyCodes: [42],
  domCodes: ['ShiftLeft'],
  isModifier: true,
});
registerToken(['RightShift', 'ShiftRight'], {
  canonical: 'RightShift',
  winVks: [0xa1],
  x11Keysyms: [0xffe2],
  linuxKeyCodes: [54],
  domCodes: ['ShiftRight'],
  isModifier: true,
});
registerToken(['Super', 'Meta', 'Command', 'Cmd'], {
  canonical: 'Super',
  winVks: [0x5b, 0x5c],
  x11Keysyms: [0xffeb, 0xffec],
  linuxKeyCodes: [125, 126],
  domCodes: ['MetaLeft', 'MetaRight'],
  isModifier: true,
});

// Mouse side / middle buttons
registerToken(['Mouse3', 'MiddleClick'], {
  canonical: 'Mouse3',
  winVks: [0x04],
  x11Keysyms: [],
  linuxKeyCodes: [274],
  domCodes: [],
  mouseButton: 1,
});
registerToken(['Mouse4', 'XButton1'], {
  canonical: 'Mouse4',
  winVks: [0x05],
  x11Keysyms: [],
  linuxKeyCodes: [275],
  domCodes: [],
  mouseButton: 3,
});
registerToken(['Mouse5', 'XButton2'], {
  canonical: 'Mouse5',
  winVks: [0x06],
  x11Keysyms: [],
  linuxKeyCodes: [276],
  domCodes: [],
  mouseButton: 4,
});

const MODIFIER_CODE_TO_CANONICAL: Record<string, string> = {
  ControlLeft: 'LeftControl',
  ControlRight: 'RightControl',
  AltLeft: 'LeftAlt',
  AltRight: 'RightAlt',
  ShiftLeft: 'LeftShift',
  ShiftRight: 'RightShift',
  MetaLeft: 'Super',
  MetaRight: 'Super',
};

const CODE_TO_CANONICAL = new Map<string, string>();
for (const spec of TOKEN_MAP.values()) {
  if (!spec.isModifier && spec.domCodes.length === 1) {
    CODE_TO_CANONICAL.set(spec.domCodes[0]!, spec.canonical);
  }
}

function splitBindingTokens(input: string): string[] {
  const trimmed = input.trim();
  if (!trimmed) return [];
  const rawParts = trimmed.split('+');
  const tokens: string[] = [];
  for (let i = 0; i < rawParts.length; i++) {
    const part = rawParts[i]!.trim();
    if (!part) {
      // Allow trailing literal '+' if there were two separators? No — '+' key is Shift+= on US layouts anyway.
      return [];
    }
    tokens.push(part);
  }
  return tokens;
}

export function parseKeyHoldBinding(input: string | null | undefined): ParsedKeyHoldBinding | null {
  if (typeof input !== 'string') return null;
  const rawTokens = splitBindingTokens(input);
  if (rawTokens.length === 0) return null;

  const specs: KeyTokenSpec[] = [];
  const seenCanon = new Set<string>();
  for (const tok of rawTokens) {
    const spec = TOKEN_MAP.get(tok.toLowerCase());
    if (!spec) return null;
    if (seenCanon.has(spec.canonical)) {
      return null;
    }
    seenCanon.add(spec.canonical);
    specs.push(spec);
  }

  // Disallow mixing mouse buttons with multiple mouse buttons; modifiers + mouse is allowed on Win32,
  // while x11Keysyms remains empty if any token is mouse-only.
  const mouseSpecs = specs.filter((s) => s.mouseButton !== undefined);
  if (mouseSpecs.length > 1) return null;
  if (mouseSpecs.length === 1 && specs.some((s) => s.mouseButton === undefined && !s.isModifier)) {
    return null;
  }

  const canonical = specs.map((s) => s.canonical).join('+');
  const winVks = specs.map((s) => [...s.winVks]);
  const hasMouse = mouseSpecs.length > 0;
  const x11Keysyms = hasMouse ? [] : specs.map((s) => [...s.x11Keysyms]);
  const linuxKeyCodes = specs.map((s) => [...s.linuxKeyCodes]);
  const domCodes = specs
    .filter((s) => s.domCodes.length > 0)
    .map((s) => [...s.domCodes]);
  const mouseButton = mouseSpecs[0]?.mouseButton ?? null;

  return {
    canonical,
    winVks,
    x11Keysyms,
    linuxKeyCodes,
    domCodes,
    mouseButton,
  };
}

export function formatWinVkCommand(parsed: ParsedKeyHoldBinding): string {
  return `SET ${parsed.winVks.map((group) => group.join('|')).join(',')}`;
}

export function formatX11KeysymCommand(parsed: ParsedKeyHoldBinding): string | null {
  if (parsed.x11Keysyms.length === 0) return null;
  return `SET ${parsed.x11Keysyms
    .map((group) => group.map((sym) => `0x${sym.toString(16)}`).join('|'))
    .join(',')}`;
}

export function formatLinuxEvdevCommand(parsed: ParsedKeyHoldBinding): string | null {
  if (parsed.linuxKeyCodes.length === 0 || parsed.linuxKeyCodes.some((g) => g.length === 0)) {
    return null;
  }
  return `SET ${parsed.linuxKeyCodes.map((group) => group.join('|')).join(',')}`;
}

export function keyHoldFromKeyboardEvent(ev: {
  code: string;
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}): string | null {
  if (ev.code === 'Escape' || ev.key === 'Escape') {
    return null;
  }
  if (ev.code in MODIFIER_CODE_TO_CANONICAL) {
    return null;
  }

  let primary = CODE_TO_CANONICAL.get(ev.code);
  if (!primary && ev.key && ev.key.length === 1) {
    const spec = TOKEN_MAP.get(ev.key.toLowerCase());
    if (spec && !spec.isModifier && spec.mouseButton === undefined) {
      primary = spec.canonical;
    }
  }
  if (!primary) return null;

  const mods: string[] = [];
  if (ev.ctrlKey) mods.push('Ctrl');
  if (ev.altKey) mods.push('Alt');
  if (ev.shiftKey) mods.push('Shift');
  if (ev.metaKey) mods.push('Super');
  return [...mods, primary].join('+');
}

export function keyHoldFromStandaloneModifierCode(code: string): string | null {
  return MODIFIER_CODE_TO_CANONICAL[code] ?? null;
}

export function keyHoldFromMouseButton(button: number): string | null {
  if (button === 1) return 'Mouse3';
  if (button === 3) return 'Mouse4';
  if (button === 4) return 'Mouse5';
  return null;
}

export function matchesDomKeyHold(
  parsed: ParsedKeyHoldBinding,
  pressedCodes: ReadonlySet<string>,
  pressedMouseButtons: ReadonlySet<number>
): boolean {
  if (parsed.mouseButton !== null && !pressedMouseButtons.has(parsed.mouseButton)) {
    return false;
  }
  for (const group of parsed.domCodes) {
    let anyPressed = false;
    for (const code of group) {
      if (pressedCodes.has(code)) {
        anyPressed = true;
        break;
      }
    }
    if (!anyPressed) return false;
  }
  return parsed.mouseButton !== null || parsed.domCodes.length > 0;
}

const ELECTRON_CODE_MAP: Record<string, string> = {
  Space: 'Space',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Enter: 'Return',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv',
  NumpadDecimal: 'numdec',
};

for (let i = 0; i < 26; i++) {
  const upper = String.fromCharCode(65 + i);
  ELECTRON_CODE_MAP[`Key${upper}`] = upper;
}
for (let i = 0; i <= 9; i++) {
  ELECTRON_CODE_MAP[`Digit${i}`] = String(i);
  ELECTRON_CODE_MAP[`Numpad${i}`] = `num${i}`;
}
for (let i = 1; i <= 24; i++) {
  ELECTRON_CODE_MAP[`F${i}`] = `F${i}`;
}

export function electronAcceleratorFromKeyboardEvent(ev: {
  code: string;
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}): string | null {
  if (ev.code === 'Escape' || ev.key === 'Escape') {
    return null;
  }
  if (ev.code in MODIFIER_CODE_TO_CANONICAL) {
    return null;
  }

  let primary: string | undefined = ELECTRON_CODE_MAP[ev.code];
  if (!primary && ev.key && ev.key.length === 1) {
    if (/^[a-z]$/i.test(ev.key)) {
      primary = ev.key.toUpperCase();
    } else if (/^[0-9`\-=\[\]\\;',./]$/.test(ev.key)) {
      primary = ev.key;
    }
  }
  if (!primary) return null;

  const mods: string[] = [];
  if (ev.ctrlKey) mods.push('CommandOrControl');
  if (ev.altKey) mods.push('Alt');
  if (ev.shiftKey) mods.push('Shift');
  if (ev.metaKey && !ev.ctrlKey) mods.push('Super');
  return [...mods, primary].join('+');
}

const DISPLAY_TOKEN_MAP: Record<string, string> = {
  commandorcontrol: 'Ctrl',
  numadd: 'Num+',
  numsub: 'Num-',
  nummult: 'Num*',
  numdiv: 'Num/',
  numdec: 'Num.',
};

export function formatAcceleratorDisplay(accel: string | null | undefined): string {
  const trimmed = typeof accel === 'string' ? accel.trim() : '';
  if (!trimmed) return '';
  return trimmed
    .split('+')
    .map((part) => {
      const p = part.trim();
      const lower = p.toLowerCase();
      if (lower in DISPLAY_TOKEN_MAP) {
        return DISPLAY_TOKEN_MAP[lower]!;
      }
      if (/^num[0-9]$/.test(lower)) {
        return `Num${lower.slice(3)}`;
      }
      return p;
    })
    .join('+');
}
