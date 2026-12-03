/**
 * Fluid stage geometry.
 *
 * The screens are drawn in 1440×900 design pixels. To fill wide windows the stage gets wider
 * (by `kx`) instead of leaving bars on the sides: every horizontal position and width written in
 * design pixels is stretched by `kx`, while text, heights and vertical positions stay as designed,
 * so cursors still land on the rows they point at. App sets `geo` before each render.
 */
export const geo = { kx: 1 };

export const DESIGN_W = 1440;
export const DESIGN_H = 900;
/** Wider than this (about 32:9) the stage stops stretching and is centred instead. */
export const MAX_KX = 1.75;

/** Stretches a design-pixel x position or width. */
export const gx = (n: number) => Math.round(n * geo.kx * 10) / 10;

const H_PROPS = /(^|[;\s{])(left|right|width|min-width|max-width)\s*:\s*(-?[\d.]+)px/g;

/** Rewrites the horizontal `left/right/width` pixel values of a CSS string for the current stage width. */
export function fit(css: string): string {
  if (geo.kx === 1) return css;
  return css.replace(H_PROPS, (_m, pre: string, prop: string, v: string) => `${pre}${prop}: ${gx(+v)}px`);
}

/** Stage scale and stretch for a window size. */
export function layoutFor(vw: number, vh: number) {
  const scale = Math.min(vw / DESIGN_W, vh / DESIGN_H);
  const kx = Math.min(MAX_KX, Math.max(1, vw / scale / DESIGN_W));
  return { scale, kx, stageH: vh / scale };
}
