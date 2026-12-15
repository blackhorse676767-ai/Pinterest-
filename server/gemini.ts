import { GoogleGenAI, Type } from '@google/genai';
import opentype, { type Font } from 'opentype.js';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { EtsyProduct, ImageSourceMode } from '../src/types.ts';
import { PINS_DIR, UPLOADS_DIR } from './db.ts';
import { extractSharpScreenContent, restoreSharpScreenOntoScene, type ExtractedScreen } from './screenRestore.ts';
import { formatReadableAiError, generateGeminiWithFallback } from './geminiRetry.ts';
import { CURATED_PIN_STYLES, getStyleByNameOrId, type PinPresentationMedium, type PinVisualStyle } from './pinStyles.ts';
import { inspectPinImageQuality, type PinQualityReport } from './pinQualityCheck.ts';
import { clampCustomImagePrompt } from '../src/promptLimits.ts';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured in server secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function tryGetGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return getGeminiClient();
}

export interface GeneratedPinConcept {
  conceptName: string;
  conceptAngle: string;
  visualPrompt: string;
  headlineOverlay: string;
  subheadlineOverlay: string;
  seoTitle: string;
  seoDescription: string;
  keywords: string[];
  hashtags: string[];
  accentHex: string;
  bgTintHex: string;
}

export interface ProductPinAnalysis {
  sellingPoints: string[];
  concepts: GeneratedPinConcept[];
}

export interface ConceptGenerationPlan {
  pageLabel: string | null;
  sourceUrl: string | null;
  style: PinVisualStyle;
  medium?: PinPresentationMedium;
}

export function resolvePresentationMedium(
  product: Pick<EtsyProduct, 'pdfFormat' | 'name' | 'description' | 'targetAudience' | 'keywords' | 'pdfFileName'>,
  extractedScreen?: Pick<ExtractedScreen, 'orientation' | 'aspectRatio' | 'isDeviceMockup'> | null,
  conceptIndex = 1
): PinPresentationMedium {
  if (product.pdfFormat === 'hyperlinked_tablet') {
    return 'tablet';
  }
  if (product.pdfFormat === 'printable_paper') {
    return 'paper';
  }

  if (extractedScreen?.isDeviceMockup) {
    return 'tablet';
  }

  const searchText = [
    product.name,
    product.description,
    product.targetAudience,
    product.pdfFileName,
    ...(product.keywords || []),
  ]
    .filter(Boolean)
    .join(' ');

  const hasHyperlinkedSignal =
    /\b(hyperlinked|hyperlink|goodnotes|notability|noteshelf|xodo|ipad|digital\s*notebook|clickable\s*tabs)\b/i.test(
      searchText
    );
  const hasPaperSignal =
    /\b(a4|a5|us\s*letter|letter\s*size|8\.5\s*x\s*11|printable|print\s*at\s*home|worksheet|binder\s*insert|wall\s*art|checklist|coloring\s*page)\b/i.test(
      searchText
    );

  if (hasHyperlinkedSignal && !hasPaperSignal) {
    return 'tablet';
  }
  if (hasPaperSignal && !hasHyperlinkedSignal) {
    return 'paper';
  }
  if (hasHyperlinkedSignal && hasPaperSignal) {
    return conceptIndex % 2 === 1 ? 'tablet' : 'paper';
  }

  if (extractedScreen) {
    if (extractedScreen.orientation === 'landscape') {
      return 'tablet';
    }
    if (
      extractedScreen.orientation === 'portrait' &&
      extractedScreen.aspectRatio >= 0.65 &&
      extractedScreen.aspectRatio <= 0.85
    ) {
      return 'paper';
    }
  }

  return 'tablet';
}

export async function analyzeProductAndCreateConcepts(
  product: EtsyProduct,
  count: number,
  existingSignatures: { seoTitle: string; conceptName: string }[],
  conceptPlans?: ConceptGenerationPlan[],
  customImagePrompt?: string | null
): Promise<ProductPinAnalysis> {
  const ai = getGeminiClient();

  const existingList =
    existingSignatures.length > 0
      ? existingSignatures
          .slice(0, 20)
          .map((item, idx) => `${idx + 1}. "${item.seoTitle}" (Concept: ${item.conceptName})`)
          .join('\n')
      : 'None yet.';

  const planInstructions =
    conceptPlans && conceptPlans.length > 0
      ? conceptPlans
          .map((plan, idx) => {
            const pageNote = plan.pageLabel ? `Selected Page: ${plan.pageLabel}` : 'Selected Page: Product overview';
            const medium = plan.medium ?? resolvePresentationMedium(product, undefined, idx + 1);
            const mediumNote =
              medium === 'paper'
                ? 'Presentation: Printed A4/US Letter Paper Sheet Flatlay (NO tablet/iPad)'
                : 'Presentation: Hyperlinked Digital Tablet Mockup';
            return `- Concept ${idx + 1}: ${pageNote} | ${mediumNote} | Visual Style: "${plan.style.name}" (${plan.style.paletteName}) | Palette hexes: accent ${plan.style.accentHex}, bgTint ${plan.style.bgTintHex} | Art direction: ${plan.style.getArtDirection(medium)}`;
          })
          .join('\n')
      : '';

  const trimmedCustomPrompt = typeof customImagePrompt === 'string' ? clampCustomImagePrompt(customImagePrompt) : '';
  const customDirectionNote = trimmedCustomPrompt
    ? `User Custom Image Prompt (HIGH PRIORITY — reflect this requested background, lighting, colors, and props in every concept's visualPrompt while keeping the image clean and free of hands/faces/text overlays):\n"${trimmedCustomPrompt}"\n\n`
    : '';

  const prompt = `You are a Pinterest SEO strategist and editorial art director specializing in digital PDF and printable products.

Analyze this digital PDF product and generate ${count} DISTINCT Pinterest pin concepts:
- Product Name: ${product.name}
- Product Listing URL: ${product.etsyUrl}
- Target Audience: ${product.targetAudience}
- Main Keywords: ${product.keywords.join(', ')}
- Product Description: ${product.description}

${customDirectionNote}${
  planInstructions
    ? `Assigned Page & Style Plan for each concept (FOLLOW CAREFULLY — inspect each attached page image and write that concept's copy specifically about what is visible on THAT page!):\n${planInstructions}\n`
    : ''
}Previously used titles and concepts for this product (DO NOT repeat or closely paraphrase any of these):
${existingList}

Requirements:
1. Identify 4 concise, high-converting selling points specific to this digital PDF product.
2. Create ${count} completely distinct pin concepts — if a specific PDF page image is attached for a concept, tailor the headlineOverlay, subheadlineOverlay, seoTitle, seoDescription, and conceptAngle directly to what is actually shown on that specific page (e.g., habit tracker, weekly spread, budget log, meal planner, notes, cover, etc.) while honoring the assigned Visual Style & color palette.
3. For each concept:
   - conceptName: Short 2-4 word internal name reflecting the specific page & style (e.g., "Sage Weekly Spread" or "Oak Cafe Habit Page").
   - conceptAngle: 1 sentence explaining the marketing angle and audience hook for this specific page.
   - visualPrompt: Detailed prompt describing ONLY the physical desk/table surface, natural lighting, and fresh props matching the assigned style, presentation medium (printed paper flatlay vs digital tablet), and color palette. Strictly NEVER include human hands, faces, typography, text overlays, headlines, banners, or graphic space.
   - headlineOverlay: Punchy 4-8 word pin headline tailored to this specific page. Always non-empty. Strictly NEVER add "Pic 1", "Pic 2", "Photo 1", "Page 1", or "#1" numbering.
   - subheadlineOverlay: Clear, descriptive 10-18 word product description for the pin graphic explaining what is on this page and its benefit. No URLs, hashtags, or pic/page numbers.
   - seoTitle: REQUIRED non-empty high-converting Pinterest SEO title (35-90 characters, max 95 characters, natural English describing this specific printable page). Strictly NEVER include "Pic 1", "Pic 2", "Photo 1", "Image 2", "Page 1", "#1", or any index/numbering suffix.
   - seoDescription: 240-420 character Pinterest SEO description incorporating main keywords naturally, clear call-to-action to shop the product, and mentioning the instant digital PDF download. Do NOT include any URLs, website links, domain names, or hashtags (#) in seoDescription.
   - keywords: 6 high-intent Pinterest search keywords.
   - hashtags: 6 relevant Pinterest topic keywords (used internally only, never inside seoDescription).
   - accentHex: Use the assigned palette accent hex (or refined harmonizing hex).
   - bgTintHex: Use the assigned palette bgTint hex (or soft harmonizing pastel hex).`;

  const contentsParts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [];
  if (conceptPlans && conceptPlans.length > 0) {
    for (let i = 0; i < conceptPlans.length; i++) {
      const plan = conceptPlans[i];
      const buf = plan.sourceUrl
        ? await resolveImageUrlToBuffer(plan.sourceUrl)
        : await resolveProductPreviewBuffer(product, i);
      if (buf) {
        try {
          const visionThumb = await sharp(buf).resize(512, 512, { fit: 'inside' }).png().toBuffer();
          contentsParts.push({
            text: `Attached image for Concept ${i + 1} (${plan.pageLabel || `Image ${i + 1}`}):`,
          });
          contentsParts.push({
            inlineData: {
              data: visionThumb.toString('base64'),
              mimeType: 'image/png',
            },
          });
        } catch {
          // Ignore invalid image buffer during vision analysis
        }
      }
    }
  } else {
    const refPhoto = await resolveProductPreviewBuffer(product, 0);
    if (refPhoto) {
      try {
        const visionThumb = await sharp(refPhoto).resize(512, 512, { fit: 'inside' }).png().toBuffer();
        contentsParts.push({
          inlineData: {
            data: visionThumb.toString('base64'),
            mimeType: 'image/png',
          },
        });
      } catch {
        // Ignore invalid image buffer during vision analysis
      }
    }
  }
  contentsParts.push({ text: prompt });

  const response = await generateGeminiWithFallback(ai, {
    contents: { parts: contentsParts },
    config: {
      systemInstruction:
        'Return strictly valid JSON matching the schema. Keep titles crisp, human, and free of spammy all-caps shouting.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          sellingPoints: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: '4 concise key selling points of the digital PDF product.',
          },
          concepts: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                conceptName: { type: Type.STRING },
                conceptAngle: { type: Type.STRING },
                visualPrompt: { type: Type.STRING },
                headlineOverlay: { type: Type.STRING },
                subheadlineOverlay: { type: Type.STRING },
                seoTitle: { type: Type.STRING },
                seoDescription: { type: Type.STRING },
                keywords: { type: Type.ARRAY, items: { type: Type.STRING } },
                hashtags: { type: Type.ARRAY, items: { type: Type.STRING } },
                accentHex: { type: Type.STRING },
                bgTintHex: { type: Type.STRING },
              },
              required: [
                'conceptName',
                'conceptAngle',
                'visualPrompt',
                'headlineOverlay',
                'subheadlineOverlay',
                'seoTitle',
                'seoDescription',
                'keywords',
                'hashtags',
                'accentHex',
                'bgTintHex',
              ],
            },
          },
        },
        required: ['sellingPoints', 'concepts'],
      },
    },
  });

  const rawText = (response.text ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!rawText) {
    throw new Error('Gemini returned an empty response while analyzing the product.');
  }

  const parsed = JSON.parse(rawText) as ProductPinAnalysis;
  if (!Array.isArray(parsed.concepts) || parsed.concepts.length === 0) {
    throw new Error('Gemini did not return any pin concepts.');
  }

  const sanitizeTitleCandidate = (value: unknown): string => {
    const cleaned = String(value ?? '')
      .replace(/[\u0000-\u001F\u007F\u200B-\u200D\uFEFF]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || /^(?:null|undefined|none|n\/a)$/i.test(cleaned)) {
      return '';
    }
    return cleaned;
  };

  const wordSafeSlice = (text: string, maxLen: number): string => {
    if (text.length <= maxLen) return text;
    const cut = text.slice(0, maxLen).replace(/\s+\S*$/, '').replace(/[-—–·|,:;]+$/, '').trim();
    return cut.length >= 12 ? cut : text.slice(0, maxLen).trim();
  };

  return {
    sellingPoints: (parsed.sellingPoints || []).slice(0, 5),
    concepts: parsed.concepts.slice(0, count).map((c, idx) => {
      const planPage = conceptPlans?.[idx]?.pageLabel;
      const fallbackTopic = sanitizeTitleCandidate(c.conceptName) || (planPage && !/^page\s*\d+$/i.test(planPage) ? planPage : '');
      const rawHeadline = sanitizeTitleCandidate(c.headlineOverlay);
      const rawSeo = sanitizeTitleCandidate(c.seoTitle);
      const cleanHeadline =
        stripPinNumberingSuffix(rawHeadline) ||
        stripPinNumberingSuffix(rawSeo) ||
        rawHeadline ||
        (fallbackTopic ? `${product.name} · ${fallbackTopic}` : `${product.name} Guide`);
      const resolvedSeoBase =
        stripPinNumberingSuffix(rawSeo) ||
        cleanHeadline ||
        (fallbackTopic ? `${product.name} — ${fallbackTopic}` : `${product.name} · Printable PDF`) ||
        'Instant Digital PDF Printable';
      const cleanSeoTitle = wordSafeSlice(resolvedSeoBase, 95) || `${product.name} Printable`.slice(0, 95);
      return {
        ...c,
        headlineOverlay: cleanHeadline,
        seoTitle: cleanSeoTitle,
        seoDescription: String(c.seoDescription || '')
          .replace(/https?:\/\/\S+/gi, '')
          .replace(/(?:^|\s)#[\w-]+/g, '')
          .replace(/\s{2,}/g, ' ')
          .replace(/\s+([.,!?;:])/g, '$1')
          .trim(),
        hashtags: [],
        accentHex: /^#[0-9A-Fa-f]{6}$/.test(c.accentHex) ? c.accentHex : '#C84B78',
        bgTintHex: /^#[0-9A-Fa-f]{6}$/.test(c.bgTintHex) ? c.bgTintHex : '#FAF3EE',
      };
    }),
  };
}

export function stripPinNumberingSuffix(text: string): string {
  let out = String(text || '')
    .replace(/\(\s*(?:pic|picture|photo|image|img|page|slide|concept|pin|part|#)\s*#?\d+(?:\s*(?:of|\/)\s*\d+)?\s*\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  for (let pass = 0; pass < 3; pass++) {
    const next = out
      .replace(/(?:\s*[-—–·|,:]\s*|\s+)(?:pic|picture|photo|image|img|page|slide|concept|pin|part)\s*#?\d+(?:\s*(?:of|\/)\s*\d+)?\s*$/gi, '')
      .replace(/(?:\s*[-—–·|,:]\s*|\s+)#\d+\s*$/gi, '')
      .replace(/[-—–·|,:]\s*$/, '')
      .trim();
    if (next === out) break;
    out = next;
  }

  return out;
}

let cachedFonts: { display: Font; body: Font; bold: Font } | null = null;

function loadWoffFont(relPath: string): Font {
  const fullPath = path.resolve(process.cwd(), relPath);
  const buf = fs.readFileSync(fullPath);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return opentype.parse(ab);
}

function getEditorialFonts(): { display: Font; body: Font; bold: Font } {
  if (!cachedFonts) {
    cachedFonts = {
      display: loadWoffFont('node_modules/@fontsource/playfair-display/files/playfair-display-latin-700-normal.woff'),
      body: loadWoffFont('node_modules/@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-500-normal.woff'),
      bold: loadWoffFont('node_modules/@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-700-normal.woff'),
    };
  }
  return cachedFonts;
}

function sanitizeForFont(font: Font, text: string): string {
  const normalized = text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '·')
    .replace(/\s+/g, ' ')
    .trim();

  let out = '';
  for (const ch of normalized) {
    if (ch === ' ' || font.charToGlyphIndex(ch) > 0) {
      out += ch;
    } else if (ch === '·') {
      out += font.charToGlyphIndex('|') > 0 ? '|' : '-';
    }
  }
  return out.trim();
}

function measureFontWidth(font: Font, text: string, fontSize: number, letterSpacing = 0): number {
  const clean = sanitizeForFont(font, text);
  if (!clean) return 0;
  const scale = fontSize / font.unitsPerEm;
  let width = 0;
  let prevGlyph: opentype.Glyph | null = null;
  for (let i = 0; i < clean.length; i++) {
    const glyph = font.charToGlyph(clean[i]);
    if (prevGlyph) {
      width += font.getKerningValue(prevGlyph, glyph) * scale;
    }
    width += (glyph.advanceWidth || 0) * scale;
    if (i < clean.length - 1 && letterSpacing > 0) {
      width += letterSpacing;
    }
    prevGlyph = glyph;
  }
  return width;
}

function wrapLinesForFont(font: Font, text: string, fontSize: number, maxWidth: number, maxLines: number): string[] {
  const cleaned = sanitizeForFont(font, text);
  if (!cleaned) return [];
  const words = cleaned.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (measureFontWidth(font, candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines.slice(0, maxLines);
}

function fitWrappedText(
  font: Font,
  text: string,
  candidateSizes: number[],
  maxWidth: number,
  maxLines: number
): { lines: string[]; fontSize: number } {
  const cleaned = sanitizeForFont(font, text);
  if (!cleaned) return { lines: [], fontSize: candidateSizes[0] ?? 24 };
  const totalWords = cleaned.split(/\s+/).length;

  for (const size of candidateSizes) {
    const wrapped = wrapLinesForFont(font, cleaned, size, maxWidth, maxLines);
    const wrappedWordCount = wrapped.join(' ').split(/\s+/).filter(Boolean).length;
    const everyLineFits = wrapped.every((line) => measureFontWidth(font, line, size) <= maxWidth);
    if (wrappedWordCount >= totalWords && everyLineFits) {
      return { lines: wrapped, fontSize: size };
    }
  }

  const fallbackSize = candidateSizes[candidateSizes.length - 1] ?? 20;
  const fallbackLines = wrapLinesForFont(font, cleaned, fallbackSize, maxWidth, maxLines);
  if (fallbackLines.length > 0) {
    const lastIdx = fallbackLines.length - 1;
    fallbackLines[lastIdx] = fallbackLines[lastIdx].replace(/[,;:\-·]+$/, '').trim();
  }
  return { lines: fallbackLines, fontSize: fallbackSize };
}

function renderVectorText(
  font: Font,
  text: string,
  x: number,
  y: number,
  fontSize: number,
  fill: string,
  align: 'left' | 'center' = 'left',
  letterSpacing = 0
): string {
  const clean = sanitizeForFont(font, text);
  if (!clean) return '';

  const scale = fontSize / font.unitsPerEm;
  const totalWidth = measureFontWidth(font, clean, fontSize, letterSpacing);
  let cursorX = align === 'center' ? x - totalWidth / 2 : x;
  let prevGlyph: opentype.Glyph | null = null;
  const paths: string[] = [];

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const glyph = font.charToGlyph(ch);
    if (prevGlyph) {
      cursorX += font.getKerningValue(prevGlyph, glyph) * scale;
    }
    if (ch !== ' ') {
      const d = glyph.getPath(cursorX, y, fontSize).toPathData(2);
      if (d) paths.push(`<path d="${d}" fill="${fill}" />`);
    }
    cursorX += (glyph.advanceWidth || 0) * scale + (letterSpacing > 0 ? letterSpacing : 0);
    prevGlyph = glyph;
  }
  return paths.join('');
}

export async function resolveImageUrlToBuffer(imgUrl: string | null | undefined): Promise<Buffer | null> {
  if (!imgUrl) return null;

  try {
    if (imgUrl.startsWith('/media/uploads/')) {
      const filename = path.basename(imgUrl.split('?')[0]);
      const resolved = path.resolve(UPLOADS_DIR, filename);
      if (resolved.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(resolved)) {
        return fs.readFileSync(resolved);
      }
    } else if (imgUrl.startsWith('data:image/')) {
      const base64Part = imgUrl.split(',')[1];
      if (base64Part) {
        return Buffer.from(base64Part, 'base64');
      }
    } else if (imgUrl.startsWith('https://')) {
      const url = new URL(imgUrl);
      const host = url.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host.startsWith('10.') ||
        host.startsWith('192.168.') ||
        host === '169.254.169.254'
      ) {
        return null;
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(imgUrl, { signal: controller.signal });
        if (res.ok) {
          const arrayBuf = await res.arrayBuffer();
          return Buffer.from(arrayBuf);
        }
      } finally {
        clearTimeout(timeout);
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function resolveProductPreviewBuffer(product: EtsyProduct, imageIndex = 0): Promise<Buffer | null> {
  const pool = product.pdfPages.length > 0 ? product.pdfPages : product.images;
  if (!pool.length) return null;
  const firstImg = pool[imageIndex % pool.length] || pool[0];
  return resolveImageUrlToBuffer(firstImg);
}

export interface PinImageGenerationOutcome {
  imagePath: string;
  qualityReport: PinQualityReport | null;
  styleNameUsed: string;
  fellBackToEditorial: boolean;
}

export async function generatePinImage1000x1500(params: {
  product: EtsyProduct;
  concept: GeneratedPinConcept;
  sellingPoints: string[];
  mode: ImageSourceMode;
  conceptIndex?: number;
  sourceImageUrl?: string | null;
  visualStyle?: PinVisualStyle | null;
  cloudflareModel?: string | null;
  pollinationsModel?: string | null;
  customImagePrompt?: string | null;
  skipQualityCheck?: boolean;
}): Promise<string> {
  const outcome = await generatePinImageWithQuality(params);
  return outcome.imagePath;
}

async function compositeStudioTabletOntoBackdrop(
  backdropBuf: Buffer,
  extracted: ExtractedScreen
): Promise<Buffer> {
  const isLandscape = extracted.orientation === 'landscape';
  const screenMaxW = isLandscape ? 790 : 630;
  const screenMaxH = isLandscape ? 580 : 790;
  const rawFitScreen = await sharp(extracted.screenBuf)
    .resize(screenMaxW, screenMaxH, { fit: 'inside', withoutEnlargement: false })
    .sharpen({ sigma: 0.55 })
    .png()
    .toBuffer();
  const sMeta = await sharp(rawFitScreen).metadata();
  const sw = sMeta.width || (isLandscape ? 760 : 590);
  const sh = sMeta.height || (isLandscape ? 560 : 760);

  const cornerRadius = 14;
  const maskSvg = `<svg width="${sw}" height="${sh}" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="${sw}" height="${sh}" rx="${cornerRadius}" ry="${cornerRadius}" fill="#FFFFFF" /></svg>`;
  const roundedScreenBuf = await sharp(rawFitScreen)
    .ensureAlpha()
    .composite([{ input: Buffer.from(maskSvg), blend: 'dest-in' }])
    .png()
    .toBuffer();

  const bezel = 18;
  const frameW = sw + bezel * 2;
  const frameH = sh + bezel * 2;
  const frameLeft = Math.round((1000 - frameW) / 2);
  const frameTop = isLandscape
    ? Math.round(135 + (680 - frameH) / 2)
    : Math.max(82, Math.round(84 + (845 - frameH) / 2));

  const camCx = isLandscape ? frameLeft + Math.round(bezel / 2) : Math.round(frameLeft + frameW / 2);
  const camCy = isLandscape ? Math.round(frameTop + frameH / 2) : frameTop + Math.round(bezel / 2);

  const tabletFrameSvg = `
  <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <filter id="studioTabletShadow" x="-18%" y="-18%" width="140%" height="140%">
        <feDropShadow dx="10" dy="26" stdDeviation="24" flood-color="#120B09" flood-opacity="0.34" />
        <feDropShadow dx="2" dy="8" stdDeviation="8" flood-color="#120B09" flood-opacity="0.22" />
      </filter>
      <linearGradient id="tabletShellGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#3E3A3F" />
        <stop offset="45%" stop-color="#1E1C20" />
        <stop offset="100%" stop-color="#121013" />
      </linearGradient>
    </defs>
    <rect x="${frameLeft}" y="${frameTop}" width="${frameW}" height="${frameH}" rx="28" fill="url(#tabletShellGrad)" filter="url(#studioTabletShadow)" />
    <rect x="${frameLeft + 1.5}" y="${frameTop + 1.5}" width="${frameW - 3}" height="${frameH - 3}" rx="26.5" fill="none" stroke="#FFFFFF" stroke-opacity="0.18" stroke-width="1.5" />
    <rect x="${frameLeft + 4}" y="${frameTop + 4}" width="${frameW - 8}" height="${frameH - 8}" rx="24" fill="#131215" />
    <circle cx="${camCx}" cy="${camCy}" r="3.2" fill="#2A282E" stroke="#3F3B45" stroke-width="0.8" />
    <rect x="${frameLeft + bezel - 1}" y="${frameTop + bezel - 1}" width="${sw + 2}" height="${sh + 2}" rx="${cornerRadius + 1}" fill="#09090B" />
  </svg>`;

  const screenGlassGlintSvg = `
  <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="glassGlint" x1="0" y1="0" x2="0.7" y2="0.7">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.06" />
        <stop offset="45%" stop-color="#FFFFFF" stop-opacity="0.01" />
        <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0" />
      </linearGradient>
    </defs>
    <rect x="${frameLeft + bezel}" y="${frameTop + bezel}" width="${sw}" height="${sh}" rx="${cornerRadius}" fill="url(#glassGlint)" />
  </svg>`;

  return sharp(backdropBuf)
    .composite([
      { input: Buffer.from(tabletFrameSvg), top: 0, left: 0 },
      { input: roundedScreenBuf, top: frameTop + bezel, left: frameLeft + bezel },
      { input: Buffer.from(screenGlassGlintSvg), top: 0, left: 0 },
    ])
    .png()
    .toBuffer();
}

export async function compositeStudioPaperSheetOntoBackdrop(
  backdropBuf: Buffer,
  extracted: ExtractedScreen
): Promise<Buffer> {
  const isLandscape = extracted.orientation === 'landscape';
  const maxW = isLandscape ? 790 : 610;
  const maxH = isLandscape ? 580 : 810;
  const rawFitPage = await sharp(extracted.screenBuf)
    .resize(maxW, maxH, { fit: 'inside', withoutEnlargement: false })
    .sharpen({ sigma: 0.55 })
    .png()
    .toBuffer();
  const pMeta = await sharp(rawFitPage).metadata();
  const pw = pMeta.width || (isLandscape ? 760 : 590);
  const ph = pMeta.height || (isLandscape ? 560 : 790);

  const sheetLeft = Math.round((1000 - pw) / 2);
  const sheetTop = isLandscape
    ? Math.round(135 + (680 - ph) / 2)
    : Math.max(82, Math.round(80 + (855 - ph) / 2));

  const paperShadowSvg = `
  <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <filter id="studioPaperShadow" x="-18%" y="-18%" width="140%" height="140%">
        <feDropShadow dx="6" dy="18" stdDeviation="16" flood-color="#140D0A" flood-opacity="0.26" />
        <feDropShadow dx="1" dy="5" stdDeviation="5" flood-color="#140D0A" flood-opacity="0.16" />
      </filter>
    </defs>
    <rect x="${sheetLeft - 1}" y="${sheetTop - 1}" width="${pw + 2}" height="${ph + 2}" rx="2" fill="#FFFFFF" stroke="#DCD6CE" stroke-width="1" filter="url(#studioPaperShadow)" />
  </svg>`;

  const subtlePaperSheenSvg = `
  <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="paperSheen" x1="0" y1="0" x2="0.8" y2="0.9">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.03" />
        <stop offset="100%" stop-color="#1A1410" stop-opacity="0.03" />
      </linearGradient>
    </defs>
    <rect x="${sheetLeft}" y="${sheetTop}" width="${pw}" height="${ph}" rx="1.5" fill="url(#paperSheen)" />
  </svg>`;

  return sharp(backdropBuf)
    .composite([
      { input: Buffer.from(paperShadowSvg), top: 0, left: 0 },
      { input: rawFitPage, top: sheetTop, left: sheetLeft },
      { input: Buffer.from(subtlePaperSheenSvg), top: 0, left: 0 },
    ])
    .png()
    .toBuffer();
}

export async function generatePinImageWithQuality(params: {
  product: EtsyProduct;
  concept: GeneratedPinConcept;
  sellingPoints: string[];
  mode: ImageSourceMode;
  conceptIndex?: number;
  sourceImageUrl?: string | null;
  visualStyle?: PinVisualStyle | null;
  cloudflareModel?: string | null;
  pollinationsModel?: string | null;
  customImagePrompt?: string | null;
  skipQualityCheck?: boolean;
}): Promise<PinImageGenerationOutcome> {
  const {
    product,
    concept,
    sellingPoints,
    mode,
    conceptIndex = 1,
    sourceImageUrl,
    visualStyle,
    cloudflareModel,
    pollinationsModel,
    customImagePrompt,
    skipQualityCheck = false,
  } = params;
  const style = visualStyle ?? getStyleByNameOrId(concept.conceptName);
  const filename = `pin_${product.id}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.png`;
  const outputPath = path.resolve(PINS_DIR, filename);

  if (!outputPath.startsWith(PINS_DIR + path.sep)) {
    throw new Error('Invalid pin output path.');
  }

  const resolvedSourceBuf =
    (sourceImageUrl ? await resolveImageUrlToBuffer(sourceImageUrl) : null) ??
    (await resolveProductPreviewBuffer(product, Math.max(0, conceptIndex - 1)));

  const fonts = getEditorialFonts();
  const accent = style.accentHex || concept.accentHex || '#C84B78';
  const bgTint = style.bgTintHex || concept.bgTintHex || '#FAF3EE';
  const productImgBuf = resolvedSourceBuf;

  const buildPhotoDescription = (): string => {
    const base = String(concept.subheadlineOverlay || '').trim();
    const firstPoint = String(sellingPoints[0] || '').trim();
    const combined = (base && base.length < 70 && firstPoint ? `${base} · ${firstPoint}` : base || firstPoint)
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/(?:^|\s)#[\w-]+/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();

    if (combined.length <= 132) {
      return combined;
    }
    const wordSafe = combined.slice(0, 132).replace(/\s+\S*$/, '').replace(/[,;:\-·]+$/, '').trim();
    return wordSafe || combined.slice(0, 132).trim();
  };

  const rawHeadlineCandidate =
    String(concept.headlineOverlay || '').trim() ||
    String(concept.seoTitle || '').trim() ||
    String(product.name || '').trim() ||
    'Digital PDF Printable';
  const effectiveHeadline =
    sanitizeForFont(fonts.display, rawHeadlineCandidate)
      ? rawHeadlineCandidate
      : sanitizeForFont(fonts.display, String(product.name || '').trim())
      ? String(product.name || '').trim()
      : 'Digital PDF Printable';

  const renderBottomEditorialScrimSvg = (photoDesc: string): string => {
    const headlineFit = fitWrappedText(fonts.display, effectiveHeadline, [54, 48, 44], 800, 2);
    // Keep bottom description inside x=72..802 (maxWidth 730) so Pinterest's bottom-right search icon never hides text
    const descFit = fitWrappedText(fonts.body, photoDesc, [25, 22, 20], 730, 3);
    const headlineLines = headlineFit.lines;
    const descLines = descFit.lines;
    const headlineSize = headlineFit.fontSize;
    const headlineLineStep = Math.round(headlineSize * 1.18);
    const descSize = descFit.fontSize;
    const descLineStep = Math.round(descSize * 1.38);

    const lastDescY = 1442;
    const descStartY = lastDescY - (Math.max(1, descLines.length) - 1) * descLineStep;
    const headlineBottomY = descStartY - 42;
    const startHeadlineY = headlineBottomY - (Math.max(1, headlineLines.length) - 1) * headlineLineStep;
    const kickerY = startHeadlineY - 62;
    const accentBarY = kickerY - 26;
    const scrimTop = Math.max(780, accentBarY - 190);
    const scrimHeight = 1500 - scrimTop;

    const headlinePaths = headlineLines
      .map((line, idx) =>
        renderVectorText(fonts.display, line, 72, startHeadlineY + idx * headlineLineStep, headlineSize, '#FFFFFF', 'left')
      )
      .join('\n');
    const descPaths = descLines
      .map((line, idx) =>
        renderVectorText(fonts.body, line, 72, descStartY + idx * descLineStep, descSize, '#F2ECE7', 'left')
      )
      .join('\n');
    const kickerPath = renderVectorText(
      fonts.bold,
      'INSTANT DIGITAL PDF',
      72,
      kickerY,
      20,
      style.kickerHex || '#F6B8CC',
      'left',
      3.5
    );

    const scrimColor = style.scrimHex || '#191014';

    return `
    <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="editorialBottomScrim" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${scrimColor}" stop-opacity="0" />
          <stop offset="34%" stop-color="${scrimColor}" stop-opacity="0.74" />
          <stop offset="100%" stop-color="${scrimColor}" stop-opacity="0.96" />
        </linearGradient>
      </defs>
      <rect x="0" y="${scrimTop}" width="1000" height="${scrimHeight}" fill="url(#editorialBottomScrim)" />
      <rect x="72" y="${accentBarY}" width="64" height="4" rx="2" fill="${accent}" />
      ${kickerPath}
      ${headlinePaths}
      ${descPaths}
    </svg>`;
  };

  if (mode === 'gemini_ai' || mode === 'cloudflare_ai' || mode === 'pollinations_ai') {
    const geminiAi = tryGetGeminiClient();
    if (mode === 'gemini_ai' && !geminiAi) {
      throw new Error('GEMINI_API_KEY is not configured in server secrets.');
    }

    let extractedScreen: ExtractedScreen | null = null;
    if (productImgBuf) {
      if (geminiAi) {
        extractedScreen = await extractSharpScreenContent(geminiAi, productImgBuf);
      } else {
        const pMeta = await sharp(productImgBuf).metadata();
        const pw = pMeta.width || 1000;
        const ph = pMeta.height || 1000;
        const ratio = pw / ph;
        extractedScreen = {
          screenBuf: productImgBuf,
          orientation: ratio < 0.92 ? 'portrait' : ratio > 1.08 ? 'landscape' : 'square',
          aspectRatio: ratio,
          isDeviceMockup: false,
        };
      }
    }

    let visionReferenceSummary = '';
    if (productImgBuf && geminiAi) {
      try {
        const refThumb = await sharp(productImgBuf).resize(512, 512, { fit: 'inside' }).png().toBuffer();
        const refSummaryRes = await generateGeminiWithFallback(geminiAi, {
          contents: {
            parts: [
              { inlineData: { data: refThumb.toString('base64'), mimeType: 'image/png' } },
              {
                text: 'In one concise sentence (max 180 chars), describe only the colors, brightness, and visual aesthetic of this printable/planner page (e.g., "bright off-white daily planner page with soft sage green headers and clean minimal rows"). No commentary.',
              },
            ],
          },
        });
        visionReferenceSummary = (refSummaryRes.text || '').replace(/\s+/g, ' ').trim().slice(0, 180);
      } catch {
        visionReferenceSummary = '';
      }
    }

    const presentationMedium = resolvePresentationMedium(product, extractedScreen, conceptIndex);
    const isPaperMedium = presentationMedium === 'paper';

    const subjectOrientationHint = isPaperMedium
      ? extractedScreen?.orientation === 'landscape'
        ? 'horizontal landscape printed A4/US Letter planner paper sheet'
        : 'vertical portrait A4/US Letter printed planner paper sheet'
      : extractedScreen?.orientation === 'landscape'
      ? 'horizontal landscape-oriented sleek dark-bezel tablet'
      : 'vertical portrait-oriented sleek dark-bezel tablet';

    const cleanSceneMood = (concept.visualPrompt || '')
      .replace(
        /\b(typography|text|copy|headline|subheadline|overlay|caption|banner|lettering|words|font|title|quote|watermark|watermarks|dark\s+box(?:es)?|graphic\s+space|space\s+for\s+\w+|hand|hands|finger|fingers|wrist|sleeve|face|faces|head)\b/gi,
        ''
      )
      .replace(
        isPaperMedium ? /\b(tablet|tablets|ipad|ipads|e-reader|ereader|stylus|apple\s*pencil|screen|bezel)\b/gi : /$^/g,
        ''
      )
      .replace(/\s{2,}/g, ' ')
      .trim();

    const extractSceneVisualDirection = (rawPrompt: string | null | undefined): string => {
      const clamped = typeof rawPrompt === 'string' ? clampCustomImagePrompt(rawPrompt) : '';
      if (!clamped) return '';

      const isStructuredDoc =
        clamped.length > 480 ||
        /\n\s*(?:1\.|2\.|3\.|4\.|5\.|6\.)/.test(clamped) ||
        /\b(?:Important Instructions|Preserve the Original|Create Realistic Lifestyle Mockups)\b/i.test(clamped);

      if (!isStructuredDoc) {
        return clamped
          .replace(/\b(typography|text\s+overlay|watermark|watermarks|hand|hands|finger|fingers|wrist|sleeve|face|faces)\b/gi, '')
          .replace(/\s{2,}/g, ' ')
          .trim();
      }

      // For structured multi-section instruction prompts, extract visual scene/prop/lighting cues cleanly
      // so diffusion models do not hallucinate collages, gibberish headlines, or extra hands.
      const cues: string[] = [];
      if (/\b(coffee|espresso|latte|tea|mug)\b/i.test(clamped)) cues.push('coffee mug');
      if (/\b(stationery|pen|stylus|pencil|notebook|binder)\b/i.test(clamped)) cues.push('sleek stationery and pen');
      if (/\b(plant|plants|botanical|leaf|leaves|eucalyptus)\b/i.test(clamped)) cues.push('fresh desk greenery');
      if (/\b(book|books)\b/i.test(clamped)) cues.push('styled desk books');
      if (/\b(natural lighting|shadows|sunlight|morning)\b/i.test(clamped)) {
        cues.push('soft natural window lighting with crisp realistic shadows');
      }
      if (/\b(camera angles|compositions|varied|different scenes)\b/i.test(clamped)) {
        cues.push('premium Etsy/Pinterest editorial lifestyle desk composition');
      }
      if (/\b(high resolution|sharp details|product photography|realistic)\b/i.test(clamped)) {
        cues.push('high-resolution photorealistic studio product photography');
      }
      return cues.join(', ');
    };

    const cleanCustomImagePrompt = extractSceneVisualDirection(customImagePrompt);

    const buildScenePrompt = (targetStyle: PinVisualStyle, extraStrictFraming = false): string => {
      const sceneVariation = targetStyle.buildSceneDescription(subjectOrientationHint, presentationMedium);
      const userCustomClause = cleanCustomImagePrompt
        ? `CUSTOM IMAGE DIRECTION (FOLLOW CLOSELY): ${cleanCustomImagePrompt}. `
        : '';
      const refContentDesc = visionReferenceSummary
        ? isPaperMedium
          ? `printed clearly on matte bright white A4/US Letter paper showing ${visionReferenceSummary}`
          : `displaying ${visionReferenceSummary}`
        : isPaperMedium
        ? 'printed cleanly on bright white A4/US Letter planner paper'
        : 'displaying a clean minimalist bright cream digital planner layout';
      const framingGuard = isPaperMedium
        ? extraStrictFraming
          ? 'CRITICAL FRAMING: Lay the single flat rectangular printed paper sheet cleanly inside the upper 65% of the frame with ~12% top and side margins, all 4 paper corners crisp and visible, ZERO tablets/screens, and ZERO props touching or overlapping the paper.'
          : 'Keep the flat printed A4/US Letter paper sheet cleanly framed in the upper 65% of the frame with ~12% top and side margins and all 4 paper corners completely unobstructed so props never touch the sheet.'
        : extraStrictFraming
        ? 'CRITICAL FRAMING: Keep the entire dark-bezel tablet completely unobstructed inside the upper 65% of the frame with ~12% top and side margins, all 4 screen corners cleanly visible, and ZERO props touching or overlapping the tablet.'
        : 'Keep the entire dark-bezel tablet cleanly framed in the upper 65% of the frame with ~12% top and side margins and all 4 screen corners completely unobstructed so props never touch the screen.';
      const forbiddenList = isPaperMedium
        ? 'strictly NO tablets, NO iPads, NO laptops, NO phones, NO stylus, NO binder clips covering the page, NO human hands, NO fingers, NO wrists, NO faces, NO second open notebook with text, NO overlay typography, and NO watermarks'
        : 'strictly NO human hands, NO fingers, NO wrists, NO faces, NO second tablet, NO open notebooks with text, NO overlay typography, and NO watermarks';

      return `${userCustomClause}Photorealistic 50mm f/1.8 DSLR vertical 2:3 overhead editorial studio photograph showcasing "${product.name}": ${sceneVariation} ${cleanSceneMood}. The ${subjectOrientationHint} is ${refContentDesc}. Color palette: ${targetStyle.paletteName}. ${framingGuard} Extend one continuous uniform tabletop surface smoothly all the way to the bottom edge (${forbiddenList}). Full-bleed edge-to-edge photograph.`.slice(
        0,
        8000
      );
    };

    const generateGeminiScene = async (
      targetStyle: PinVisualStyle,
      extraStrictFraming = false
    ): Promise<Buffer> => {
      const ai = geminiAi ?? getGeminiClient();
      const parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [];
      if (extractedScreen) {
        const resizedRef = await sharp(extractedScreen.screenBuf)
          .resize(768, 768, { fit: 'inside' })
          .png()
          .toBuffer();
        parts.push({
          inlineData: {
            data: resizedRef.toString('base64'),
            mimeType: 'image/png',
          },
        });
      }
      parts.push({ text: buildScenePrompt(targetStyle, extraStrictFraming) });

      let response;
      try {
        response = await ai.models.generateContent({
          model: 'gemini-3.1-flash-lite-image',
          contents: { parts },
          config: {
            imageConfig: {
              aspectRatio: '3:4',
            },
          },
        });
      } catch (err) {
        const raw = formatReadableAiError(err);
        if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED') || raw.toLowerCase().includes('quota')) {
          throw new Error(
            'Gemini AI Image requires a billing-enabled GEMINI_API_KEY (Free Tier image quota is 0). Switch to "Cloudflare AI", "Pollinations AI", or "Editorial" mode.'
          );
        }
        throw new Error(raw);
      }

      let imageBuffer: Buffer | null = null;
      for (const part of response.candidates?.[0]?.content?.parts ?? []) {
        if (part.inlineData?.data) {
          imageBuffer = Buffer.from(part.inlineData.data, 'base64');
          break;
        }
      }

      if (!imageBuffer) {
        throw new Error(
          'Gemini image model did not return image bytes. Verify your billing-enabled GEMINI_API_KEY or switch to Editorial 1000×1500 mode.'
        );
      }
      return imageBuffer;
    };

    const generatePollinationsScene = async (
      targetStyle: PinVisualStyle,
      extraStrictFraming = false
    ): Promise<Buffer> => {
      const pollinationsKey =
        process.env.POLLINATIONS_API_KEY?.trim()
          .replace(/^["']|["']$/g, '')
          .replace(/^Bearer\s+/i, '')
          .trim() || '';
      const envPollinationsModel =
        (pollinationsModel?.trim() || process.env.POLLINATIONS_IMAGE_MODEL?.trim() || '')
          .replace(/^["']|["']$/g, '')
          .trim();

      const backdropPrompt = buildScenePrompt(targetStyle, extraStrictFraming).slice(0, 1800);

      const callPollinations = async (
        modelId: string,
        promptText: string,
        refUrl?: string | null
      ): Promise<Buffer> => {
        const seed = Math.floor(Math.random() * 1_000_000_000);
        const query = new URLSearchParams({
          model: modelId,
          width: '768',
          height: '1152',
          seed: String(seed),
          nologo: 'true',
          private: 'true',
        });
        if (refUrl) {
          query.set('image', refUrl);
        }
        const endpoint = `https://gen.pollinations.ai/image/${encodeURIComponent(promptText)}?${query.toString()}`;
        const headers: Record<string, string> = {
          Accept: 'image/*',
        };
        if (pollinationsKey) {
          headers.Authorization = `Bearer ${pollinationsKey}`;
        }

        const res = await fetch(endpoint, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(65000),
        });
        const contentType = (res.headers.get('content-type') || '').toLowerCase();

        if (!res.ok || !contentType.startsWith('image/')) {
          const rawBody = await res.text().catch(() => '');
          let parsedMsg = rawBody.slice(0, 220);
          try {
            const j = JSON.parse(rawBody) as { error?: string | { message?: string }; message?: string };
            if (typeof j.error === 'string') parsedMsg = j.error;
            else if (j.error?.message) parsedMsg = j.error.message;
            else if (j.message) parsedMsg = j.message;
          } catch {
            // Keep raw text snippet
          }
          throw new Error(`Pollinations AI error (HTTP ${res.status}): ${parsedMsg || res.statusText || 'Invalid image response'}`);
        }

        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.byteLength < 1024) {
          throw new Error('Pollinations AI returned an empty or invalid image.');
        }
        return buf;
      };

      const isPollinationsAuthError = (msg: string): boolean => {
        const lower = msg.toLowerCase();
        return (
          msg.includes('HTTP 401') ||
          msg.includes('HTTP 403') ||
          lower.includes('unauthorized') ||
          lower.includes('invalid api key') ||
          lower.includes('api key required')
        );
      };

      const isPollinationsQuotaOrRate = (msg: string): boolean => {
        const lower = msg.toLowerCase();
        return (
          msg.includes('HTTP 429') ||
          msg.includes('HTTP 402') ||
          lower.includes('rate limit') ||
          lower.includes('too many requests') ||
          lower.includes('pollen') ||
          lower.includes('insufficient')
        );
      };

      const candidates: Array<{ model: string; prompt: string }> = [];

      if (envPollinationsModel) {
        candidates.push({
          model: envPollinationsModel,
          prompt: backdropPrompt,
        });
      }
      if (envPollinationsModel !== 'flux') {
        candidates.push({ model: 'flux', prompt: backdropPrompt });
      }
      if (envPollinationsModel !== 'zimage') {
        candidates.push({ model: 'zimage', prompt: backdropPrompt });
      }

      let lastErr: unknown = null;
      for (const candidate of candidates) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            return await callPollinations(candidate.model, candidate.prompt, null);
          } catch (err) {
            lastErr = err;
            const errMsg = err instanceof Error ? err.message : String(err);
            if (isPollinationsAuthError(errMsg)) {
              if (!pollinationsKey) {
                throw new Error(
                  `Pollinations AI requires a free POLLINATIONS_API_KEY from enter.pollinations.ai. Add POLLINATIONS_API_KEY in Railway Variables (or AI Studio Secrets), or switch to Editorial mode. (${errMsg})`
                );
              }
              throw new Error(
                `Pollinations rejected POLLINATIONS_API_KEY (${errMsg}). Verify your sk_ key from enter.pollinations.ai in Railway Variables.`
              );
            }
            if (attempt === 0 && (errMsg.includes('HTTP 429') || errMsg.toLowerCase().includes('rate limit'))) {
              await new Promise((r) => setTimeout(r, 2500));
              continue;
            }
            if (isPollinationsQuotaOrRate(errMsg) && candidate === candidates[candidates.length - 1]) {
              throw new Error(
                `Pollinations AI credit or rate limit reached (${errMsg}). Wait for your free Pollen refresh or switch to Editorial mode.`
              );
            }
            break;
          }
        }
      }

      throw lastErr instanceof Error ? lastErr : new Error('Pollinations AI image generation failed.');
    };

    const generateCloudflareScene = async (
      targetStyle: PinVisualStyle,
      extraStrictFraming = false
    ): Promise<Buffer> => {
      const cfAccountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim().replace(/^["']|["']$/g, '').trim();
      const cfToken = process.env.CLOUDFLARE_API_TOKEN?.trim()
        .replace(/^["']|["']$/g, '')
        .replace(/^Bearer\s+/i, '')
        .trim();
      const envModel =
        (cloudflareModel?.trim() || process.env.CLOUDFLARE_IMAGE_MODEL?.trim() || '')
          .replace(/^["']|["']$/g, '')
          .trim();
      const cfModel = envModel || '@cf/black-forest-labs/flux-2-klein-4b';

      if (!cfAccountId || !cfToken) {
        throw new Error(
          'CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must be set in Railway Variables (or AI Studio Secrets) to use Free Cloudflare AI.'
        );
      }

      const parseCloudflareResponse = async (cfRes: Response): Promise<Buffer> => {
        const contentType = cfRes.headers.get('content-type') || '';
        if (!cfRes.ok) {
          const errBody = (await cfRes.json().catch(() => ({}))) as {
            errors?: Array<{ message?: string; code?: number }>;
            error?: string;
          };
          const firstErr = errBody.errors?.[0];
          const codeTag = firstErr?.code ? ` [code ${firstErr.code}]` : '';
          const cfMsg = firstErr?.message || errBody.error || `HTTP ${cfRes.status}`;
          throw new Error(`Cloudflare AI image error (HTTP ${cfRes.status}${codeTag}): ${cfMsg}`);
        }
        if (contentType.includes('application/json')) {
          const json = (await cfRes.json()) as {
            success?: boolean;
            result?: { image?: string };
            errors?: Array<{ message?: string; code?: number }>;
          };
          if (json.success === false || !json.result?.image) {
            const firstErr = json.errors?.[0];
            const codeTag = firstErr?.code ? ` [code ${firstErr.code}]` : '';
            const cfMsg = firstErr?.message || 'Cloudflare AI did not return an image.';
            throw new Error(`Cloudflare AI image error${codeTag}: ${cfMsg}`);
          }
          return Buffer.from(json.result.image, 'base64');
        }
        return Buffer.from(await cfRes.arrayBuffer());
      };

      const isCfAuthError = (msg: string): boolean => {
        const lower = msg.toLowerCase();
        return (
          msg.includes('HTTP 401') ||
          (msg.includes('HTTP 403') && !lower.includes('workers paid') && !lower.includes('paid plan')) ||
          lower.includes('authentication error') ||
          lower.includes('unable to authenticate') ||
          lower.includes('unauthorized') ||
          lower.includes('invalid access token')
        );
      };

      const isCfDailyQuotaExhausted = (msg: string): boolean => {
        const lower = msg.toLowerCase();
        const isPaidPlanGateOnly =
          (lower.includes('workers paid plan') || lower.includes('paid plan')) &&
          !lower.includes('10,000 neurons') &&
          !lower.includes('10000 neurons') &&
          !lower.includes('daily free allocation');
        if (isPaidPlanGateOnly) return false;
        return (
          lower.includes('10,000 neurons') ||
          lower.includes('10000 neurons') ||
          lower.includes('daily free allocation') ||
          lower.includes('free allocation limit') ||
          lower.includes('[code 4006]')
        );
      };

      const isCfRateLimit = (msg: string): boolean => {
        const lower = msg.toLowerCase();
        return (msg.includes('HTTP 429') || lower.includes('rate limit') || lower.includes('too many requests')) && !isCfDailyQuotaExhausted(msg);
      };

      const formatCfFailure = (errMsg: string): Error => {
        if (isCfAuthError(errMsg)) {
          return new Error(
            `Cloudflare rejected your API Token or Account ID (${errMsg}). Check CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (Workers AI permission, no extra spaces).`
          );
        }
        if (isCfDailyQuotaExhausted(errMsg)) {
          return new Error(
            `Your Cloudflare free daily limit (10,000 Neurons) was reached for today (resets at 00:00 UTC). Switch to Editorial or Pollinations AI mode. (${errMsg})`
          );
        }
        if (isCfRateLimit(errMsg)) {
          return new Error(
            `Cloudflare rate-limited rapid requests (${errMsg}). Wait a few seconds and try again, or switch to Pollinations AI / Editorial mode.`
          );
        }
        return new Error(errMsg);
      };

      const runFlux2Multipart = async (
        modelId: string,
        promptText: string,
        includeRefImage = true
      ): Promise<Buffer> => {
        const isDev = modelId.includes('flux-2-dev');
        const refSourceBuf = includeRefImage ? extractedScreen?.screenBuf ?? productImgBuf : null;
        const form = new FormData();
        const effectivePrompt = refSourceBuf
          ? `Reference image 0 shows the exact product layout — faithfully place that exact page design in the scene. ${promptText}`.slice(
              0,
              8000
            )
          : promptText.slice(0, 8000);
        form.append('prompt', effectivePrompt);
        form.append('width', '1024');
        form.append('height', '1536');
        if (isDev) {
          form.append('steps', '25');
        }
        if (refSourceBuf) {
          const refPng = await sharp(refSourceBuf)
            .resize(512, 512, { fit: 'inside', withoutEnlargement: false })
            .png()
            .toBuffer();
          form.append('input_image_0', new Blob([new Uint8Array(refPng)], { type: 'image/png' }), 'reference.png');
        }

        const res = await fetch(
          `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAccountId)}/ai/run/${modelId}`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cfToken}`,
            },
            body: form,
            signal: AbortSignal.timeout(70000),
          }
        );
        if (!res.ok && res.status === 400 && refSourceBuf) {
          return runFlux2Multipart(modelId, promptText, false);
        }
        return parseCloudflareResponse(res);
      };

      const runJsonFallbackModel = async (modelId: string, promptText: string): Promise<Buffer> => {
        const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAccountId)}/ai/run/${modelId}`;
        const callJson = (payload: Record<string, unknown>) =>
          fetch(endpoint, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cfToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(70000),
          });

        const initialPayload: Record<string, unknown> = modelId.includes('flux-1-schnell')
          ? { prompt: promptText, steps: 4 }
          : modelId.includes('@cf/leonardo/')
          ? { prompt: promptText, width: 1024, height: 1536, num_steps: 25 }
          : { prompt: promptText };
        let res = await callJson(initialPayload);
        if (!res.ok && res.status === 400) {
          const errPreview = await res.clone().text().catch(() => '');
          if (errPreview.includes('Additional or unevaluated properties') || errPreview.includes('Bad input')) {
            res = await callJson({ prompt: promptText });
          }
        }
        return parseCloudflareResponse(res);
      };

      const runFreeTextToImageFallback = async (textPrompt: string): Promise<Buffer> => {
        const freeModels = ['@cf/black-forest-labs/flux-1-schnell'];
        let lastErr: unknown = null;
        for (const fallbackModel of freeModels) {
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              return await runJsonFallbackModel(fallbackModel, textPrompt);
            } catch (err) {
              lastErr = err;
              const errMsg = err instanceof Error ? err.message : String(err);
              if (isCfAuthError(errMsg) || isCfDailyQuotaExhausted(errMsg)) {
                throw formatCfFailure(errMsg);
              }
              if (attempt === 0 && isCfRateLimit(errMsg)) {
                await new Promise((r) => setTimeout(r, 2500));
                continue;
              }
              throw formatCfFailure(errMsg);
            }
          }
        }
        throw lastErr instanceof Error ? lastErr : new Error('Cloudflare AI image generation failed.');
      };

      const flux2Prompt = buildScenePrompt(targetStyle, extraStrictFraming);
      const textOnlyPrompt = buildScenePrompt(targetStyle, extraStrictFraming);

      if (cfModel.includes('flux-2')) {
        try {
          return await runFlux2Multipart(cfModel, flux2Prompt);
        } catch (flux2Err) {
          const msg = flux2Err instanceof Error ? flux2Err.message : '';
          const lower = msg.toLowerCase();
          if (isCfAuthError(msg)) {
            throw formatCfFailure(msg);
          }
          const isPaidGate =
            lower.includes('workers paid') ||
            lower.includes('paid plan') ||
            msg.includes('HTTP 402') ||
            msg.includes('HTTP 403');
          if (!isPaidGate && !isCfDailyQuotaExhausted(msg)) {
            try {
              return cfModel !== '@cf/black-forest-labs/flux-2-klein-9b'
                ? await runFlux2Multipart('@cf/black-forest-labs/flux-2-klein-9b', flux2Prompt)
                : await runFlux2Multipart('@cf/black-forest-labs/flux-2-klein-4b', flux2Prompt);
            } catch {
              // Fall through to free-tier flux-1-schnell
            }
          }
          return await runFreeTextToImageFallback(textOnlyPrompt);
        }
      }

      try {
        return await runJsonFallbackModel(cfModel, textOnlyPrompt);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (isCfAuthError(msg)) {
          throw formatCfFailure(msg);
        }
        if (cfModel !== '@cf/black-forest-labs/flux-1-schnell') {
          return await runFreeTextToImageFallback(textOnlyPrompt);
        }
        if (isCfRateLimit(msg)) {
          await new Promise((r) => setTimeout(r, 2500));
          try {
            return await runJsonFallbackModel(cfModel, textOnlyPrompt);
          } catch (retryErr) {
            const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
            throw formatCfFailure(retryMsg);
          }
        }
        throw formatCfFailure(msg);
      }
    };

    const generateScene =
      mode === 'gemini_ai'
        ? generateGeminiScene
        : mode === 'pollinations_ai'
        ? generatePollinationsScene
        : generateCloudflareScene;

    const alternateStyles = CURATED_PIN_STYLES.filter((s) => s.id !== style.id);
    const maxQaAttempts = !skipQualityCheck && geminiAi ? 3 : 2;
    const overlaySvg = renderBottomEditorialScrimSvg(buildPhotoDescription());

    let bestPinBuf: Buffer | null = null;
    let bestScore = -1;
    let bestReport: PinQualityReport | null = null;
    let bestStyleName = style.name;

    for (let attempt = 0; attempt < maxQaAttempts; attempt++) {
      const attemptStyle =
        attempt === 0
          ? style
          : alternateStyles[(attempt - 1) % Math.max(1, alternateStyles.length)] ?? style;
      const strictFraming = attempt > 0;

      const rawSceneBuf = await generateScene(attemptStyle, strictFraming);
      let fullBleedBg: Buffer = await sharp(rawSceneBuf)
        .resize(1000, 1500, { fit: 'cover', position: 'centre', kernel: sharp.kernel.lanczos3 })
        .sharpen({ sigma: 0.65 })
        .png()
        .toBuffer();

      let screenRestoredOk = !extractedScreen;
      if (geminiAi && extractedScreen) {
        const restoreResult = await restoreSharpScreenOntoScene(
          geminiAi,
          fullBleedBg,
          extractedScreen,
          presentationMedium
        );
        if (restoreResult.restored) {
          fullBleedBg = restoreResult.buf;
          screenRestoredOk = true;
        } else {
          console.warn(
            `[screenRestore] ${mode} attempt ${attempt + 1}/${maxQaAttempts} could not project clean ${presentationMedium} (${restoreResult.reason ?? 'unknown'}); retrying.`
          );
          if (attempt < maxQaAttempts - 1) {
            continue;
          }
          // Last resort if all AI frames were occluded/clipped: composite crisp studio paper or tablet over softly blurred scene
          const blurredBg = await sharp(fullBleedBg)
            .blur(14)
            .modulate({ brightness: 0.78, saturation: 0.92 })
            .png()
            .toBuffer();
          fullBleedBg = isPaperMedium
            ? await compositeStudioPaperSheetOntoBackdrop(blurredBg, extractedScreen)
            : await compositeStudioTabletOntoBackdrop(blurredBg, extractedScreen);
          screenRestoredOk = true;
        }
      } else if (extractedScreen && !geminiAi) {
        const blurredBg = await sharp(fullBleedBg)
          .blur(12)
          .modulate({ brightness: 0.82, saturation: 0.94 })
          .png()
          .toBuffer();
        fullBleedBg = isPaperMedium
          ? await compositeStudioPaperSheetOntoBackdrop(blurredBg, extractedScreen)
          : await compositeStudioTabletOntoBackdrop(blurredBg, extractedScreen);
        screenRestoredOk = true;
      }

      if (!screenRestoredOk) {
        continue;
      }

      const candidatePinBuf = await sharp(fullBleedBg)
        .composite([{ input: Buffer.from(overlaySvg), top: 0, left: 0 }])
        .png({ quality: 92 })
        .toBuffer();

      if (skipQualityCheck || !geminiAi) {
        await sharp(candidatePinBuf).toFile(outputPath);
        return {
          imagePath: `/media/pins/${filename}`,
          qualityReport: null,
          styleNameUsed: attemptStyle.name,
          fellBackToEditorial: false,
        };
      }

      const qa = await inspectPinImageQuality(
        geminiAi,
        candidatePinBuf,
        product.name,
        effectiveHeadline,
        presentationMedium
      );
      if (qa.score > bestScore) {
        bestScore = qa.score;
        bestPinBuf = candidatePinBuf;
        bestReport = qa;
        bestStyleName = attemptStyle.name;
      }

      if (qa.checkedWithAi && qa.approved && qa.score >= 8) {
        await sharp(candidatePinBuf).toFile(outputPath);
        return {
          imagePath: `/media/pins/${filename}`,
          qualityReport: qa,
          styleNameUsed: attemptStyle.name,
          fellBackToEditorial: false,
        };
      }

      console.warn(
        `[pinQualityCheck] ${mode} attempt ${attempt + 1}/${maxQaAttempts} flagged (${qa.score}/10): ${qa.summary}`
      );
    }

    if (bestPinBuf && ((bestReport?.checkedWithAi && bestReport?.approved && bestScore >= 8) || !productImgBuf)) {
      await sharp(bestPinBuf).toFile(outputPath);
      return {
        imagePath: `/media/pins/${filename}`,
        qualityReport: bestReport,
        styleNameUsed: bestStyleName,
        fellBackToEditorial: false,
      };
    }

    console.warn(`[pinQualityCheck] All ${mode} attempts scored below strict 8/10 threshold; falling back to Editorial composite.`);
  }

  // Editorial 1000 x 1500 Full-Bleed Edge-to-Edge Studio Composite with Vector Fonts

  if (productImgBuf) {
    const srcMeta = await sharp(productImgBuf).metadata();
    const isLandscape = Boolean(srcMeta.width && srcMeta.height && srcMeta.width > srcMeta.height * 1.05);
    const isBannerStyle = conceptIndex % 2 === 0;

    if (isLandscape) {
      const heroBuf = await sharp(productImgBuf)
        .resize(1000, 680, { fit: 'inside', withoutEnlargement: false })
        .sharpen({ sigma: 0.45 })
        .png()
        .toBuffer();
      const heroMeta = await sharp(heroBuf).metadata();
      const heroW = heroMeta.width || 1000;
      const heroH = heroMeta.height || 667;
      const heroLeft = Math.round((1000 - heroW) / 2);
      const heroTop = Math.round(316 + (680 - heroH) / 2);
      const bottomContentY = heroTop + heroH + 68;

      const headlineFit = fitWrappedText(fonts.display, effectiveHeadline, [52, 46, 42], 856, 2);
      const descFit = fitWrappedText(fonts.body, buildPhotoDescription(), [26, 23, 21], 856, 3);
      const headlineLines = headlineFit.lines;
      const descLines = descFit.lines;
      const headlineSize = headlineFit.fontSize;
      const descSize = descFit.fontSize;
      const bulletPoints = sellingPoints.slice(0, 3);

      if (!isBannerStyle) {
        // Landscape Variant A: Color-matched darkened ambient studio background + full-width sharp uncropped photo
        const ambientBg = await sharp(productImgBuf)
          .resize(1000, 1500, { fit: 'cover', position: 'centre' })
          .blur(42)
          .modulate({ brightness: 0.36, saturation: 0.85 })
          .png()
          .toBuffer();

        const kickerPath = renderVectorText(fonts.bold, 'INSTANT DIGITAL PDF', 72, 118, 20, '#F6B8CC', 'left', 3.5);
        const headlinePaths = headlineLines
          .map((line, idx) => renderVectorText(fonts.display, line, 72, 184 + idx * 62, headlineSize, '#FFFFFF', 'left'))
          .join('\n');
        const descPaths = descLines
          .map((line, idx) =>
            renderVectorText(fonts.body, line, 72, bottomContentY + idx * 38, descSize, '#F5ECE6', 'left')
          )
          .join('\n');
        const bulletsStartY = bottomContentY + descLines.length * 38 + 42;
        const bulletsSvg = bulletPoints
          .map((pt, idx) => {
            const wrapped = wrapLinesForFont(fonts.body, pt, 23, 810, 1)[0] || '';
            if (!wrapped) return '';
            const rowY = bulletsStartY + idx * 48;
            if (rowY > 1458) return '';
            return `
              <circle cx="80" cy="${rowY - 7}" r="5" fill="#F6B8CC" />
              ${renderVectorText(fonts.body, wrapped, 102, rowY, 23, '#DFD0C8', 'left')}
            `;
          })
          .join('\n');

        const overlaySvg = `
        <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
          <rect x="72" y="84" width="64" height="4" rx="2" fill="${accent}" />
          ${kickerPath}
          ${headlinePaths}
          <rect x="0" y="${heroTop - 2}" width="1000" height="2" fill="#FFFFFF" fill-opacity="0.16" />
          <rect x="0" y="${heroTop + heroH}" width="1000" height="2" fill="#FFFFFF" fill-opacity="0.16" />
          ${descPaths}
          ${bulletsSvg}
        </svg>`;

        await sharp(ambientBg)
          .composite([
            { input: heroBuf, top: heroTop, left: heroLeft },
            { input: Buffer.from(overlaySvg), top: 0, left: 0 },
          ])
          .png({ quality: 92 })
          .toFile(outputPath);

        return {
          imagePath: `/media/pins/${filename}`,
          qualityReport: null,
          styleNameUsed: style.name,
          fellBackToEditorial: mode !== 'editorial_composite',
        };
      }

      // Landscape Variant B: Style-matched pastel tinted studio canvas + full-width sharp uncropped photo
      const kickerPath = renderVectorText(fonts.bold, 'DIGITAL PDF DOWNLOAD', 500, 114, 19, accent, 'center', 3.5);
      const headlinePaths = headlineLines
        .map((line, idx) => renderVectorText(fonts.display, line, 500, 182 + idx * 62, Math.min(50, headlineSize), style.textHex, 'center'))
        .join('\n');
      const descPaths = descLines
        .map((line, idx) =>
          renderVectorText(fonts.body, line, 500, bottomContentY + idx * 38, descSize, style.mutedTextHex, 'center')
        )
        .join('\n');
      const bulletsStartY = bottomContentY + descLines.length * 38 + 42;
      const bulletsSvg = bulletPoints
        .map((pt, idx) => {
          const wrapped = wrapLinesForFont(fonts.body, pt, 23, 800, 1)[0] || '';
          if (!wrapped) return '';
          const rowY = bulletsStartY + idx * 48;
          if (rowY > 1458) return '';
          return renderVectorText(fonts.bold, `· ${wrapped}`, 500, rowY, 22, accent, 'center');
        })
        .join('\n');

      const creamBgSvg = `
      <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="creamStudioGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${bgTint}" />
            <stop offset="50%" stop-color="#FFFFFF" />
            <stop offset="100%" stop-color="${style.surfaceHex}" />
          </linearGradient>
        </defs>
        <rect width="1000" height="1500" fill="url(#creamStudioGrad)" />
        <line x1="420" y1="132" x2="580" y2="132" stroke="${accent}" stroke-width="2" opacity="0.55" />
        ${kickerPath}
        ${headlinePaths}
        <rect x="0" y="${heroTop - 2}" width="1000" height="2" fill="${accent}" fill-opacity="0.22" />
        <rect x="0" y="${heroTop + heroH}" width="1000" height="2" fill="${accent}" fill-opacity="0.22" />
        ${descPaths}
        ${bulletsSvg}
      </svg>`;

      await sharp(Buffer.from(creamBgSvg))
        .composite([{ input: heroBuf, top: heroTop, left: heroLeft }])
        .png({ quality: 92 })
        .toFile(outputPath);

      return {
        imagePath: `/media/pins/${filename}`,
        qualityReport: null,
        styleNameUsed: style.name,
        fellBackToEditorial: mode !== 'editorial_composite',
      };
    }

    const cropPositions: Array<'attention' | 'centre' | 'entropy'> = ['attention', 'centre', 'entropy'];
    const cropPosition = cropPositions[(Math.max(1, conceptIndex) - 1) % cropPositions.length];

    if (!isBannerStyle) {
      // Portrait Variant A: Full-bleed edge-to-edge photo + style-matched colored editorial scrim
      const fullBleedPhoto = await sharp(productImgBuf)
        .resize(1000, 1500, { fit: 'cover', position: cropPosition })
        .sharpen({ sigma: 0.45 })
        .png()
        .toBuffer();

      const overlaySvg = renderBottomEditorialScrimSvg(buildPhotoDescription());

      await sharp(fullBleedPhoto)
        .composite([{ input: Buffer.from(overlaySvg), top: 0, left: 0 }])
        .png({ quality: 92 })
        .toFile(outputPath);

      return {
        imagePath: `/media/pins/${filename}`,
        qualityReport: null,
        styleNameUsed: style.name,
        fellBackToEditorial: mode !== 'editorial_composite',
      };
    }

    // Portrait / PDF Page Variant B: Style-matched colored editorial studio card framing the uncropped crisp page
    const framedPageBuf = await sharp(productImgBuf)
      .resize(780, 770, { fit: 'inside', withoutEnlargement: false })
      .sharpen({ sigma: 0.55 })
      .png()
      .toBuffer();
    const pageMeta = await sharp(framedPageBuf).metadata();
    const pageW = pageMeta.width || 620;
    const pageH = pageMeta.height || 770;
    const pageLeft = Math.round((1000 - pageW) / 2);
    const pageTop = Math.round(284 + (770 - pageH) / 2);
    const bottomCopyTop = pageTop + pageH + 54;

    const headlineFit = fitWrappedText(fonts.display, effectiveHeadline, [48, 44, 40], 840, 2);
    const descFit = fitWrappedText(fonts.body, buildPhotoDescription(), [24, 22, 20], 760, 3);
    const headlineLines = headlineFit.lines;
    const descLines = descFit.lines;
    const headlineSize = headlineFit.fontSize;
    const descSize = descFit.fontSize;
    const bulletLine = sellingPoints[0] ? wrapLinesForFont(fonts.bold, `· ${sellingPoints[0]}`, 21, 740, 1)[0] || '' : '';

    const kickerPath = renderVectorText(fonts.bold, 'INSTANT DIGITAL PDF', 500, 102, 19, accent, 'center', 3.5);
    const headlinePaths = headlineLines
      .map((line, idx) => renderVectorText(fonts.display, line, 500, 166 + idx * 58, headlineSize, style.textHex, 'center'))
      .join('\n');
    const descPaths = descLines
      .map((line, idx) =>
        renderVectorText(fonts.body, line, 500, bottomCopyTop + idx * 34, descSize, style.mutedTextHex, 'center')
      )
      .join('\n');
    const bulletY = bottomCopyTop + descLines.length * 34 + 34;
    const bulletSvg =
      bulletLine && bulletY < 1455
        ? renderVectorText(fonts.bold, bulletLine, 500, bulletY, 21, accent, 'center')
        : '';

    const framedStudioSvg = `
    <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="styledStudioCanvas" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${bgTint}" />
          <stop offset="55%" stop-color="#FFFFFF" />
          <stop offset="100%" stop-color="${style.surfaceHex}" />
        </linearGradient>
      </defs>
      <rect width="1000" height="1500" fill="url(#styledStudioCanvas)" />
      <line x1="420" y1="120" x2="580" y2="120" stroke="${accent}" stroke-width="2.5" opacity="0.55" />
      ${kickerPath}
      ${headlinePaths}
      <rect x="${pageLeft + 10}" y="${pageTop + 14}" width="${pageW}" height="${pageH}" rx="12" fill="${style.scrimHex}" fill-opacity="0.14" />
      <rect x="${pageLeft - 2}" y="${pageTop - 2}" width="${pageW + 4}" height="${pageH + 4}" rx="10" fill="#FFFFFF" stroke="${accent}" stroke-opacity="0.25" stroke-width="2" />
      ${descPaths}
      ${bulletSvg}
    </svg>`;

    await sharp(Buffer.from(framedStudioSvg))
      .composite([{ input: framedPageBuf, top: pageTop, left: pageLeft }])
      .png({ quality: 92 })
      .toFile(outputPath);

    return {
      imagePath: `/media/pins/${filename}`,
      qualityReport: null,
      styleNameUsed: style.name,
      fellBackToEditorial: mode !== 'editorial_composite',
    };
  }

  // Fallback full-bleed 1000 x 1500 studio layout when no product image is uploaded
  const fallbackHeadlineFit = fitWrappedText(fonts.display, effectiveHeadline, [56, 48, 42], 820, 3);
  const fallbackSubFit = fitWrappedText(fonts.body, concept.subheadlineOverlay, [27, 24, 21], 780, 2);
  const titleLines = wrapLinesForFont(fonts.display, product.name, 38, 660, 2);
  const bulletLines = sellingPoints.slice(0, 3);

  const kickerPath = renderVectorText(fonts.bold, 'DIGITAL PDF · INSTANT DOWNLOAD', 500, 128, 20, accent, 'center', 3.5);
  const headlinePaths = fallbackHeadlineFit.lines
    .map((line, idx) => renderVectorText(fonts.display, line, 500, 224 + idx * 68, fallbackHeadlineFit.fontSize, '#22181C', 'center'))
    .join('\n');
  const subPaths = fallbackSubFit.lines
    .map((line, idx) => renderVectorText(fonts.body, line, 500, 446 + idx * 36, fallbackSubFit.fontSize, '#6E5A61', 'center'))
    .join('\n');
  const cardTitlePaths = titleLines
    .map((line, idx) => renderVectorText(fonts.display, line, 500, 740 + idx * 48, 38, '#22181C', 'center'))
    .join('\n');
  const cardSubPath = renderVectorText(fonts.bold, concept.conceptName.toUpperCase(), 500, 880, 20, accent, 'center', 2.5);
  const bulletsSvg = bulletLines
    .map((pt, idx) => {
      const wrapped = wrapLinesForFont(fonts.body, pt, 24, 680, 1)[0] || '';
      if (!wrapped) return '';
      return `
        <circle cx="152" cy="${1150 + idx * 52 - 7}" r="5" fill="${accent}" />
        ${renderVectorText(fonts.body, wrapped, 174, 1150 + idx * 52, 24, '#3A2B30', 'left')}
      `;
    })
    .join('\n');
  const ctaPath = renderVectorText(fonts.bold, 'GET INSTANT PDF DOWNLOAD', 500, 1384, 22, '#FFFFFF', 'center', 2);

  const fallbackSvg = `
  <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="bgGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${bgTint}" />
        <stop offset="55%" stop-color="#FFFFFF" />
        <stop offset="100%" stop-color="#F6ECE4" />
      </linearGradient>
    </defs>
    <rect width="1000" height="1500" fill="url(#bgGrad)" />
    ${kickerPath}
    <line x1="380" y1="150" x2="620" y2="150" stroke="${accent}" stroke-width="2" opacity="0.45" />
    ${headlinePaths}
    ${subPaths}
    <rect x="120" y="540" width="760" height="500" rx="26" fill="#FFFFFF" stroke="#E5D7CE" stroke-width="2" />
    <rect x="155" y="575" width="690" height="430" rx="18" fill="#FDF8F5" stroke="#EFE4DD" stroke-width="1.5" />
    ${cardTitlePaths}
    <line x1="360" y1="836" x2="640" y2="836" stroke="#E8D8DE" stroke-width="2" />
    ${cardSubPath}
    ${bulletsSvg}
    <rect x="210" y="1338" width="580" height="74" rx="16" fill="${accent}" />
    ${ctaPath}
  </svg>`;

  await sharp(Buffer.from(fallbackSvg)).png({ quality: 92 }).toFile(outputPath);

  return {
    imagePath: `/media/pins/${filename}`,
    qualityReport: null,
    styleNameUsed: style.name,
    fellBackToEditorial: mode !== 'editorial_composite',
  };
}
