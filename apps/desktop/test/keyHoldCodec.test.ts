import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PTM_ACCELERATOR,
  electronAcceleratorFromKeyboardEvent,
  formatAcceleratorDisplay,
  formatLinuxEvdevCommand,
  formatWinVkCommand,
  formatX11KeysymCommand,
  keyHoldFromKeyboardEvent,
  keyHoldFromMouseButton,
  keyHoldFromStandaloneModifierCode,
  matchesDomKeyHold,
  parseKeyHoldBinding,
} from '../electron/keyHoldCodec.js';
import { AudioPipeline } from '../src/webrtc/audioPipeline.js';

describe('keyHoldCodec & Push-To-Mute', () => {
  it('defaults Push-To-Mute to V', () => {
    expect(DEFAULT_PTM_ACCELERATOR).toBe('V');
  });

  it('parses single keys, combos, standalone modifiers, and mouse buttons case-insensitively', () => {
    const vLower = parseKeyHoldBinding('v');
    expect(vLower).not.toBeNull();
    expect(vLower!.canonical).toBe('V');
    expect(vLower!.winVks).toEqual([[0x56]]);
    expect(vLower!.x11Keysyms).toEqual([[0x0076]]);
    expect(vLower!.domCodes).toEqual([['KeyV']]);
    expect(vLower!.mouseButton).toBeNull();

    const upperV = parseKeyHoldBinding('V');
    expect(upperV).toEqual(vLower);

    const ctrlV = parseKeyHoldBinding('CommandOrControl+v');
    expect(ctrlV).not.toBeNull();
    expect(ctrlV!.canonical).toBe('Ctrl+V');
    expect(ctrlV!.winVks).toEqual([[0x11], [0x56]]);
    expect(formatWinVkCommand(ctrlV!)).toBe('SET 17,86');

    const cmdShiftV = parseKeyHoldBinding('CommandOrControl+Shift+V');
    expect(cmdShiftV!.canonical).toBe('Ctrl+Shift+V');
    expect(formatWinVkCommand(cmdShiftV!)).toBe('SET 17,16,86');

    const superV = parseKeyHoldBinding('Super+V');
    expect(superV!.canonical).toBe('Super+V');
    expect(formatWinVkCommand(superV!)).toBe('SET 91|92,86');

    const mouse4 = parseKeyHoldBinding('mouse4');
    expect(mouse4!.canonical).toBe('Mouse4');
    expect(mouse4!.winVks).toEqual([[0x05]]);
    expect(mouse4!.mouseButton).toBe(3);
    expect(formatX11KeysymCommand(mouse4!)).toBeNull();

    const mouse5 = parseKeyHoldBinding('XButton2');
    expect(mouse5!.canonical).toBe('Mouse5');
    expect(mouse5!.mouseButton).toBe(4);

    expect(parseKeyHoldBinding('CapsLock')!.canonical).toBe('CapsLock');
    expect(parseKeyHoldBinding('Backquote')!.canonical).toBe('`');
    expect(parseKeyHoldBinding('`')!.winVks).toEqual([[0xc0]]);
    expect(parseKeyHoldBinding('RightAlt')!.canonical).toBe('RightAlt');
    expect(parseKeyHoldBinding('F12')!.winVks).toEqual([[0x7b]]);

    expect(parseKeyHoldBinding('')).toBeNull();
    expect(parseKeyHoldBinding('   ')).toBeNull();
    expect(parseKeyHoldBinding('BadKey')).toBeNull();
    expect(parseKeyHoldBinding(null)).toBeNull();
  });

  it('formats Win32 VK and X11 keysym monitor commands cleanly', () => {
    const v = parseKeyHoldBinding('V')!;
    expect(formatWinVkCommand(v)).toBe('SET 86');
    expect(formatX11KeysymCommand(v)).toBe('SET 0x76');

    const rightAlt = parseKeyHoldBinding('RightAlt')!;
    expect(formatWinVkCommand(rightAlt)).toBe('SET 165');
    expect(formatX11KeysymCommand(rightAlt)).toBe('SET 0xffea');

    const superV = parseKeyHoldBinding('Super+V')!;
    expect(formatX11KeysymCommand(superV)).toBe('SET 0xffeb|0xffec,0x76');
  });

  it('maps keys and mouse buttons to Linux evdev EV_KEY commands', () => {
    const v = parseKeyHoldBinding('V')!;
    expect(v.linuxKeyCodes).toEqual([[47]]);
    expect(formatLinuxEvdevCommand(v)).toBe('SET 47');

    const ctrlV = parseKeyHoldBinding('Ctrl+V')!;
    expect(ctrlV.linuxKeyCodes).toEqual([[29, 97], [47]]);
    expect(formatLinuxEvdevCommand(ctrlV)).toBe('SET 29|97,47');

    expect(formatLinuxEvdevCommand(parseKeyHoldBinding('Mouse4')!)).toBe('SET 275');
    expect(formatLinuxEvdevCommand(parseKeyHoldBinding('Mouse5')!)).toBe('SET 276');
    expect(formatLinuxEvdevCommand(parseKeyHoldBinding('CapsLock')!)).toBe('SET 58');
    expect(formatLinuxEvdevCommand(parseKeyHoldBinding('RightAlt')!)).toBe('SET 100');
  });

  it('captures bindings from DOM keyboard & mouse events and matches active sets', () => {
    expect(keyHoldFromKeyboardEvent({ code: 'KeyV', key: 'v' })).toBe('V');
    expect(
      keyHoldFromKeyboardEvent({ code: 'KeyV', key: 'v', ctrlKey: true, shiftKey: true })
    ).toBe('Ctrl+Shift+V');
    expect(keyHoldFromKeyboardEvent({ code: 'Escape', key: 'Escape' })).toBeNull();
    expect(keyHoldFromKeyboardEvent({ code: 'ShiftLeft', key: 'Shift' })).toBeNull();

    expect(keyHoldFromStandaloneModifierCode('AltRight')).toBe('RightAlt');
    expect(keyHoldFromStandaloneModifierCode('ControlLeft')).toBe('LeftControl');
    expect(keyHoldFromStandaloneModifierCode('KeyV')).toBeNull();

    expect(keyHoldFromMouseButton(1)).toBe('Mouse3');
    expect(keyHoldFromMouseButton(3)).toBe('Mouse4');
    expect(keyHoldFromMouseButton(4)).toBe('Mouse5');
    expect(keyHoldFromMouseButton(0)).toBeNull();

    const ctrlV = parseKeyHoldBinding('Ctrl+V')!;
    expect(matchesDomKeyHold(ctrlV, new Set(['KeyV']), new Set())).toBe(false);
    expect(matchesDomKeyHold(ctrlV, new Set(['ControlLeft', 'KeyV']), new Set())).toBe(true);

    const mouse4 = parseKeyHoldBinding('Mouse4')!;
    expect(matchesDomKeyHold(mouse4, new Set(), new Set([3]))).toBe(true);
    expect(matchesDomKeyHold(mouse4, new Set(), new Set())).toBe(false);
  });

  it('mutes mic while Push-To-Mute is held without altering explicit toggle-mute state', () => {
    const pipeline = new AudioPipeline();

    expect(pipeline.isMuted()).toBe(false);
    expect(pipeline.isPtmMuted()).toBe(false);
    expect(pipeline.isEffectivelyMuted()).toBe(false);

    // Hold PTM: temporarily muted without toggling localMuted
    expect(pipeline.setPtmPressed(true)).toBe(true);
    expect(pipeline.setPtmPressed(true)).toBe(false); // idempotent
    expect(pipeline.isMuted()).toBe(false);
    expect(pipeline.isPtmMuted()).toBe(true);
    expect(pipeline.isEffectivelyMuted()).toBe(true);

    // Release PTM: unmuted again
    expect(pipeline.setPtmPressed(false)).toBe(true);
    expect(pipeline.isMuted()).toBe(false);
    expect(pipeline.isPtmMuted()).toBe(false);
    expect(pipeline.isEffectivelyMuted()).toBe(false);

    // When manually muted first, holding and releasing PTM keeps manual mute intact
    pipeline.setMuted(true);
    expect(pipeline.isMuted()).toBe(true);
    expect(pipeline.isEffectivelyMuted()).toBe(true);
    pipeline.setPtmPressed(true);
    expect(pipeline.isEffectivelyMuted()).toBe(true);
    pipeline.setPtmPressed(false);
    expect(pipeline.isMuted()).toBe(true);
    expect(pipeline.isPtmMuted()).toBe(false);
    expect(pipeline.isEffectivelyMuted()).toBe(true);

    pipeline.destroy();
  });

  it('captures Electron globalShortcut multi-key combos and formats display strings', () => {
    expect(
      electronAcceleratorFromKeyboardEvent({
        code: 'KeyM',
        key: 'M',
        ctrlKey: true,
        shiftKey: true,
      })
    ).toBe('CommandOrControl+Shift+M');

    expect(
      electronAcceleratorFromKeyboardEvent({
        code: 'KeyM',
        key: 'M',
        shiftKey: true,
      })
    ).toBe('Shift+M');

    expect(
      electronAcceleratorFromKeyboardEvent({
        code: 'Space',
        key: ' ',
        ctrlKey: true,
        shiftKey: true,
      })
    ).toBe('CommandOrControl+Shift+Space');

    expect(
      electronAcceleratorFromKeyboardEvent({
        code: 'Digit5',
        key: '5',
        ctrlKey: true,
      })
    ).toBe('CommandOrControl+5');

    expect(
      electronAcceleratorFromKeyboardEvent({
        code: 'F9',
        key: 'F9',
      })
    ).toBe('F9');

    expect(
      electronAcceleratorFromKeyboardEvent({ code: 'ControlLeft', key: 'Control', ctrlKey: true })
    ).toBeNull();
    expect(
      electronAcceleratorFromKeyboardEvent({ code: 'ShiftLeft', key: 'Shift', shiftKey: true })
    ).toBeNull();
    expect(
      electronAcceleratorFromKeyboardEvent({ code: 'Escape', key: 'Escape' })
    ).toBeNull();

    expect(formatAcceleratorDisplay('CommandOrControl+Shift+M')).toBe('Ctrl+Shift+M');
    expect(formatAcceleratorDisplay('CommandOrControl+5')).toBe('Ctrl+5');
    expect(formatAcceleratorDisplay('')).toBe('');
  });
});
