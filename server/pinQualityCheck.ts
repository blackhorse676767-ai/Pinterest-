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
  minScore?: number;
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
    return `You are a strict Pinterest creative director auditing a generated 1000x1500 REALISTIC LIFESTYLE MOCKUP photograph for "${productName}".

Natural human hands holding a stylus or pen, angled camera perspectives, and desk props (coffee, plants, glasses, closed notebooks, stationery) ARE EXPECTED and encouraged in this style.

FIRST, silently read EVERY visible word, title, tab, planner label, cup print, notebook cover, or badge in the image letter by letter.
FAIL this image immediately (approved = false, score <= 3) if you spot ANY of these defects:
1. SPELLING MISTAKES OR AI GIBBERISH TEXT: ANY misspelled English word, typo, swapped/missing/extra letters, clipped mid-word text, repeated words (e.g. "Daily Daily"), or garbled/blurry pseudo-letters ANYWHERE on the tablet screen, planner page, coffee cup, notebook, sticky note, or background.
2. SEVERELY DEFORMED ANATOMY: Extra/merged/mangled fingers, broken wrists, or grotesque distorted hands.
3. BROKEN OR UNRECOGNIZABLE PRODUCT: No planner/tablet/page clearly visible, or badly warped/melted screen.
4. COLLAGE OR WATERMARK: Split-screen collage grid, obvious stock watermarks, or severely blurry/corrupted pixels.

Only score 8-10 and set approved = true if it looks like a believable, high-resolution Etsy lifestyle photograph with natural hand/stylus proportions, a clear planner display, and ZERO spelling errors or gibberish text anywhere. Return strictly valid JSON.`;
  }

  if (styleMode === 'colourful_poster') {
    return `You are a strict Pinterest creative director auditing a generated 1000x1500 COLOURFUL ETSY PROMOTIONAL POSTER graphic for "${productName}"${
      expectedHeadline ? ` (expected headline: "${expectedHeadline}")` : ''
    }.

This style is an ILLUSTRATED GRAPHIC-DESIGN POSTER (with pastel pink/purple/yellow/mint/blue accents, decorative arrows/stars/hearts, paper textures, feature labels, and a central planner page) — NOT a plain desk photograph.

FIRST, silently read EVERY visible word in the top headline, subtitle, pastel feature chips, central planner page, AND outer side margins letter by letter.
FAIL this image immediately (approved = false, score <= 3) if you spot ANY of these defects:
1. SPELLING MISTAKES, CLIPPED WORDS, OR GARBLED TEXT: ANY misspelled word, typo, missing/extra letter, word chopped off mid-word (e.g. "Prioritie"), or stray AI gibberish letters/banners anywhere in the headline, subtitle, feature chips, or left/right margins.
2. WRONG STYLE OR MISSING POSTER ELEMENTS: Looks like a plain dark desk photo instead of a colourful pastel promotional poster, or has no planner page showcase.
3. CORRUPTION, COLLAGE, OR WATERMARK: Chaotic multi-photo grid, obvious watermarks, overlapping/unreadable text, or large corrupted patches.

Score 8-10 and set approved = true ONLY if EVERY single visible word is 100% accurately spelled, unclipped, sharp, and readable, and the poster looks like a polished Etsy bestseller graphic. Return strictly valid JSON.`;
  }

  if (styleMode === 'desk_feature_poster') {
    return `You are a strict Pinterest creative director auditing a generated 1000x1500 ETSY DESK FEATURE POSTER for "${productName}"${
      expectedHeadline ? ` (expected headline: "${expectedHeadline}")` : ''
    }.

This style combines a warm sunlit wooden desk photograph (greenery, coffee cup, pen props) + a prominent angled planner sheet/cover + crisp vector top headline, stacked side feature callout pills with icons, optional sticky note or golden page-count seal, and bottom badge/ribbon.

FIRST, silently read EVERY visible word in the top headline, subtitle, stacked feature pills, sticky note, seal badge, bottom ribbon, AND central planner sheet letter by letter.
FAIL this image immediately (approved = false, score <= 3) if you spot ANY of these defects:
1. SPELLING MISTAKES, CLIPPED WORDS, OR GARBLED TEXT: ANY misspelled English word, typo, swapped/missing/extra letter, truncated mid-word label, or stray AI pseudo-letters on the desk props, mugs, background, callout badges, or central planner sheet.
2. OVERLAPPING OR ILLEGIBLE UI: Callout pills, sticky notes, or badges covering key text on the planner page, colliding typography, or messy double text.
3. CORRUPTION, COLLAGE, OR WATERMARK: Split-screen collage grid, obvious watermarks, or blurry/corrupted pixels.

Score 8-10 and set approved = true ONLY if EVERY single visible word is 100% accurately spelled and readable, and the desk feature poster looks like a crisp Etsy bestseller advertisement. Return strictly valid JSON.`;
  }

  if (styleMode === 'page_transform') {
    return `You are a strict digital planner designer auditing a 1000x1500 AI-TRANSFORMED PLANNER PAGE image for "${productName}".

This image should look like a polished, visually upgraded standalone digital planner PAGE design (improved typography, spacing, layout hierarchy, harmonious theme colors, subtle decorative borders/icons), NOT a desk/tablet photograph and NOT a dark marketing banner.

FIRST, silently read EVERY visible heading, subheading, day/month name, tracker category, checklist item, column header, and footer word letter by letter.
FAIL this image immediately (approved = false, score <= 3) if you spot ANY of these defects:
1. SPELLING MISTAKES, CLIPPED WORDS, OR GARBLED TEXT: ANY misspelled heading, day/month name, tracker label, clipped/truncated word, or stray AI pseudo-letters anywhere on the page, frame, or margin.
2. WRONG FORMAT: It turned into an unrelated scene (food, people, desk flatlay, tablet mockup) instead of a standalone planner page design.
3. SEVERELY CORRUPTED OR BLANK: Blank sheet, smeared/melted boxes, colliding text, or severe edge clipping.

Score 8-10 and set approved = true ONLY if EVERY single word is 100% accurately spelled and crisp, and the page looks clean, attractive, and well-structured. Return strictly valid JSON.`;
  }

  if (styleMode === 'custom_freeform') {
    const handRule = allowHumanHands
      ? '1. HUMAN ANATOMY: Natural hands/styling requested by user are allowed; fail only if fingers/hands are severely deformed.'
      : '1. UNWANTED HANDS OR FACES: Reject if unexpected human hands, fingers, or faces appear unless naturally fitting the requested scene.';
    const customSnippet = options?.customPromptHint
      ? `\nUser's requested custom visual direction:\n"${options.customPromptHint.slice(0, 600)}"\n`
      : '';
    return `You are a strict Pinterest creative director auditing a generated 1000x1500 pin visual for "${productName}".
${customSnippet}
FIRST, silently read EVERY visible word, headline, label, cup/book print, and planner text letter by letter.
FAIL this image immediately (approved = false, score <= 3) if you spot ANY of these defects:
${handRule}
2. SPELLING MISTAKES OR GIBBERISH: ANY misspelled English word, typo, swapped/missing/extra letter, garbled headline/label, or AI pseudo-letters anywhere in the image.
3. BROKEN PRODUCT OR CORRUPTION: Distorted/illegible planner, split-screen collage clutter, watermarks, cut-off subject, or blank/blurry rendering.

Score 8-10 and set approved = true ONLY if all visible text is 100% correctly spelled and legible, and the image looks clean, polished, and faithful to the requested direction. Return strictly valid JSON.`;
  }

  // Default: minimalist_ad
  const defectRules = isPaper
    ? `2. EXTRA TABLETS, EXTRA PAGES, OR BIZARRE PROPS: ANY tablet, iPad, phone, laptop, or stylus visible in the scene (this is a PRINTED PAPER printable pin, NOT a tablet mockup!), a second open notebook/paper with AI gibberish text, strange hallucinated food/lumps in a cup, broken/warped pens, awkward wall/counter seams, or props overlapping the main printed sheet.
3. CLIPPED PAPER CONTENT OR CORRUPTED PRINT: Misspelled, duplicated, or garbled words inside the printed page (e.g. "Daily Daily"), page headings/margins cut off at the paper edge, stretched aspect ratio, messy creases/tears, or the printed sheet colliding with the bottom headline text.`
    : `2. EXTRA TABLETS, PRINTED PAGES, OR BIZARRE PROPS: A second tablet/phone/screen visible behind the main tablet, an open notebook or paper sheet with AI gibberish text, strange hallucinated food/lumps in a cup, broken/warped pens, awkward wall/counter seams, or props overlapping the main tablet.
3. CLIPPED TABLET SCREEN CONTENT OR BROKEN DEVICE: Misspelled, duplicated, or garbled words inside the screen (e.g. "Daily Daily"), planner headings/tabs cut off at the bezel edge, stretched aspect ratio, or the tablet colliding with the bottom headline text.`;

  const headlineRule = expectBottomHeadline
    ? `4. MISSING TITLE, TEXT CUTOFF, SPELLING ERRORS, OR BOTTOM-RIGHT COLLISION: Any missing headline title, ANY misspelled word or typo anywhere in the image, bottom white headline or subtitle text cut off mid-word, extending into the far bottom-right corner (rightmost 18% of bottom 15%, where Pinterest's visual search button covers text), OR any AI gibberish letters anywhere in the scene.`
    : `4. SPELLING ERRORS, GIBBERISH, OR WATERMARKS: Any misspelled words, garbled AI pseudo-letters, corrupted shapes, or watermarks.`;

  return `You are an uncompromising Pinterest creative director auditing a generated 1000x1500 digital product pin for "${productName}"${
    expectedHeadline ? ` (expected bottom headline: "${expectedHeadline}")` : ''
  }.

FIRST, silently read EVERY visible word on the screen/page, bottom headline, subtitle, and desk props letter by letter.
FAIL this image immediately (approved = false, score <= 3) if you spot ANY of these visual defects:
1. ANY HUMAN HANDS, FINGERS, WRISTS, OR FACES: Reject immediately if any human hand, finger, arm, sleeve, or face appears anywhere in the photo.
${defectRules}
${headlineRule}

Only score 8-10 and set approved = true if the photograph looks clean, editorial-magazine quality, properly framed, clearly shows the sharp real product page and headline title, has zero hands, ZERO spelling mistakes, and zero stray artifacts, and is 100% ready to publish on Pinterest. Return strictly valid JSON.`;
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
    const thumb = await sharp(pinBuffer).resize(1000, 1500, { fit: 'inside' }).png().toBuffer();
    const res = await generateGeminiWithFallback(ai, {
      contents: {
        parts: [
          { inlineData: { data: thumb.toString('base64'), mimeType: 'image/png' } },
          {
            text: `${buildQualityInspectionPrompt(productName, expectedHeadline, medium, options)}

List EVERY misspelled, garbled, truncated, or unreadable word you see in "misspelledWords" (return [] ONLY if every visible word is 100% accurately spelled English).`,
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
            misspelledWords: { type: Type.ARRAY, items: { type: Type.STRING } },
            issues: { type: Type.ARRAY, items: { type: Type.STRING } },
            summary: { type: Type.STRING },
          },
          required: ['approved', 'score', 'misspelledWords', 'issues', 'summary'],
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
      misspelledWords?: string[];
      issues?: string[];
      summary?: string;
    };

    let score = Math.max(1, Math.min(10, Math.round(Number(parsed.score ?? 5))));
    const misspelledWords = Array.isArray(parsed.misspelledWords)
      ? parsed.misspelledWords.map(String).map((w) => w.trim()).filter(Boolean).slice(0, 10)
      : [];
    const issues = Array.isArray(parsed.issues) ? parsed.issues.map(String).filter(Boolean).slice(0, 5) : [];
    const hasTextIssueFlag =
      misspelledWords.length > 0 ||
      issues.some((iss) => /\b(spell|typo|gibberish|garbled|misspell|pseudo|illegible|truncated|cut[\s-]?off)\b/i.test(iss)) ||
      /\b(spell|typo|gibberish|garbled|misspell|pseudo)\b/i.test(String(parsed.summary || ''));

    if (misspelledWords.length > 0) {
      issues.unshift(`Misspelled or garbled text detected: ${misspelledWords.slice(0, 4).join(', ')}`);
      score = Math.min(score, 3);
    } else if (hasTextIssueFlag) {
      score = Math.min(score, 4);
    }

    const effectiveMinScore = options?.minScore ?? 8;
    const approved = !hasTextIssueFlag && Boolean(parsed.approved) && score >= effectiveMinScore;

    return {
      approved,
      score,
      issues: issues.slice(0, 5),
      summary: String(
        misspelledWords.length > 0
          ? `Rejected for spelling/text defect: ${misspelledWords.slice(0, 3).join(', ')}`
          : parsed.summary || (approved ? 'Image looks clean and publish-ready.' : 'Visual defect detected.')
      ),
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
