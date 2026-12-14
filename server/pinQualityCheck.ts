import { GoogleGenAI, Type } from '@google/genai';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import { PINS_DIR } from './db.ts';
import { generateGeminiWithFallback } from './geminiRetry.ts';

export interface PinQualityReport {
  approved: boolean;
  score: number;
  issues: string[];
  summary: string;
  checkedWithAi: boolean;
}

export function readPinFileBuffer(imagePath: string): Buffer | null {
  try {
    const cleanPath = imagePath.split('?')[0];
    const filename = path.basename(cleanPath);
    const resolved = path.resolve(PINS_DIR, filename);
    if (!resolved.startsWith(PINS_DIR + path.sep) || !fs.existsSync(resolved)) {
      return null;
    }
    return fs.readFileSync(resolved);
  } catch {
    return null;
  }
}

async function checkBasicImageIntegrity(pinBuffer: Buffer): Promise<{ ok: boolean; reason?: string }> {
  try {
    const meta = await sharp(pinBuffer).metadata();
    if (!meta.width || !meta.height || meta.width < 400 || meta.height < 600) {
      return { ok: false, reason: 'Image dimensions are too small or corrupted.' };
    }
    const stats = await sharp(pinBuffer).stats();
    const avgStdev =
      stats.channels.slice(0, 3).reduce((acc, ch) => acc + ch.stdev, 0) /
      Math.max(1, Math.min(3, stats.channels.length));
    if (avgStdev < 8) {
      return { ok: false, reason: 'Rendered image appears blank or flat.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: 'Invalid or unreadable image buffer.' };
  }
}

export async function inspectPinImageQuality(
  ai: GoogleGenAI | null,
  pinBuffer: Buffer,
  productName: string,
  expectedHeadline?: string
): Promise<PinQualityReport> {
  const integrity = await checkBasicImageIntegrity(pinBuffer);
  if (!integrity.ok) {
    return {
      approved: false,
      score: 1,
      issues: [integrity.reason || 'Corrupted or blank image'],
      summary: integrity.reason || 'Corrupted or blank image.',
      checkedWithAi: false,
    };
  }

  if (!ai) {
    return {
      approved: true,
      score: 7,
      issues: [],
      summary: 'Passed basic image integrity check (Gemini Vision unavailable).',
      checkedWithAi: false,
    };
  }

  try {
    const thumb = await sharp(pinBuffer).resize(640, 960, { fit: 'inside' }).png().toBuffer();
    const res = await generateGeminiWithFallback(ai, {
      contents: {
        parts: [
          { inlineData: { data: thumb.toString('base64'), mimeType: 'image/png' } },
          {
            text: `You are a strict Pinterest visual quality inspector reviewing a generated 1000x1500 digital product pin for "${productName}"${
              expectedHeadline ? ` (expected bottom headline: "${expectedHeadline}")` : ''
            }.

Inspect the image carefully and FAIL it (approved = false, score <= 5) if ANY of these defects appear:
1. DOUBLE OR BROKEN TABLET / DEVICE: Two overlapping tablets/frames, a flat screen rectangle pasted weirdly over a skewed tablet, cut-off/half-rendered device, or planner screen misaligned/spilling outside the tablet bezel.
2. DISTORTED HANDS OR UNWANTED FACES: Extra fingers, melted/warped hands, creepy anatomy, or a human face/head shown.
3. GARBLED AI GIBBERISH TEXT OR WATERMARKS: Scrambled nonsense letters on the tablet screen, notebooks, desk props, or background (note: clean crisp white headline/description typography inside the dark bottom editorial banner is GOOD and expected).
4. UNREADABLE OR COLLIDING LAYOUT: Headline/description text cut off, overlapping on top of the tablet screen content, severe visual artifacts, blurry/low-quality smudge, or an unrelated/empty scene with no planner/product showcase.

Rate overall Pinterest publish-readiness from 1 to 10 (7+ means clean, realistic, cohesive, and ready to publish). Return strictly valid JSON.`,
          },
        ],
      },
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            approved: { type: Type.BOOLEAN },
            score: { type: Type.INTEGER },
            issues: { type: Type.ARRAY, items: { type: Type.STRING } },
            summary: { type: Type.STRING },
          },
          required: ['approved', 'score', 'issues', 'summary'],
        },
      },
    });

    const raw = (res.text ?? '')
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const parsed = JSON.parse(raw) as {
      approved?: boolean;
      score?: number;
      issues?: string[];
      summary?: string;
    };

    const score = Math.max(1, Math.min(10, Math.round(Number(parsed.score ?? 5))));
    const issues = Array.isArray(parsed.issues) ? parsed.issues.map(String).filter(Boolean).slice(0, 5) : [];
    const approved = Boolean(parsed.approved) && score >= 7;

    return {
      approved,
      score,
      issues,
      summary: String(parsed.summary || (approved ? 'Image looks clean and publish-ready.' : 'Visual defect detected.')),
      checkedWithAi: true,
    };
  } catch (err) {
    console.warn('[pinQualityCheck] Vision QA skipped:', err instanceof Error ? err.message : err);
    return {
      approved: true,
      score: 7,
      issues: [],
      summary: 'Passed basic integrity check (AI vision check temporarily unavailable).',
      checkedWithAi: false,
    };
  }
}
