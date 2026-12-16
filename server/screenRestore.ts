import { GoogleGenAI, Type } from '@google/genai';
import sharp from 'sharp';
import { generateGeminiWithFallback } from './geminiRetry.ts';
import type { PinPresentationMedium } from './pinStyles.ts';

export interface Point2D {
  x: number;
  y: number;
}

export interface ExtractedScreen {
  screenBuf: Buffer;
  orientation: 'portrait' | 'landscape' | 'square';
  aspectRatio: number;
  isDeviceMockup: boolean;
}

function solveHomography(src: Point2D[], dst: Point2D[]): number[] {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i];
    const { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const n = 8;
  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(A[r][col]) > Math.abs(A[maxRow][col])) {
        maxRow = r;
      }
    }
    [A[col], A[maxRow]] = [A[maxRow], A[col]];
    [b[col], b[maxRow]] = [b[maxRow], b[col]];

    const pivot = A[col][col];
    if (Math.abs(pivot) < 1e-10) {
      return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    }
    for (let r = col + 1; r < n; r++) {
      const f = A[r][col] / pivot;
      for (let c = col; c < n; c++) {
        A[r][c] -= f * A[col][c];
      }
      b[r] -= f * b[col];
    }
  }

  const h = new Array<number>(9).fill(0);
  h[8] = 1;
  for (let r = n - 1; r >= 0; r--) {
    let sum = b[r];
    for (let c = r + 1; c < n; c++) {
      sum -= A[r][c] * h[c];
    }
    h[r] = sum / A[r][r];
  }
  return h;
}

function applyH(H: number[], x: number, y: number): Point2D {
  const w = H[6] * x + H[7] * y + H[8];
  if (Math.abs(w) < 1e-8) return { x: -9999, y: -9999 };
  return {
    x: (H[0] * x + H[1] * y + H[2]) / w,
    y: (H[3] * x + H[4] * y + H[5]) / w,
  };
}

function fitLine(pts: Point2D[]): { a: number; b: number; c: number } | null {
  if (pts.length < 5) return null;
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= pts.length;
  my /= pts.length;

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of pts) {
    const dx = p.x - mx;
    const dy = p.y - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }

  const trace = sxx + syy;
  const det = sxx * syy - sxy * sxy;
  const disc = Math.sqrt(Math.max(0, (trace * trace) / 4 - det));
  const lambdaMin = trace / 2 - disc;

  let a = sxy;
  let b = lambdaMin - sxx;
  if (Math.hypot(a, b) < 1e-6) {
    a = lambdaMin - syy;
    b = sxy;
  }
  const norm = Math.hypot(a, b) || 1;
  a /= norm;
  b /= norm;
  const c = -(a * mx + b * my);
  return { a, b, c };
}

function intersectLines(
  l1: { a: number; b: number; c: number },
  l2: { a: number; b: number; c: number }
): Point2D | null {
  const d = l1.a * l2.b - l2.a * l1.b;
  if (Math.abs(d) < 1e-5) return null;
  return {
    x: (l1.b * l2.c - l2.b * l1.c) / d,
    y: (l2.a * l1.c - l1.a * l2.c) / d,
  };
}

function snapQuadToBezelEdges(
  rgbData: Buffer,
  w: number,
  h: number,
  quadNorm: Point2D[]
): Point2D[] {
  const quad = quadNorm.map((p) => ({
    x: (p.x / 1000) * w,
    y: (p.y / 1000) * h,
  }));
  const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4;
  const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4;

  const lumaAt = (x: number, y: number): number => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= w || iy < 0 || iy >= h) return -1;
    const idx = (iy * w + ix) * 4;
    return 0.299 * rgbData[idx] + 0.587 * rgbData[idx + 1] + 0.114 * rgbData[idx + 2];
  };

  const edgeLines: Array<{ a: number; b: number; c: number }> = [];

  for (let e = 0; e < 4; e++) {
    const p1 = quad[e];
    const p2 = quad[(e + 1) % 4];
    const ex = p2.x - p1.x;
    const ey = p2.y - p1.y;
    const len = Math.hypot(ex, ey) || 1;
    let nx = ey / len;
    let ny = -ex / len;
    const midX = (p1.x + p2.x) / 2;
    const midY = (p1.y + p2.y) / 2;
    if ((midX - cx) * nx + (midY - cy) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }

    const candidates: Array<{ pt: Point2D; offset: number }> = [];
    for (let s = 0; s < 17; s++) {
      const t = 0.14 + (0.72 * s) / 16;
      const bx = p1.x + ex * t;
      const by = p1.y + ey * t;
      if (bx < 4 || bx > w - 5 || by < 4 || by > h - 5) continue;

      let chosenOffset: number | null = null;
      let bestDrop = 0;

      // Scan from inside screen (-20) out to bezel (+28); prefer the outer dark-bezel transition
      for (let d = -20; d <= 28; d++) {
        const lIn1 = lumaAt(bx + nx * (d - 3), by + ny * (d - 3));
        const lIn2 = lumaAt(bx + nx * (d - 1), by + ny * (d - 1));
        const lOut1 = lumaAt(bx + nx * (d + 1), by + ny * (d + 1));
        const lOut2 = lumaAt(bx + nx * (d + 3), by + ny * (d + 3));
        if (lIn1 < 0 || lOut2 < 0) continue;

        const inner = (lIn1 + lIn2) / 2;
        const outer = (lOut1 + lOut2) / 2;
        const drop = inner - outer;
        if (inner > 92 && outer < 78 && drop > 40) {
          if (chosenOffset === null || d > chosenOffset || drop > bestDrop + 25) {
            bestDrop = drop;
            chosenOffset = d;
          }
        }
      }

      if (chosenOffset !== null) {
        candidates.push({
          pt: { x: bx + nx * chosenOffset, y: by + ny * chosenOffset },
          offset: chosenOffset,
        });
      }
    }

    let line: { a: number; b: number; c: number } | null = null;
    if (candidates.length >= 6) {
      const sortedOffsets = [...candidates].sort((a, b) => a.offset - b.offset);
      const medianOffset = sortedOffsets[Math.floor(sortedOffsets.length / 2)].offset;
      const inliers = candidates
        .filter((c) => Math.abs(c.offset - medianOffset) <= 8)
        .map((c) => c.pt);
      line = fitLine(inliers);
    }

    if (!line) {
      const a = -ey / len;
      const b = ex / len;
      line = { a, b, c: -(a * p1.x + b * p1.y) };
    }
    edgeLines.push(line);
  }

  const snapped: Point2D[] = [];
  for (let i = 0; i < 4; i++) {
    const lPrev = edgeLines[(i + 3) % 4];
    const lCurr = edgeLines[i];
    const pt = intersectLines(lPrev, lCurr);
    if (pt && Math.hypot(pt.x - quad[i].x, pt.y - quad[i].y) < 48) {
      snapped.push(pt);
    } else {
      snapped.push(quad[i]);
    }
  }

  return snapped.map((p) => ({
    x: (p.x / w) * 1000,
    y: (p.y / h) * 1000,
  }));
}

function snapQuadToPaperEdges(
  rgbData: Buffer,
  w: number,
  h: number,
  quadNorm: Point2D[]
): Point2D[] {
  const quad = quadNorm.map((p) => ({
    x: (p.x / 1000) * w,
    y: (p.y / 1000) * h,
  }));
  const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4;
  const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4;

  const lumaAt = (x: number, y: number): number => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= w || iy < 0 || iy >= h) return -1;
    const idx = (iy * w + ix) * 4;
    return 0.299 * rgbData[idx] + 0.587 * rgbData[idx + 1] + 0.114 * rgbData[idx + 2];
  };

  const edgeLines: Array<{ a: number; b: number; c: number }> = [];

  for (let e = 0; e < 4; e++) {
    const p1 = quad[e];
    const p2 = quad[(e + 1) % 4];
    const ex = p2.x - p1.x;
    const ey = p2.y - p1.y;
    const len = Math.hypot(ex, ey) || 1;
    let nx = ey / len;
    let ny = -ex / len;
    const midX = (p1.x + p2.x) / 2;
    const midY = (p1.y + p2.y) / 2;
    if ((midX - cx) * nx + (midY - cy) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }

    const candidates: Array<{ pt: Point2D; offset: number }> = [];
    for (let s = 0; s < 17; s++) {
      const t = 0.14 + (0.72 * s) / 16;
      const bx = p1.x + ex * t;
      const by = p1.y + ey * t;
      if (bx < 4 || bx > w - 5 || by < 4 || by > h - 5) continue;

      let chosenOffset: number | null = null;
      let bestDrop = 0;

      // Scan around paper boundary for bright sheet (> 170) stepping down onto desk surface
      for (let d = -14; d <= 16; d++) {
        const lIn1 = lumaAt(bx + nx * (d - 3), by + ny * (d - 3));
        const lIn2 = lumaAt(bx + nx * (d - 1), by + ny * (d - 1));
        const lOut1 = lumaAt(bx + nx * (d + 1), by + ny * (d + 1));
        const lOut2 = lumaAt(bx + nx * (d + 3), by + ny * (d + 3));
        if (lIn1 < 0 || lOut2 < 0) continue;

        const inner = (lIn1 + lIn2) / 2;
        const outer = (lOut1 + lOut2) / 2;
        const drop = inner - outer;
        if (inner > 170 && drop > 36) {
          if (chosenOffset === null || drop > bestDrop) {
            bestDrop = drop;
            chosenOffset = d;
          }
        }
      }

      if (chosenOffset !== null) {
        candidates.push({
          pt: { x: bx + nx * chosenOffset, y: by + ny * chosenOffset },
          offset: chosenOffset,
        });
      }
    }

    let line: { a: number; b: number; c: number } | null = null;
    if (candidates.length >= 6) {
      const sortedOffsets = [...candidates].sort((a, b) => a.offset - b.offset);
      const medianOffset = sortedOffsets[Math.floor(sortedOffsets.length / 2)].offset;
      const inliers = candidates
        .filter((c) => Math.abs(c.offset - medianOffset) <= 6)
        .map((c) => c.pt);
      line = fitLine(inliers);
    }

    if (!line) {
      const a = -ey / len;
      const b = ex / len;
      line = { a, b, c: -(a * p1.x + b * p1.y) };
    }
    edgeLines.push(line);
  }

  const snapped: Point2D[] = [];
  for (let i = 0; i < 4; i++) {
    const lPrev = edgeLines[(i + 3) % 4];
    const lCurr = edgeLines[i];
    const pt = intersectLines(lPrev, lCurr);
    if (pt && Math.hypot(pt.x - quad[i].x, pt.y - quad[i].y) < 24) {
      snapped.push(pt);
    } else {
      snapped.push(quad[i]);
    }
  }

  return snapped.map((p) => ({
    x: (p.x / w) * 1000,
    y: (p.y / h) * 1000,
  }));
}

function cubicWeights(t: number): [number, number, number, number] {
  const t2 = t * t;
  const t3 = t2 * t;
  return [
    -0.5 * t3 + t2 - 0.5 * t,
    1.5 * t3 - 2.5 * t2 + 1,
    -1.5 * t3 + 2 * t2 + 0.5 * t,
    0.5 * t3 - 0.5 * t2,
  ];
}

function sampleBicubic(
  data: Buffer,
  w: number,
  h: number,
  u: number,
  v: number
): [number, number, number, number] {
  const xi = Math.floor(u);
  const yi = Math.floor(v);
  const fx = Math.max(0, Math.min(1, u - xi));
  const fy = Math.max(0, Math.min(1, v - yi));
  const wx = cubicWeights(fx);
  const wy = cubicWeights(fy);

  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;

  for (let m = -1; m <= 2; m++) {
    const sy = Math.max(0, Math.min(h - 1, yi + m));
    const weightY = wy[m + 1];
    const rowOffset = sy * w;
    for (let n = -1; n <= 2; n++) {
      const sx = Math.max(0, Math.min(w - 1, xi + n));
      const weight = weightY * wx[n + 1];
      const idx = (rowOffset + sx) * 4;
      r += data[idx] * weight;
      g += data[idx + 1] * weight;
      b += data[idx + 2] * weight;
      a += data[idx + 3] * weight;
    }
  }

  return [
    Math.max(0, Math.min(255, r)),
    Math.max(0, Math.min(255, g)),
    Math.max(0, Math.min(255, b)),
    Math.max(0, Math.min(255, a)),
  ];
}

function quadArea(pts: Point2D[]): number {
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    area += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return Math.abs(area) / 2;
}

function isConvexQuad(pts: Point2D[]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % 4];
    const p2 = pts[(i + 2) % 4];
    const cross = (p1.x - p0.x) * (p2.y - p1.y) - (p1.y - p0.y) * (p2.x - p1.x);
    if (Math.abs(cross) < 1e-4) return false;
    const s = Math.sign(cross);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

function getOrientationFromRatio(ratio: number): 'portrait' | 'landscape' | 'square' {
  if (ratio < 0.92) return 'portrait';
  if (ratio > 1.08) return 'landscape';
  return 'square';
}

export async function extractSharpScreenContent(
  ai: GoogleGenAI,
  productImgBuf: Buffer
): Promise<ExtractedScreen> {
  const meta = await sharp(productImgBuf).metadata();
  const origW = meta.width || 1000;
  const origH = meta.height || 1000;
  const defaultRatio = origW / origH;

  try {
    const thumb = await sharp(productImgBuf).resize(1100, 1100, { fit: 'inside' }).png().toBuffer();
    const res = await generateGeminiWithFallback(ai, {
      contents: {
        parts: [
          { inlineData: { data: thumb.toString('base64'), mimeType: 'image/png' } },
          {
            text: `Inspect this digital product image carefully.
1. Set isDeviceMockup = true ONLY if the planner/page is shown inside a physical tablet, e-reader, phone, or laptop screen sitting on a desk/background (or inside a black-bezel device frame). Set isDeviceMockup = false if the image itself IS a flat page, printable layout, or cover graphic without a surrounding device/desk scene.
2. If isDeviceMockup = true, return normalized 0..1000 coordinates (x: 0 left to 1000 right, y: 0 top to 1000 bottom) for the 4 EXACT inner corners of the bright screen display content inside the dark bezel (topLeft, topRight, bottomRight, bottomLeft).`,
          },
        ],
      },
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            isDeviceMockup: { type: Type.BOOLEAN },
            topLeft: {
              type: Type.OBJECT,
              properties: { x: { type: Type.NUMBER }, y: { type: Type.NUMBER } },
              required: ['x', 'y'],
            },
            topRight: {
              type: Type.OBJECT,
              properties: { x: { type: Type.NUMBER }, y: { type: Type.NUMBER } },
              required: ['x', 'y'],
            },
            bottomRight: {
              type: Type.OBJECT,
              properties: { x: { type: Type.NUMBER }, y: { type: Type.NUMBER } },
              required: ['x', 'y'],
            },
            bottomLeft: {
              type: Type.OBJECT,
              properties: { x: { type: Type.NUMBER }, y: { type: Type.NUMBER } },
              required: ['x', 'y'],
            },
          },
          required: ['isDeviceMockup', 'topLeft', 'topRight', 'bottomRight', 'bottomLeft'],
        },
      },
    });

    const parsed = JSON.parse((res.text || '{}').trim()) as {
      isDeviceMockup?: boolean;
      topLeft?: Point2D;
      topRight?: Point2D;
      bottomRight?: Point2D;
      bottomLeft?: Point2D;
    };

    if (
      parsed.isDeviceMockup &&
      parsed.topLeft &&
      parsed.topRight &&
      parsed.bottomRight &&
      parsed.bottomLeft
    ) {
      const rawQuad = [parsed.topLeft, parsed.topRight, parsed.bottomRight, parsed.bottomLeft];
      const validRange = rawQuad.every(
        (p) => Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= -10 && p.x <= 1010 && p.y >= -10 && p.y <= 1010
      );
      if (validRange && isConvexQuad(rawQuad) && quadArea(rawQuad) > 60000) {
        const srcRaw = await sharp(productImgBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        const sw = srcRaw.info.width;
        const sh = srcRaw.info.height;
        const snappedNorm = snapQuadToBezelEdges(srcRaw.data, sw, sh, rawQuad);
        const srcQuad = snappedNorm.map((p) => ({ x: (p.x / 1000) * sw, y: (p.y / 1000) * sh }));

        const topW = Math.hypot(srcQuad[1].x - srcQuad[0].x, srcQuad[1].y - srcQuad[0].y);
        const botW = Math.hypot(srcQuad[2].x - srcQuad[3].x, srcQuad[2].y - srcQuad[3].y);
        const leftH = Math.hypot(srcQuad[3].x - srcQuad[0].x, srcQuad[3].y - srcQuad[0].y);
        const rightH = Math.hypot(srcQuad[2].x - srcQuad[1].x, srcQuad[2].y - srcQuad[1].y);

        const rawOutW = Math.max(1, Math.round(Math.max(topW, botW)));
        const rawOutH = Math.max(1, Math.round(Math.max(leftH, rightH)));
        const upScale = Math.max(1, Math.min(2, 920 / Math.min(rawOutW, rawOutH)));
        const outW = Math.round(rawOutW * upScale);
        const outH = Math.round(rawOutH * upScale);
        const dstRect: Point2D[] = [
          { x: 0, y: 0 },
          { x: outW - 1, y: 0 },
          { x: outW - 1, y: outH - 1 },
          { x: 0, y: outH - 1 },
        ];
        const H = solveHomography(dstRect, srcQuad);
        const out = Buffer.alloc(outW * outH * 4);

        for (let y = 0; y < outH; y++) {
          for (let x = 0; x < outW; x++) {
            const { x: u, y: v } = applyH(H, x, y);
            const [r, g, b, a] = sampleBicubic(srcRaw.data, sw, sh, u, v);
            const idx = (y * outW + x) * 4;
            out[idx] = Math.round(r);
            out[idx + 1] = Math.round(g);
            out[idx + 2] = Math.round(b);
            out[idx + 3] = Math.round(a);
          }
        }

        const rectifiedPng = await sharp(out, { raw: { width: outW, height: outH, channels: 4 } })
          .sharpen({ sigma: 0.7, m1: 0.6, m2: 1.8 })
          .png()
          .toBuffer();

        const ratio = outW / outH;
        return {
          screenBuf: rectifiedPng,
          orientation: getOrientationFromRatio(ratio),
          aspectRatio: ratio,
          isDeviceMockup: true,
        };
      }
    }
  } catch (err) {
    console.warn('[screenRestore] extractSharpScreenContent fallback:', err instanceof Error ? err.message : err);
  }

  return {
    screenBuf: productImgBuf,
    orientation: getOrientationFromRatio(defaultRatio),
    aspectRatio: defaultRatio,
    isDeviceMockup: false,
  };
}

export async function restoreSharpScreenOntoScene(
  ai: GoogleGenAI,
  targetSceneBuf: Buffer,
  extracted: ExtractedScreen,
  medium: PinPresentationMedium = 'tablet',
  options?: { allowFullFrame?: boolean }
): Promise<{ restored: boolean; buf: Buffer; reason?: string }> {
  const isPaper = medium === 'paper';
  const allowFullFrame = options?.allowFullFrame === true;
  const detectPrompt = isPaper
    ? `Locate the primary crisp white/cream printed paper sheet (A4 / US Letter printable page) resting flat on the desk in this 2:3 studio photograph.
- Set found = true ONLY if a single flat printed paper sheet is clearly visible (NOT a tablet or iPad screen).
- Set occluded = true if a hand, finger, pen, cup, plant leaf, binder clip, or any object overlaps or covers ANY part of the paper sheet face or edges.
- Return normalized 0..1000 coordinates (x: 0 left to 1000 right, y: 0 top to 1000 bottom) for the 4 EXACT outer corners of the paper sheet (topLeft, topRight, bottomRight, bottomLeft).`
    : `Locate the primary digital tablet or e-reader screen in this 2:3 studio photograph.
- Set found = true if a large tablet/e-reader screen is clearly visible.
- Set occluded = true ONLY if a hand, finger, stylus, plant leaf, or cup physically sits IN FRONT OF and covers part of the screen face itself (a slim bottom stand holding only the bottom metal edge does NOT count as occluded).
- Return normalized 0..1000 coordinates (x: 0 left to 1000 right, y: 0 top to 1000 bottom) for the 4 EXACT inner corners of the lit display area tightly INSIDE the dark bezel (topLeft, topRight, bottomRight, bottomLeft).`;

  try {
    const thumb = await sharp(targetSceneBuf).resize(1000, 1500, { fit: 'inside' }).png().toBuffer();
    const res = await generateGeminiWithFallback(ai, {
      contents: {
        parts: [
          { inlineData: { data: thumb.toString('base64'), mimeType: 'image/png' } },
          {
            text: detectPrompt,
          },
        ],
      },
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            found: { type: Type.BOOLEAN },
            occluded: { type: Type.BOOLEAN },
            topLeft: {
              type: Type.OBJECT,
              properties: { x: { type: Type.NUMBER }, y: { type: Type.NUMBER } },
              required: ['x', 'y'],
            },
            topRight: {
              type: Type.OBJECT,
              properties: { x: { type: Type.NUMBER }, y: { type: Type.NUMBER } },
              required: ['x', 'y'],
            },
            bottomRight: {
              type: Type.OBJECT,
              properties: { x: { type: Type.NUMBER }, y: { type: Type.NUMBER } },
              required: ['x', 'y'],
            },
            bottomLeft: {
              type: Type.OBJECT,
              properties: { x: { type: Type.NUMBER }, y: { type: Type.NUMBER } },
              required: ['x', 'y'],
            },
          },
          required: ['found', 'occluded', 'topLeft', 'topRight', 'bottomRight', 'bottomLeft'],
        },
      },
    });

    const parsed = JSON.parse((res.text || '{}').trim()) as {
      found?: boolean;
      occluded?: boolean;
      topLeft?: Point2D;
      topRight?: Point2D;
      bottomRight?: Point2D;
      bottomLeft?: Point2D;
    };

    if (
      !parsed.found ||
      parsed.occluded ||
      !parsed.topLeft ||
      !parsed.topRight ||
      !parsed.bottomRight ||
      !parsed.bottomLeft
    ) {
      return { restored: false, buf: targetSceneBuf, reason: parsed.occluded ? 'occluded' : 'not_found' };
    }

    const rawQuad = [parsed.topLeft, parsed.topRight, parsed.bottomRight, parsed.bottomLeft];
    const minXBound = allowFullFrame ? 25 : 40;
    const maxXBound = allowFullFrame ? 975 : 960;
    const minYBound = allowFullFrame ? 30 : 40;
    const maxYBound = allowFullFrame ? 970 : 735;
    const inBounds = rawQuad.every(
      (p) =>
        Number.isFinite(p.x) &&
        Number.isFinite(p.y) &&
        p.x >= minXBound &&
        p.x <= maxXBound &&
        p.y >= minYBound &&
        p.y <= maxYBound
    );
    if (!inBounds || !isConvexQuad(rawQuad) || quadArea(rawQuad) < 75000) {
      return { restored: false, buf: targetSceneBuf, reason: 'small_or_clipped' };
    }

    const dstRaw = await sharp(targetSceneBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const dw = dstRaw.info.width;
    const dh = dstRaw.info.height;
    const dstData = Buffer.from(dstRaw.data);
    const snappedNorm = isPaper
      ? snapQuadToPaperEdges(dstRaw.data, dw, dh, rawQuad)
      : snapQuadToBezelEdges(dstRaw.data, dw, dh, rawQuad);
    const dstQuad = snappedNorm.map((p) => ({ x: (p.x / 1000) * dw, y: (p.y / 1000) * dh }));

    const targetW =
      (Math.hypot(dstQuad[1].x - dstQuad[0].x, dstQuad[1].y - dstQuad[0].y) +
        Math.hypot(dstQuad[2].x - dstQuad[3].x, dstQuad[2].y - dstQuad[3].y)) /
      2;
    const targetH =
      (Math.hypot(dstQuad[3].x - dstQuad[0].x, dstQuad[3].y - dstQuad[0].y) +
        Math.hypot(dstQuad[2].x - dstQuad[1].x, dstQuad[2].y - dstQuad[1].y)) /
      2;
    const targetRatio = targetW / Math.max(1, targetH);

    if (Math.max(extracted.aspectRatio / targetRatio, targetRatio / extracted.aspectRatio) > 1.42) {
      return { restored: false, buf: targetSceneBuf, reason: 'aspect_mismatch' };
    }

    // Fit extracted screen cleanly without stretching or clipping tabs, matching PDF page margin color
    let preparedScreenBuf = extracted.screenBuf;
    if (Math.abs(extracted.aspectRatio - targetRatio) > 0.03) {
      const sampleRaw = await sharp(extracted.screenBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const sw0 = sampleRaw.info.width;
      const sh0 = sampleRaw.info.height;
      const cornerCoords = [
        [4, 4],
        [Math.max(0, sw0 - 5), 4],
        [4, Math.max(0, sh0 - 5)],
        [Math.max(0, sw0 - 5), Math.max(0, sh0 - 5)],
      ];
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (const [cx, cy] of cornerCoords) {
        const idx = (cy * sw0 + cx) * 4;
        sr += sampleRaw.data[idx];
        sg += sampleRaw.data[idx + 1];
        sb += sampleRaw.data[idx + 2];
      }
      const padBg = {
        r: Math.round(sr / 4),
        g: Math.round(sg / 4),
        b: Math.round(sb / 4),
        alpha: 1,
      };
      const fitW = Math.max(400, Math.round(targetW * 1.4));
      const fitH = Math.max(400, Math.round(targetH * 1.4));
      preparedScreenBuf = await sharp(extracted.screenBuf)
        .resize(fitW, fitH, {
          fit: 'contain',
          background: padBg,
        })
        .png()
        .toBuffer();
    }

    const srcRaw = await sharp(preparedScreenBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const sw = srcRaw.info.width;
    const sh = srcRaw.info.height;

    // Measure ambient light level inside the AI screen to match brightness naturally
    let targetLumaSum = 0;
    let targetLumaSamples = 0;
    const screenCx = (dstQuad[0].x + dstQuad[1].x + dstQuad[2].x + dstQuad[3].x) / 4;
    const screenCy = (dstQuad[0].y + dstQuad[1].y + dstQuad[2].y + dstQuad[3].y) / 4;
    for (let dy = -30; dy <= 30; dy += 10) {
      for (let dx = -30; dx <= 30; dx += 10) {
        const sx = Math.round(screenCx + dx);
        const sy = Math.round(screenCy + dy);
        if (sx >= 0 && sx < dw && sy >= 0 && sy < dh) {
          const idx = (sy * dw + sx) * 4;
          const lum = 0.299 * dstData[idx] + 0.587 * dstData[idx + 1] + 0.114 * dstData[idx + 2];
          if (lum > 140) {
            targetLumaSum += lum;
            targetLumaSamples++;
          }
        }
      }
    }
    const ambientBrightness =
      targetLumaSamples >= 5
        ? isPaper
          ? Math.max(0.93, Math.min(1.0, (targetLumaSum / targetLumaSamples) / 238))
          : Math.max(0.90, Math.min(0.98, (targetLumaSum / targetLumaSamples) / 235))
        : isPaper
        ? 0.97
        : 0.96;

    const srcRect: Point2D[] = [
      { x: 0, y: 0 },
      { x: sw - 1, y: 0 },
      { x: sw - 1, y: sh - 1 },
      { x: 0, y: sh - 1 },
    ];
    const H = solveHomography(dstQuad, srcRect);

    const minX = Math.max(0, Math.floor(Math.min(...dstQuad.map((p) => p.x))) - 2);
    const maxX = Math.min(dw - 1, Math.ceil(Math.max(...dstQuad.map((p) => p.x))) + 2);
    const minY = Math.max(0, Math.floor(Math.min(...dstQuad.map((p) => p.y))) - 2);
    const maxY = Math.min(dh - 1, Math.ceil(Math.max(...dstQuad.map((p) => p.y))) + 2);
    const cornerR = isPaper ? Math.min(sw, sh) * 0.002 : Math.min(sw, sh) * 0.015;

    const isInsideRoundedSrc = (u: number, v: number): boolean => {
      if (u < 0 || u > sw - 1 || v < 0 || v > sh - 1) return false;
      const dx = u < cornerR ? cornerR - u : u > sw - 1 - cornerR ? u - (sw - 1 - cornerR) : 0;
      const dy = v < cornerR ? cornerR - v : v > sh - 1 - cornerR ? v - (sh - 1 - cornerR) : 0;
      if (dx > 0 && dy > 0 && Math.hypot(dx, dy) > cornerR) return false;
      return true;
    };

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let insideCount = 0;
        let uAvg = 0;
        let vAvg = 0;

        for (const oy of [-0.25, 0.25]) {
          for (const ox of [-0.25, 0.25]) {
            const { x: u, y: v } = applyH(H, x + ox, y + oy);
            if (isInsideRoundedSrc(u, v)) {
              const [r, g, b] = sampleBicubic(srcRaw.data, sw, sh, u, v);
              rSum += r;
              gSum += g;
              bSum += b;
              uAvg += u;
              vAvg += v;
              insideCount++;
            }
          }
        }

        if (insideCount > 0) {
          const idx = (y * dw + x) * 4;
          const alpha = insideCount / 4;
          const uNorm = uAvg / insideCount / sw;
          const vNorm = vAvg / insideCount / sh;
          const edgeDist = Math.min(uNorm, 1 - uNorm, vNorm, 1 - vNorm);
          const bezelShade =
            !isPaper && edgeDist < 0.012
              ? ambientBrightness * (0.91 + (edgeDist / 0.012) * 0.09)
              : ambientBrightness;

          dstData[idx] = Math.round(dstData[idx] * (1 - alpha) + (rSum / insideCount) * bezelShade * alpha);
          dstData[idx + 1] = Math.round(dstData[idx + 1] * (1 - alpha) + (gSum / insideCount) * bezelShade * alpha);
          dstData[idx + 2] = Math.round(dstData[idx + 2] * (1 - alpha) + (bSum / insideCount) * bezelShade * alpha);
        }
      }
    }

    const outPng = await sharp(dstData, { raw: { width: dw, height: dh, channels: 4 } }).png().toBuffer();
    return { restored: true, buf: outPng };
  } catch (err) {
    console.warn('[screenRestore] restoreSharpScreenOntoScene error:', err instanceof Error ? err.message : err);
    return { restored: false, buf: targetSceneBuf, reason: 'error' };
  }
}
