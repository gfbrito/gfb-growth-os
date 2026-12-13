// Cores do balão do atendente. Os hex espelham os tokens de index.css.
export const AGENT_BUBBLE_BG_HEX = '#10B981';
export const AGENT_BUBBLE_TEXT_HEX = '#02120A';
export const AGENT_BUBBLE_BG = 'var(--accent-green)';
export const AGENT_BUBBLE_TEXT = 'var(--text-inverse)';

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h, 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

// Razão de contraste WCAG entre duas cores hex.
export function contrastRatio(hexA: string, hexB: string): number {
  const [a, b] = [luminance(hexA), luminance(hexB)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
