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
1. HUMAN HANDS, FINGERS, OR FACES WITH ANY FLAW: Any hand/wrist/finger that looks plastic, AI-generated, claw-like, awkwardly posed, hovering unnaturally over a book/tablet, holding the bezel awkwardly, or having strange thumb/knuckle proportions (unless completely seamless photorealistic quality), OR any human face/head.
2. BIZARRE OR UNNATURAL PROPS / BACKGROUND ARTIFACTS: Strange hallucinated food or drinks (e.g., floating white lumps/marshmallows/berries in a cup), broken/warped pens, crooked random wood sticks, weird wall/counter seams at the top edge, or busy desk clutter touching the tablet.
3. CLIPPED TABLET SCREEN CONTENT OR BROKEN DEVICE: Two overlapping tablets, a pasted screen rectangle on a crooked tablet, planner page tabs/headings cut off at the right/left/top bezel edge, squashed/stretched aspect ratio, or tablet edge cut off by the photo border.
4. TEXT CUTOFF, GIBBERISH, OR BOTTOM-RIGHT COLLISION: Any bottom white headline or subtitle text cut off mid-word, extending into the far bottom-right corner (rightmost 18% of bottom 15%, where Pinterest's visual search button covers text), colliding with the tablet bezel, OR any AI gibberish/scrambled letters on props/notebooks.

Only score 8-10 and set approved = true if the photograph looks clean, editorial-magazine quality, properly framed, completely artifact-free, and 100% ready to publish on Pinterest. Return strictly valid JSON.`,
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
