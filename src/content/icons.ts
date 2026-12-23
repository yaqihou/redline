// Small monochrome line icons (24×24, stroke = currentColor). Built with
// createElementNS rather than innerHTML, so pages with Trusted Types still work.

const SVG = 'http://www.w3.org/2000/svg';

const PATHS = {
  text: 'M5 6V5h14v1M12 5v14M9 19h6',
  element: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  relate: 'M5 18c1-7 5-11 12-11M13 3.5 17 7l-4 3.5',
  note: 'M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h4',
  list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  copy: 'M9 9h10v11H9zM15 9V4H5v11h4',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  close: 'M6 6l12 12M18 6 6 18',
  comment: 'M4 5h16v11h-9l-5 4v-4H4z',
  delete: 'M9 6h11v12H9l-5-6zM12 9.5l5 5M17 9.5l-5 5',
  replace: 'M14 5l5 5-10 10H4v-5zM12 7l5 5',
  insert: 'M12 5v14M5 12h14',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  jump: 'M7 17 17 7M9 7h8v8',
  edit: 'M14 5l5 5-10 10H4v-5z',
  collapse: 'M9 6l6 6-6 6',
  minimize: 'M6 12h12',
  save: 'M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14',
  caret: 'M9 4h6M9 20h6M12 4v16',
  chevron: 'M7 14.5l5-5 5 5',
  send: 'M21 3 10 14M21 3l-7 18-4-7-7-4z',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName, size = 16): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `ic ic-${name}`);
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', PATHS[name]);
  svg.append(p);
  return svg;
}
