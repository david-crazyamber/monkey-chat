export const SIDEBAR_W = 240;
export const STRIP_W = 380;
export const DOCK_GAP = 8;
export const DOCK_TOP = 12;
export const SLOT_PAD = 3;

export interface SlotCardRect {
  channelId: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function computeSlotRects(ids: string[], iw: number, ih: number): SlotCardRect[] {
  const n = Math.max(1, ids.length);
  const availH = Math.max(60, ih - DOCK_TOP * 2 - DOCK_GAP * (n - 1));
  let cardW = STRIP_W - 8;
  let cardH = (cardW * 9) / 16;
  if (cardH * n > availH) {
    cardH = Math.max(50, availH / n);
    cardW = (cardH * 16) / 9;
  }
  const stripLeft = Math.max(0, iw - SIDEBAR_W - STRIP_W);
  const x = stripLeft + (STRIP_W - cardW) / 2;
  return ids.map((channelId, i) => ({
    channelId,
    x,
    y: DOCK_TOP + i * (cardH + DOCK_GAP),
    w: cardW,
    h: cardH,
  }));
}
