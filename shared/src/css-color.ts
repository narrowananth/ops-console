/**
 * A literal CSS colour read into OKLCH, with no browser: hex, `rgb()`, `hsl()`, `hwb()`, `oklch()`, `oklab()`, a named
 * colour or `transparent`. Theme files and VS Code themes write their colours in these forms; the daemon and the CLI
 * check them where no browser parses CSS.
 */
export type CssOklch = { l: number; c: number; h: number; alpha: number };

// biome-ignore format: the CSS named colours, packed
const NAMED: Record<string, string> = {
  aliceblue: 'f0f8ff', antiquewhite: 'faebd7', aqua: '00ffff', aquamarine: '7fffd4', azure: 'f0ffff', beige: 'f5f5dc',
  bisque: 'ffe4c4', black: '000000', blanchedalmond: 'ffebcd', blue: '0000ff', blueviolet: '8a2be2', brown: 'a52a2a',
  burlywood: 'deb887', cadetblue: '5f9ea0', chartreuse: '7fff00', chocolate: 'd2691e', coral: 'ff7f50',
  cornflowerblue: '6495ed', cornsilk: 'fff8dc', crimson: 'dc143c', cyan: '00ffff', darkblue: '00008b',
  darkcyan: '008b8b', darkgoldenrod: 'b8860b', darkgray: 'a9a9a9', darkgreen: '006400', darkgrey: 'a9a9a9',
  darkkhaki: 'bdb76b', darkmagenta: '8b008b', darkolivegreen: '556b2f', darkorange: 'ff8c00', darkorchid: '9932cc',
  darkred: '8b0000', darksalmon: 'e9967a', darkseagreen: '8fbc8f', darkslateblue: '483d8b', darkslategray: '2f4f4f',
  darkslategrey: '2f4f4f', darkturquoise: '00ced1', darkviolet: '9400d3', deeppink: 'ff1493', deepskyblue: '00bfff',
  dimgray: '696969', dimgrey: '696969', dodgerblue: '1e90ff', firebrick: 'b22222', floralwhite: 'fffaf0',
  forestgreen: '228b22', fuchsia: 'ff00ff', gainsboro: 'dcdcdc', ghostwhite: 'f8f8ff', gold: 'ffd700',
  goldenrod: 'daa520', gray: '808080', green: '008000', greenyellow: 'adff2f', grey: '808080', honeydew: 'f0fff0',
  hotpink: 'ff69b4', indianred: 'cd5c5c', indigo: '4b0082', ivory: 'fffff0', khaki: 'f0e68c', lavender: 'e6e6fa',
  lavenderblush: 'fff0f5', lawngreen: '7cfc00', lemonchiffon: 'fffacd', lightblue: 'add8e6', lightcoral: 'f08080',
  lightcyan: 'e0ffff', lightgoldenrodyellow: 'fafad2', lightgray: 'd3d3d3', lightgreen: '90ee90', lightgrey: 'd3d3d3',
  lightpink: 'ffb6c1', lightsalmon: 'ffa07a', lightseagreen: '20b2aa', lightskyblue: '87cefa',
  lightslategray: '778899', lightslategrey: '778899', lightsteelblue: 'b0c4de', lightyellow: 'ffffe0', lime: '00ff00',
  limegreen: '32cd32', linen: 'faf0e6', magenta: 'ff00ff', maroon: '800000', mediumaquamarine: '66cdaa',
  mediumblue: '0000cd', mediumorchid: 'ba55d3', mediumpurple: '9370db', mediumseagreen: '3cb371',
  mediumslateblue: '7b68ee', mediumspringgreen: '00fa9a', mediumturquoise: '48d1cc', mediumvioletred: 'c71585',
  midnightblue: '191970', mintcream: 'f5fffa', mistyrose: 'ffe4e1', moccasin: 'ffe4b5', navajowhite: 'ffdead',
  navy: '000080', oldlace: 'fdf5e6', olive: '808000', olivedrab: '6b8e23', orange: 'ffa500', orangered: 'ff4500',
  orchid: 'da70d6', palegoldenrod: 'eee8aa', palegreen: '98fb98', paleturquoise: 'afeeee', palevioletred: 'db7093',
  papayawhip: 'ffefd5', peachpuff: 'ffdab9', peru: 'cd853f', pink: 'ffc0cb', plum: 'dda0dd', powderblue: 'b0e0e6',
  purple: '800080', rebeccapurple: '663399', red: 'ff0000', rosybrown: 'bc8f8f', royalblue: '4169e1',
  saddlebrown: '8b4513', salmon: 'fa8072', sandybrown: 'f4a460', seagreen: '2e8b57', seashell: 'fff5ee',
  sienna: 'a0522d', silver: 'c0c0c0', skyblue: '87ceeb', slateblue: '6a5acd', slategray: '708090',
  slategrey: '708090', snow: 'fffafa', springgreen: '00ff7f', steelblue: '4682b4', tan: 'd2b48c', teal: '008080',
  thistle: 'd8bfd8', tomato: 'ff6347', turquoise: '40e0d0', violet: 'ee82ee', wheat: 'f5deb3', white: 'ffffff',
  whitesmoke: 'f5f5f5', yellow: 'ffff00', yellowgreen: '9acd32',
};

const toLinear = (channel: number) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);

/** sRGB channels from 0 to 1 into OKLCH. */
function srgbToOklch(r: number, g: number, b: number, alpha: number): CssOklch {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return oklabToOklch(L, A, B, alpha);
}

function oklabToOklch(l: number, a: number, b: number, alpha: number): CssOklch {
  const c = Math.hypot(a, b);
  const h = c < 1e-7 ? 0 : ((((Math.atan2(b, a) * 180) / Math.PI) % 360) + 360) % 360;
  return { l, c, h, alpha };
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)];
}

function hex(body: string): CssOklch | null {
  if (!/^[0-9a-f]+$/i.test(body) || ![3, 4, 6, 8].includes(body.length)) return null;
  const full = body.length <= 4 ? [...body].map((digit) => digit + digit).join('') : body;
  const channel = (at: number) => Number.parseInt(full.slice(at, at + 2), 16) / 255;
  return srgbToOklch(channel(0), channel(2), channel(4), full.length === 8 ? channel(6) : 1);
}

/** One component: a number, a percentage of `percentOf`, an angle in degrees, or `none` (zero). */
function component(token: string, percentOf: number, angle = false): number | null {
  if (token === 'none') return 0;
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%|deg|rad|grad|turn)?$/i.exec(token);
  if (!match) return null;
  const value = Number(match[1]);
  const unit = match[2]?.toLowerCase();
  if (unit === '%') return (value / 100) * percentOf;
  if (!angle) return unit === undefined ? value : null;
  if (unit === 'rad') return (value * 180) / Math.PI;
  if (unit === 'grad') return value * 0.9;
  if (unit === 'turn') return value * 360;
  return value;
}

/** The function's arguments: three channels and an optional alpha, in the comma or the space syntax. */
function args(body: string): { channels: string[]; alpha: string | null } | null {
  const text = body.trim();
  if (text.includes(',')) {
    const parts = text.split(',').map((part) => part.trim());
    if (parts.length !== 3 && parts.length !== 4) return null;
    return { channels: parts.slice(0, 3), alpha: parts[3] ?? null };
  }
  const [main, alpha, ...rest] = text.split('/').map((part) => part.trim());
  if (rest.length > 0 || main === undefined) return null;
  const channels = main.split(/\s+/);
  if (channels.length !== 3) return null;
  return { channels, alpha: alpha ?? null };
}

/** A literal colour into OKLCH; null for anything else, such as `var()` or `currentColor`. */
export function parseCssColor(value: string): CssOklch | null {
  const input = value.trim().toLowerCase();
  if (input === 'transparent') return { l: 0, c: 0, h: 0, alpha: 0 };
  if (input.startsWith('#')) return hex(input.slice(1));
  const named = NAMED[input];
  if (named) return hex(named);
  const fn = /^([a-z]+)\(([^()]*)\)$/.exec(input);
  if (!fn) return null;
  const [, name, body = ''] = fn;
  const parsed = args(body);
  if (!parsed) return null;
  const alpha = parsed.alpha === null ? 1 : component(parsed.alpha, 1);
  if (alpha === null) return null;
  const clampedAlpha = Math.min(1, Math.max(0, alpha));
  const [first = '', second = '', third = ''] = parsed.channels;
  switch (name) {
    case 'rgb':
    case 'rgba': {
      const channels = [first, second, third].map((token) => component(token, 255));
      if (channels.some((channel) => channel === null)) return null;
      const [r, g, b] = channels.map((channel) => Math.min(1, Math.max(0, (channel ?? 0) / 255)));
      return srgbToOklch(r ?? 0, g ?? 0, b ?? 0, clampedAlpha);
    }
    case 'hsl':
    case 'hsla':
    case 'hwb': {
      const h = component(first, 360, true);
      const x = component(second.endsWith('%') ? second : `${second}%`, 1);
      const y = component(third.endsWith('%') ? third : `${third}%`, 1);
      if (h === null || x === null || y === null) return null;
      const hue = ((h % 360) + 360) % 360;
      if (name === 'hwb') {
        const white = Math.min(1, Math.max(0, x));
        const black = Math.min(1, Math.max(0, y));
        if (white + black >= 1) {
          const gray = white / (white + black);
          return srgbToOklch(gray, gray, gray, clampedAlpha);
        }
        const [r, g, b] = hslToRgb(hue, 1, 0.5).map((channel) => channel * (1 - white - black) + white);
        return srgbToOklch(r ?? 0, g ?? 0, b ?? 0, clampedAlpha);
      }
      const [r, g, b] = hslToRgb(hue, Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y)));
      return srgbToOklch(r, g, b, clampedAlpha);
    }
    case 'oklch': {
      const l = component(first, 1);
      const c = component(second, 0.4);
      const h = component(third, 360, true);
      if (l === null || c === null || h === null) return null;
      return { l, c: Math.max(0, c), h: ((h % 360) + 360) % 360, alpha: clampedAlpha };
    }
    case 'oklab': {
      const l = component(first, 1);
      const a = component(second, 0.4);
      const b = component(third, 0.4);
      if (l === null || a === null || b === null) return null;
      return oklabToOklch(l, a, b, clampedAlpha);
    }
    default:
      return null;
  }
}
