import { describe, expect, it } from 'vitest';
import { boxShorthand, stylesInline, summarizeStyles, toHex } from '../../src/core/styles';

describe('toHex', () => {
  it('converts rgb/rgba', () => {
    expect(toHex('rgb(34, 34, 34)')).toBe('#222222');
    expect(toHex('rgba(0, 0, 0, 0)')).toBe('transparent');
    expect(toHex('rgba(255, 0, 0, 0.5)')).toBe('#ff0000 @50%');
    expect(toHex('rgb(255 0 0 / 25%)')).toBe('#ff0000 @25%');
    expect(toHex('red')).toBe('red');
  });
});

describe('boxShorthand', () => {
  it('collapses like CSS shorthand', () => {
    expect(boxShorthand('0px', '0px', '0px', '0px')).toBe('');
    expect(boxShorthand('8px', '8px', '8px', '8px')).toBe('8px');
    expect(boxShorthand('8px', '16px', '8px', '16px')).toBe('8px 16px');
    expect(boxShorthand('24px', '0px', '8px', '0px')).toBe('24px 0 8px');
    expect(boxShorthand('1px', '2px', '3px', '4px')).toBe('1px 2px 3px 4px');
  });
});

describe('summarizeStyles', () => {
  const raw = {
    display: 'block', 'font-family': '"Georgia", serif', 'font-size': '44px', 'font-weight': '700', 'font-style': 'normal',
    'line-height': '50.6px', 'letter-spacing': 'normal', 'text-transform': 'none', 'text-align': 'start',
    color: 'rgb(34, 34, 34)', 'background-color': 'rgba(0, 0, 0, 0)', 'background-image': 'none', opacity: '1',
    'padding-top': '0px', 'padding-right': '0px', 'padding-bottom': '0px', 'padding-left': '0px',
    'margin-top': '24px', 'margin-right': '0px', 'margin-bottom': '8px', 'margin-left': '0px',
    'border-top-width': '0px', 'border-right-width': '0px', 'border-bottom-width': '0px', 'border-left-width': '0px',
    'border-top-style': 'none', 'border-top-color': 'rgb(0,0,0)', 'border-radius': '0px', 'box-shadow': 'none', gap: 'normal',
    width: '672px', height: '50.5px',
  };
  it('keeps what matters and drops defaults', () => {
    const s = summarizeStyles(raw);
    expect(s).toEqual({ display: 'block', font: '700 44px/1.15 Georgia', color: '#222222', margin: '24px 0 8px', size: '672×51' });
    expect(stylesInline(s)).toBe('display: block · font: 700 44px/1.15 Georgia · color: #222222 · margin: 24px 0 8px · size: 672×51');
  });
  it('reports borders, radius and background', () => {
    const s = summarizeStyles({
      ...raw, 'background-color': 'rgb(255, 255, 255)', 'border-top-width': '1px', 'border-right-width': '1px',
      'border-bottom-width': '1px', 'border-left-width': '1px', 'border-top-style': 'solid', 'border-top-color': 'rgb(221, 221, 221)',
      'border-radius': '10px',
    });
    expect(s.background).toBe('#ffffff');
    expect(s.border).toBe('1px solid #dddddd');
    expect(s.radius).toBe('10px');
  });
});
