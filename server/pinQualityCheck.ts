import { GoogleGenAI, Type } from '@google/genai';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import { PINS_DIR } from './db.ts';
import { generateGeminiWithFallback } from './geminiRetry.ts';
import type { PinPresentationMedium, PromotionalStyleMode } from './pinStyles.ts';

export interface PinQualityReport {
  approved: boolean;
  score: number;
  issues: string[];
  summary: string;
  checkedWithAi: boolean;
}

export interface PinQualityCheckOptions {
  styleMode?: PromotionalStyleMode;
  allowHumanHands?: boolean;
  expectBottomHeadline?: boolean;
  customPromptHint?: string | null;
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

function buildQualityInspectionPrompt(
  productName: string,
  expectedHeadline: string | undefined,
  medium: PinPresentationMedium,
  options?: PinQualityCheckOptions
): string {
  const styleMode = options?.styleMode ?? 'minimalist_ad';
  const allowHumanHands = options?.allowHumanHands ?? styleMode === 'lifestyle_mockup';
  const expectBottomHeadline = options?.expectBottomHeadline ?? styleMode === 'minimalist_ad';
  const isPaper = medium === 'paper';

  if (styleMode === 'lifestyle_mockup') {
    return `You are a Pinterest creative director auditing a generated 1000x1500 REALISTIC LIFESTYLE MOCKUP photograph for "${productName}".

Natural human hands holding a stylus or pen, angled camera perspectives, and desk props (coffee, plants, glasses, notebooks, stationery) ARE EXPECTED and encouraged in this style.

FAIL this image immediately (approved = false, score <= 5) ONLY if you spot these visual defects:
1. SEVERELY DEFORMED ANATOMY: Extra/merged/mangled fingers, broken wrists, or grotesque distorted hands.
2. BROKEN OR UNRECOGNIZABLE PRODUCT: No planner/tablet/page clearly visible, badly warped/melted screen, or obvious AI gibberish/nonsense text plastered across the scene.
3. COLLAGE OR WATERMARK: Split-screen collage grid, obvious stock watermarks, or severely blurry/corrupted pixels.

Only score 8-10 and set approved = true if it looks like a believable, high-resolution, attractive Etsy lifestyle product photograph with natural hand/stylus proportions and a clear planner display. Return strictly valid JSON.`;
  }

  if (styleMode === 'colourful_poster') {
    return `You are a Pinterest creative director auditing a generated 1000x1500 COLOURFUL ETSY PROMOTIONAL POSTER graphic for "${productName}"${
      expectedHeadline ? ` (target theme/headline: "${expectedHeadline}")` : ''
    }.

This style is an ILLUSTRATED GRAPHIC-DESIGN POSTER (with pastel pink/purple/yellow/mint/blue accents, decorative arrows/stars/hearts, paper textures, feature labels, and a central planner page) — NOT a plain desk photograph.

FAIL this image immediately (approved = false, score <= 5) ONLY if you spot these defects:
1. SEVERE AI GIBBERISH OR CORRUPTED TEXT: Unreadable garbled pseudo-letters, corrupted overlapping text blocks, or mangled headlines.
2. MISSING CENTRAL PLANNER PREVIEW OR COLLAGE MESS: No recognizable planner page showcase, or chaotic split-screen clutter with broken/warped elements.
3. POOR LEGIBILITY / BLANK REGIONS: Large blank corrupted patches, clipped central design, or obvious watermarks.

Score 8-10 and set approved = true if the poster looks like a polished, joyful, commercially attractive Etsy bestseller promotional graphic with balanced pastel design, clear planner page, and readable marketing layout. Return strictly valid JSON.`;
  }

  if (styleMode === 'page_transform') {
    return `You are a digital planner designer auditing a 1000x1500 AI-TRANSFORMED PLANNER PAGE image for "${productName}".

This image should be a single polished, commercially marketable digital planner PAGE design (upgraded typography, spacing, layout hierarchy, harmonious theme colors, subtle decorative borders/icons), NOT a desk/tablet photograph and NOT a dark marketing banner.

FAIL this image immediately (approved = false, score <= 5) ONLY if you spot these defects:
1. GIBBERISH OR UNREADABLE TEXT: Severe AI pseudo-letters, garbled headings, or corrupted words inside boxes/trackers.
2. BROKEN LAYOUT OR CLIPPING: Headings cut off at edges, overlapping/illegible tables, or completely blank/empty sheet.
3. UNRELATED MOCKUP SCENE: Wait—if it turned into an unrelated photo of food/people instead of a usable planner page, reject it.

Score 8-10 and set approved = true if the transformed page is clean, sharp, well-aligned, visually attractive, and ready to showcase as a premium Etsy planner page. Return strictly valid JSON.`;
  }

  if (styleMode === 'custom_freeform') {
    const handRule = allowHumanHands
      ? '1. HUMAN ANATOMY: Natural hands/styling requested by user are allowed; fail only if fingers/hands are severely deformed.'
      : '1. UNWANTED HANDS OR FACES: Reject if unexpected human hands, fingers, or faces appear unless naturally fitting the requested scene.';
    const customSnippet = options?.customPromptHint
      ? `\nUser's requested custom visual direction:\n"${options.customPromptHint.slice(0, 600)}"\n`
      : '';
    return `You are a Pinterest creative director auditing a generated 1000x1500 pin visual for "${productName}".
${customSnippet}
FAIL this image immediately (approved = false, score <= 5) if you spot ANY of these defects:
${handRule}
2. BROKEN PRODUCT OR GIBBERISH: Badly distorted/illegible planner or obvious garbled AI nonsense text.
3. POOR COMPOSITION OR CORRUPTION: Split-screen collage clutter, watermarks, cut-off subject, or blank/blurry rendering.

Score 8-10 and set approved = true if the image looks clean, polished, visually appealing, and faithful to the requested direction. Return strictly valid JSON.`;
  }

  // Default: minimalist_ad
  const defectRules = isPaper
    ? `2. EXTRA TABLETS, EXTRA PAGES, OR BIZARRE PROPS: ANY tablet, iPad, phone, laptop, or stylus visible in the scene (this is a PRINTED PAPER printable pin, NOT a tablet mockup!), a second open notebook/paper with AI gibberish text, strange hallucinated food/lumps in a cup, broken/warped pens, awkward wall/counter seams, or props overlapping the main printed sheet.
3. CLIPPED PAPER CONTENT OR CORRUPTED PRINT: Duplicated or garbled words inside the printed page (e.g. "Daily Daily"), page headings/margins cut off at the paper edge, stretched aspect ratio, messy creases/tears, or the printed sheet colliding with the bottom headline text.`
    : `2. EXTRA TABLETS, PRINTED PAGES, OR BIZARRE PROPS: A second tablet/phone/screen visible behind the main tablet, an open notebook or paper sheet with AI gibberish text, strange hallucinated food/lumps in a cup, broken/warped pens, awkward wall/counter seams, or props overlapping the main tablet.
3. CLIPPED TABLET SCREEN CONTENT OR BROKEN DEVICE: Duplicated or garbled words inside the screen (e.g. "Daily Daily"), planner headings/tabs cut off at the bezel edge, stretched aspect ratio, or the tablet colliding with the bottom headline text.`;

  const headlineRule = expectBottomHeadline
    ? `4. MISSING TITLE, TEXT CUTOFF, GIBBERISH, OR BOTTOM-RIGHT COLLISION: Any missing headline title (no clear readable headline visible when expectedHeadline is provided), bottom white headline or subtitle text cut off mid-word, extending into the far bottom-right corner (rightmost 18% of bottom 15%, where Pinterest's visual search button covers text), OR any AI gibberish letters anywhere in the scene.`
    : `4. GIBBERISH OR WATERMARKS: Any garbled AI pseudo-letters, corrupted shapes, or watermarks.`;

  return `You are an uncompromising Pinterest creative director auditing a generated 1000x1500 digital product pin for "${productName}"${
    expectedHeadline ? ` (expected bottom headline: "${expectedHeadline}")` : ''
  }.

FAIL this image immediately (approved = false, score <= 5) if you spot ANY of these visual defects:
1. ANY HUMAN HANDS, FINGERS, WRISTS, OR FACES: Reject immediately if any human hand, finger, arm, sleeve, or face appears anywhere in the photo.
${defectRules}
${headlineRule}

Only score 8-10 and set approved = true if the photograph looks clean, editorial-magazine quality, properly framed, clearly shows the sharp real product page and headline title, has zero hands and zero stray artifacts, and is 100% ready to publish on Pinterest. Return strictly valid JSON.`;
}

export async function inspectPinImageQuality(
  ai: GoogleGenAI | null,
  pinBuffer: Buffer,
  productName: string,
  expectedHeadline?: string,
  medium: PinPresentationMedium = 'tablet',
  options?: PinQualityCheckOptions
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
            text: buildQualityInspectionPrompt(productName, expectedHeadline, medium, options),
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
