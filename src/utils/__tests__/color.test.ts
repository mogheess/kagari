import {
  contrastRatio,
  hexToHsv,
  hsvToHex,
  mixHex,
  normalizeHexColor,
  parseHexColor,
} from '../color';

describe('colour helpers', () => {
  test('normalizes #rgb and #rrggbb hex input', () => {
    expect(normalizeHexColor('#ABC')).toBe('#aabbcc');
    expect(normalizeHexColor('A96410')).toBe('#a96410');
    expect(normalizeHexColor('#12')).toBeNull();
    expect(normalizeHexColor('nope')).toBeNull();
  });

  test('parses hex channels', () => {
    expect(parseHexColor('#112233')).toEqual({ r: 17, g: 34, b: 51 });
  });

  test('mixes between two colours', () => {
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mixHex('#000000', '#ffffff', 0)).toBe('#000000');
    expect(mixHex('#000000', '#ffffff', 1)).toBe('#ffffff');
  });

  test('measures contrast between dark and light', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrastRatio('#777777', '#777777')).toBeCloseTo(1, 5);
  });

  test('converts between hex and HSV for the colour wheel', () => {
    expect(hsvToHex(0, 1, 1)).toBe('#ff0000');
    expect(hsvToHex(120, 1, 1)).toBe('#00ff00');
    expect(hsvToHex(240, 1, 1)).toBe('#0000ff');
    expect(hsvToHex(0, 0, 1)).toBe('#ffffff');
    expect(hsvToHex(0, 0, 0)).toBe('#000000');

    const hsv = hexToHsv('#336699');
    expect(hsv).not.toBeNull();
    expect(hsv?.h).toBeCloseTo(210, 5);
    expect(hsv?.s).toBeCloseTo(2 / 3, 5);
    expect(hsv?.v).toBeCloseTo(0.6, 5);
    expect(hsvToHex(hsv!.h, hsv!.s, hsv!.v)).toBe('#336699');
    expect(hexToHsv('not a hex')).toBeNull();
  });
});
