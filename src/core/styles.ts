// Compact summary of an element's computed styles, so a request like "make it
// a bit bigger" comes with the current value ("font: 700 44px/1.15 Georgia").
// Pure: takes the raw computed values, returns a small, readable map.

export const STYLE_PROPS = [
  'display', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-transform',
  'text-align', 'color', 'background-color', 'background-image', 'opacity',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'border-top-style', 'border-top-color', 'border-radius', 'box-shadow', 'gap',
  'width', 'height',
] as const;

export function toHex(color: string): string {
  const m = color.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/);
  if (!m) return color;
  let a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  if (a === 0) return 'transparent';
  const hex = '#' + [m[1], m[2], m[3]].map((v) => Math.round(Number(v)).toString(16).padStart(2, '0')).join('');
  a = Math.round(a * 100) / 100;
  return a < 1 ? `${hex} @${Math.round(a * 100)}%` : hex;
}

/** "24px 0px 8px 0px" → "24px 0 8px"; all zero → "" */
export function boxShorthand(t: string, r: string, b: string, l: string): string {
  const z = (v: string) => (parseFloat(v) === 0 ? '0' : v);
  const [T, R, B, L] = [t, r, b, l].map(z);
  if (T === '0' && R === '0' && B === '0' && L === '0') return '';
  if (T === B && R === L) return T === R ? T : `${T} ${R}`;
  if (R === L) return `${T} ${R} ${B}`;
  return `${T} ${R} ${B} ${L}`;
}

function firstFamily(f: string): string {
  return (f.split(',')[0] ?? '').trim().replace(/^["']|["']$/g, '');
}

export function summarizeStyles(raw: Record<string, string>): Record<string, string> {
  const g = (k: string) => raw[k] ?? '';
  const out: Record<string, string> = {};
  out.display = g('display');
  const lh = g('line-height');
  const fs = g('font-size');
  let line = lh;
  if (lh.endsWith('px') && fs.endsWith('px')) line = String(Math.round((parseFloat(lh) / parseFloat(fs)) * 100) / 100);
  const style = g('font-style') === 'italic' ? 'italic ' : '';
  out.font = `${style}${g('font-weight')} ${fs}${lh && lh !== 'normal' ? '/' + line : ''} ${firstFamily(g('font-family'))}`.trim();
  out.color = toHex(g('color'));
  const bg = toHex(g('background-color'));
  if (bg && bg !== 'transparent') out.background = bg;
  if (g('background-image') && g('background-image') !== 'none') out['background-image'] = g('background-image').slice(0, 80);
  const pad = boxShorthand(g('padding-top'), g('padding-right'), g('padding-bottom'), g('padding-left'));
  if (pad) out.padding = pad;
  const mar = boxShorthand(g('margin-top'), g('margin-right'), g('margin-bottom'), g('margin-left'));
  if (mar) out.margin = mar;
  const bw = [g('border-top-width'), g('border-right-width'), g('border-bottom-width'), g('border-left-width')];
  if (bw.some((w) => parseFloat(w) > 0)) {
    out.border = bw.every((w) => w === bw[0])
      ? `${bw[0]} ${g('border-top-style')} ${toHex(g('border-top-color'))}`
      : `widths ${boxShorthand(bw[0], bw[1], bw[2], bw[3])} ${g('border-top-style')} ${toHex(g('border-top-color'))}`;
  }
  const radius = g('border-radius');
  if (radius && parseFloat(radius) !== 0) out.radius = radius;
  const shadow = g('box-shadow');
  if (shadow && shadow !== 'none') out.shadow = shadow.length > 80 ? shadow.slice(0, 79) + '…' : shadow;
  const gap = g('gap');
  if (gap && gap !== 'normal' && parseFloat(gap) !== 0) out.gap = gap;
  const ta = g('text-align');
  if (ta && ta !== 'start' && ta !== 'left') out['text-align'] = ta;
  const ls = g('letter-spacing');
  if (ls && ls !== 'normal' && parseFloat(ls) !== 0) out['letter-spacing'] = ls;
  const tt = g('text-transform');
  if (tt && tt !== 'none') out['text-transform'] = tt;
  const op = g('opacity');
  if (op && op !== '1') out.opacity = op;
  const w = g('width'), h = g('height');
  if (w && h) out.size = `${Math.round(parseFloat(w))}×${Math.round(parseFloat(h))}`;
  return out;
}

export function stylesInline(s: Record<string, string>): string {
  return Object.entries(s).map(([k, v]) => `${k}: ${v}`).join(' · ');
}
