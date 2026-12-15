import { GoogleGenAI, Type } from '@google/genai';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import { PINS_DIR } from './db.ts';
import { generateGeminiWithFallback } from './geminiRetry.ts';
import type { PinPresentationMedium } from './pinStyles.ts';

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
  expectedHeadline?: string,
  medium: PinPresentationMedium = 'tablet'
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

  const isPaper = medium === 'paper';
  const defectRules = isPaper
    ? `2. EXTRA TABLETS, EXTRA PAGES, OR BIZARRE PROPS: ANY tablet, iPad, phone, laptop, or stylus visible in the scene (this is a PRINTED PAPER printable pin, NOT a tablet mockup!), a second open notebook/paper with AI gibberish text, strange hallucinated food/lumps in a cup, broken/warped pens, awkward wall/counter seams, or props overlapping the main printed sheet.
3. CLIPPED PAPER CONTENT OR CORRUPTED PRINT: Duplicated or garbled words inside the printed page (e.g. "Daily Daily"), page headings/margins cut off at the paper edge, stretched aspect ratio, messy creases/tears, or the printed sheet colliding with the bottom headline text.`
    : `2. EXTRA TABLETS, PRINTED PAGES, OR BIZARRE PROPS: A second tablet/phone/screen visible behind the main tablet, an open notebook or paper sheet with AI gibberish text, strange hallucinated food/lumps in a cup, broken/warped pens, awkward wall/counter seams, or props overlapping the main tablet.
3. CLIPPED TABLET SCREEN CONTENT OR BROKEN DEVICE: Duplicated or garbled words inside the screen (e.g. "Daily Daily"), planner headings/tabs cut off at the bezel edge, stretched aspect ratio, or the tablet colliding with the bottom headline text.`;

  try {
    const thumb = await sharp(pinBuffer).resize(840, 1260, { fit: 'inside' }).png().toBuffer();
    const res = await generateGeminiWithFallback(ai, {
      contents: {
        parts: [
          { inlineData: { data: thumb.toString('base64'), mimeType: 'image/png' } },
          {
            text: `You are an uncompromising Pinterest creative director auditing a generated 1000x1500 digital product pin for "${productName}"${
              expectedHeadline ? ` (expected bottom headline: "${expectedHeadline}")` : ''
            }.

FAIL this image immediately (approved = false, score <= 5) if you spot ANY of these visual defects:
1. ANY HUMAN HANDS, FINGERS, WRISTS, OR FACES: Reject immediately if any human hand, finger, arm, sleeve, or face appears anywhere in the photo.
${defectRules}
4. MISSING TITLE, TEXT CUTOFF, GIBBERISH, OR BOTTOM-RIGHT COLLISION: Any missing headline title (no clear readable headline visible when expectedHeadline is provided), bottom white headline or subtitle text cut off mid-word, extending into the far bottom-right corner (rightmost 18% of bottom 15%, where Pinterest's visual search button covers text), OR any AI gibberish letters anywhere in the scene.

Only score 8-10 and set approved = true if the photograph looks clean, editorial-magazine quality, properly framed, clearly shows the sharp real product page and headline title, has zero hands and zero stray artifacts, and is 100% ready to publish on Pinterest. Return strictly valid JSON.`,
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
    const approved = Boolean(parsed.approved) && score >= 8;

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
