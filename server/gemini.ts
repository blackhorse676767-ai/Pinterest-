import { GoogleGenAI, Type } from '@google/genai';
import opentype, { type Font } from 'opentype.js';
import sharp, { type OverlayOptions } from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { EtsyProduct, ImageSourceMode } from '../src/types.ts';
import { PINS_DIR, UPLOADS_DIR } from './db.ts';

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

export async function analyzeProductAndCreateConcepts(
  product: EtsyProduct,
  count: number,
  existingSignatures: { seoTitle: string; conceptName: string }[]
): Promise<ProductPinAnalysis> {
  const ai = getGeminiClient();

  const existingList =
    existingSignatures.length > 0
      ? existingSignatures
          .slice(0, 20)
          .map((item, idx) => `${idx + 1}. "${item.seoTitle}" (Concept: ${item.conceptName})`)
          .join('\n')
      : 'None yet.';

  const prompt = `You are a Pinterest SEO strategist and editorial art director specializing in digital PDF and printable products.

Analyze this digital PDF product and generate ${count} DISTINCT Pinterest pin concepts:
- Product Name: ${product.name}
- Product Listing URL: ${product.etsyUrl}
- Target Audience: ${product.targetAudience}
- Main Keywords: ${product.keywords.join(', ')}
- Product Description: ${product.description}

Previously used titles and concepts for this product (DO NOT repeat or closely paraphrase any of these):
${existingList}

Requirements:
1. Identify 4 concise, high-converting selling points specific to this digital PDF product.
2. Create ${count} completely distinct pin concepts (different emotional hooks, visual styles, and search angles — e.g. minimalist desk mockup, benefit-driven checklist preview, aesthetic lifestyle flatlay, or problem-solution editorial layout).
3. For each concept:
   - conceptName: Short 2-4 word internal name for the design direction.
   - conceptAngle: 1 sentence explaining the marketing angle and audience hook.
   - visualPrompt: Detailed prompt for generating a vertical 2:3 (1000x1500) Pinterest pin aesthetic photograph/illustration in soft blush pink, crisp white, and warm beige tones tailored to this PDF product, leaving clean breathing room for editorial typography.
   - headlineOverlay: Punchy 4-8 word pin headline for the vertical graphic.
   - subheadlineOverlay: Concise 5-9 word supporting line (e.g. "Instant PDF Download · Printable Planner").
   - seoTitle: High-converting Pinterest SEO title, max 95 characters, natural English.
   - seoDescription: 240-420 character Pinterest SEO description incorporating main keywords naturally, clear call-to-action to shop the product, and mentioning the instant digital PDF download. Include the product URL (${product.etsyUrl}) naturally at the end or reference it clearly.
   - keywords: 6 high-intent Pinterest search keywords.
   - hashtags: 6 relevant Pinterest hashtags starting with '#'.
   - accentHex: A refined rose/pink hex color (e.g. "#C84B78" or "#B83B68").
   - bgTintHex: A soft warm beige or blush hex color (e.g. "#FAF3EE" or "#FCEEF2").`;

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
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

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error('Gemini returned an empty response while analyzing the product.');
  }

  const parsed = JSON.parse(rawText) as ProductPinAnalysis;
  if (!Array.isArray(parsed.concepts) || parsed.concepts.length === 0) {
    throw new Error('Gemini did not return any pin concepts.');
  }

  return {
    sellingPoints: (parsed.sellingPoints || []).slice(0, 5),
    concepts: parsed.concepts.slice(0, count).map((c) => ({
      ...c,
      seoTitle: c.seoTitle.slice(0, 100),
      hashtags: (c.hashtags || []).map((tag) => (tag.startsWith('#') ? tag : `#${tag.replace(/^#+/, '')}`)),
      accentHex: /^#[0-9A-Fa-f]{6}$/.test(c.accentHex) ? c.accentHex : '#C84B78',
      bgTintHex: /^#[0-9A-Fa-f]{6}$/.test(c.bgTintHex) ? c.bgTintHex : '#FAF3EE',
    })),
  };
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

async function resolveProductPreviewBuffer(product: EtsyProduct, imageIndex = 0): Promise<Buffer | null> {
  if (!product.images.length) return null;
  const firstImg = product.images[imageIndex % product.images.length] || product.images[0];
  if (!firstImg) return null;

  try {
    if (firstImg.startsWith('/media/uploads/')) {
      const filename = path.basename(firstImg.split('?')[0]);
      const resolved = path.resolve(UPLOADS_DIR, filename);
      if (resolved.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(resolved)) {
        return fs.readFileSync(resolved);
      }
    } else if (firstImg.startsWith('data:image/')) {
      const base64Part = firstImg.split(',')[1];
      if (base64Part) {
        return Buffer.from(base64Part, 'base64');
      }
    } else if (firstImg.startsWith('https://')) {
      const url = new URL(firstImg);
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
        const res = await fetch(firstImg, { signal: controller.signal });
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

export async function generatePinImage1000x1500(params: {
  product: EtsyProduct;
  concept: GeneratedPinConcept;
  sellingPoints: string[];
  mode: ImageSourceMode;
  conceptIndex?: number;
}): Promise<string> {
  const { product, concept, sellingPoints, mode, conceptIndex = 1 } = params;
  const filename = `pin_${product.id}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.png`;
  const outputPath = path.resolve(PINS_DIR, filename);

  if (!outputPath.startsWith(PINS_DIR + path.sep)) {
    throw new Error('Invalid pin output path.');
  }

  if (mode === 'gemini_ai') {
    const ai = getGeminiClient();
    const parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [];
    const productImgBuf = await resolveProductPreviewBuffer(product, Math.max(0, conceptIndex - 1));

    if (productImgBuf) {
      const resizedRef = await sharp(productImgBuf).resize(768, 768, { fit: 'inside' }).png().toBuffer();
      parts.push({
        inlineData: {
          data: resizedRef.toString('base64'),
          mimeType: 'image/png',
        },
      });
    }

    parts.push({
      text: `Create an original full-bleed vertical Pinterest pin aesthetic photograph (edge-to-edge portrait 2:3 composition with no white borders) for this digital PDF product: "${product.name}".
Art direction: ${concept.visualPrompt}
Color palette: soft blush pink, warm beige, and crisp studio styling.
Include clean, high-contrast editorial typography space featuring the headline "${concept.headlineOverlay}" and subtitle "${concept.subheadlineOverlay}". No messy watermarks or distorted text.`,
    });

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
      const raw = err instanceof Error ? err.message : String(err);
      if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED') || raw.includes('quota')) {
        throw new Error(
          'Gemini AI Image requires a billing-enabled GEMINI_API_KEY (Free Tier image quota is 0). Switch to "Editorial 1000×1500" mode to generate pins using your uploaded product image.'
        );
      }
      throw err;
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

    await sharp(imageBuffer)
      .resize(1000, 1500, { fit: 'cover', position: 'centre' })
      .png({ quality: 92 })
      .toFile(outputPath);

    return `/media/pins/${filename}`;
  }

  const fonts = getEditorialFonts();
  const accent = concept.accentHex || '#C84B78';
  const bgTint = concept.bgTintHex || '#FAF3EE';
  const productImgBuf = await resolveProductPreviewBuffer(product, Math.max(0, conceptIndex - 1));

  if (mode === 'cloudflare_ai') {
    const cfAccountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim().replace(/^["']|["']$/g, '');
    const cfToken = process.env.CLOUDFLARE_API_TOKEN?.trim().replace(/^["']|["']$/g, '');
    const cfModel =
      process.env.CLOUDFLARE_IMAGE_MODEL?.trim().replace(/^["']|["']$/g, '') ||
      '@cf/black-forest-labs/flux-1-schnell';

    if (!cfAccountId || !cfToken) {
      throw new Error(
        'CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must be set in Railway Variables (or AI Studio Secrets) to use Free Cloudflare AI.'
      );
    }

    const scenePrompt = `Editorial lifestyle studio background photograph for a Pinterest pin: ${concept.visualPrompt}. Warm natural morning sunlight, soft neutral beige and blush cream aesthetic desk styling, subtle botanical shadows, clean open uncluttered center surface, shallow depth of field, photorealistic photography, strictly no text, no letters, no words, no numbers, no watermark.`;

    const trimmedPrompt = scenePrompt.slice(0, 1900);
    const cfEndpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAccountId)}/ai/run/${cfModel}`;

    const callCloudflareAi = async (payload: Record<string, unknown>) =>
      fetch(cfEndpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

    let cfRes = await callCloudflareAi(
      cfModel.includes('flux-1-schnell')
        ? { prompt: trimmedPrompt, steps: 4 }
        : { prompt: trimmedPrompt }
    );

    if (!cfRes.ok && cfRes.status === 400) {
      const errPreview = await cfRes.clone().text().catch(() => '');
      if (errPreview.includes('Additional or unevaluated properties') || errPreview.includes('Bad input')) {
        cfRes = await callCloudflareAi({ prompt: trimmedPrompt });
      }
    }

    const contentType = cfRes.headers.get('content-type') || '';
    let aiBgBuffer: Buffer | null = null;

    if (!cfRes.ok) {
      const errBody = (await cfRes.json().catch(() => ({}))) as {
        errors?: Array<{ message?: string }>;
        error?: string;
      };
      const cfMsg = errBody.errors?.[0]?.message || errBody.error || `HTTP ${cfRes.status}`;
      throw new Error(`Cloudflare AI image error: ${cfMsg}`);
    }

    if (contentType.includes('application/json')) {
      const json = (await cfRes.json()) as {
        success?: boolean;
        result?: { image?: string };
        errors?: Array<{ message?: string }>;
      };
      if (json.success === false || !json.result?.image) {
        const cfMsg = json.errors?.[0]?.message || 'Cloudflare AI did not return an image.';
        throw new Error(`Cloudflare AI image error: ${cfMsg}`);
      }
      aiBgBuffer = Buffer.from(json.result.image, 'base64');
    } else {
      aiBgBuffer = Buffer.from(await cfRes.arrayBuffer());
    }

    const fullBleedBg = await sharp(aiBgBuffer)
      .resize(1000, 1500, { fit: 'cover', position: 'centre' })
      .png()
      .toBuffer();

    const headlineLines = wrapLinesForFont(fonts.display, concept.headlineOverlay, 56, 860, 2);
    const subLines = wrapLinesForFont(fonts.body, concept.subheadlineOverlay, 27, 840, 2);
    const startHeadlineY = headlineLines.length === 1 ? 1292 : 1236;

    const headlinePaths = headlineLines
      .map((line, idx) => renderVectorText(fonts.display, line, 72, startHeadlineY + idx * 68, 56, '#FFFFFF', 'left'))
      .join('\n');
    const subStartY = startHeadlineY + headlineLines.length * 68 + 12;
    const subPaths = subLines
      .map((line, idx) => renderVectorText(fonts.body, line, 72, subStartY + idx * 36, 27, '#F2E8E2', 'left'))
      .join('\n');
    const kickerPath = renderVectorText(
      fonts.bold,
      'INSTANT DIGITAL PDF',
      72,
      startHeadlineY - 76,
      20,
      '#F6B8CC',
      'left',
      3.5
    );

    const composites: OverlayOptions[] = [];

    if (productImgBuf) {
      // Soft framed real product showcase floating cleanly over the AI lifestyle background
      const frameW = 740;
      const frameH = 740;
      const frameLeft = 130;
      const frameTop = 148;

      const roundedMask = Buffer.from(
        `<svg width="${frameW}" height="${frameH}" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="${frameW}" height="${frameH}" rx="24" fill="#FFFFFF"/></svg>`
      );

      const roundedProduct = await sharp(productImgBuf)
        .resize(frameW, frameH, { fit: 'cover', position: 'centre' })
        .composite([{ input: roundedMask, blend: 'dest-in' }])
        .png()
        .toBuffer();

      const shadowAndFrameSvg = `
      <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <filter id="cardShadow" x="-15%" y="-15%" width="130%" height="130%">
            <feDropShadow dx="0" dy="18" stdDeviation="24" flood-color="#1A0F14" flood-opacity="0.34" />
          </filter>
        </defs>
        <rect x="${frameLeft - 14}" y="${frameTop - 14}" width="${frameW + 28}" height="${frameH + 28}" rx="32" fill="#FFFFFF" filter="url(#cardShadow)" />
      </svg>`;

      composites.push({ input: Buffer.from(shadowAndFrameSvg), top: 0, left: 0 });
      composites.push({ input: roundedProduct, top: frameTop, left: frameLeft });
    }

    const overlaySvg = `
    <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="cfBottomScrim" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#191014" stop-opacity="0" />
          <stop offset="38%" stop-color="#191014" stop-opacity="0.58" />
          <stop offset="100%" stop-color="#191014" stop-opacity="0.92" />
        </linearGradient>
      </defs>
      <rect x="0" y="880" width="1000" height="620" fill="url(#cfBottomScrim)" />
      <rect x="72" y="${startHeadlineY - 104}" width="64" height="4" rx="2" fill="${accent}" />
      ${kickerPath}
      ${headlinePaths}
      ${subPaths}
    </svg>`;

    composites.push({ input: Buffer.from(overlaySvg), top: 0, left: 0 });

    await sharp(fullBleedBg)
      .composite(composites)
      .png({ quality: 92 })
      .toFile(outputPath);

    return `/media/pins/${filename}`;
  }

  // Editorial 1000 x 1500 Full-Bleed Edge-to-Edge Studio Composite with Vector Fonts

  if (productImgBuf) {
    const cropPositions: Array<'attention' | 'centre' | 'entropy'> = ['attention', 'centre', 'entropy'];
    const cropPosition = cropPositions[(Math.max(1, conceptIndex) - 1) % cropPositions.length];

    const fullBleedPhoto = await sharp(productImgBuf)
      .resize(1000, 1500, { fit: 'cover', position: cropPosition })
      .png()
      .toBuffer();

    const isBannerStyle = conceptIndex % 2 === 0;

    if (!isBannerStyle) {
      // Variant A: Full-bleed edge-to-edge photo + sleek bottom dark editorial scrim
      const headlineLines = wrapLinesForFont(fonts.display, concept.headlineOverlay, 56, 860, 2);
      const subLines = wrapLinesForFont(fonts.body, concept.subheadlineOverlay, 27, 840, 2);
      const startHeadlineY = headlineLines.length === 1 ? 1292 : 1236;

      const headlinePaths = headlineLines
        .map((line, idx) => renderVectorText(fonts.display, line, 72, startHeadlineY + idx * 68, 56, '#FFFFFF', 'left'))
        .join('\n');
      const subStartY = startHeadlineY + headlineLines.length * 68 + 12;
      const subPaths = subLines
        .map((line, idx) => renderVectorText(fonts.body, line, 72, subStartY + idx * 36, 27, '#F2E8E2', 'left'))
        .join('\n');
      const kickerPath = renderVectorText(
        fonts.bold,
        'INSTANT DIGITAL PDF',
        72,
        startHeadlineY - 76,
        20,
        '#F6B8CC',
        'left',
        3.5
      );

      const overlaySvg = `
      <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="bottomScrim" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#191014" stop-opacity="0" />
            <stop offset="38%" stop-color="#191014" stop-opacity="0.58" />
            <stop offset="100%" stop-color="#191014" stop-opacity="0.92" />
          </linearGradient>
        </defs>
        <rect x="0" y="880" width="1000" height="620" fill="url(#bottomScrim)" />
        <rect x="72" y="${startHeadlineY - 104}" width="64" height="4" rx="2" fill="${accent}" />
        ${kickerPath}
        ${headlinePaths}
        ${subPaths}
      </svg>`;

      await sharp(fullBleedPhoto)
        .composite([{ input: Buffer.from(overlaySvg), top: 0, left: 0 }])
        .png({ quality: 92 })
        .toFile(outputPath);

      return `/media/pins/${filename}`;
    }

    // Variant B: Full-bleed edge-to-edge photo + floating warm-cream editorial bottom band
    const headlineLines = wrapLinesForFont(fonts.display, concept.headlineOverlay, 50, 810, 2);
    const subLines = wrapLinesForFont(fonts.body, concept.subheadlineOverlay, 25, 790, 2);
    const startHeadlineY = headlineLines.length === 1 ? 1278 : 1236;

    const kickerPath = renderVectorText(
      fonts.bold,
      'DIGITAL PDF DOWNLOAD',
      500,
      1158,
      19,
      accent,
      'center',
      3.5
    );
    const headlinePaths = headlineLines
      .map((line, idx) => renderVectorText(fonts.display, line, 500, startHeadlineY + idx * 62, 50, '#22181C', 'center'))
      .join('\n');
    const subStartY = startHeadlineY + headlineLines.length * 62 + 8;
    const subPaths = subLines
      .map((line, idx) => renderVectorText(fonts.body, line, 500, subStartY + idx * 34, 25, '#5E4B52', 'center'))
      .join('\n');

    const overlaySvg = `
    <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
      <rect x="44" y="1096" width="912" height="356" rx="22" fill="#FCF8F4" fill-opacity="0.97" stroke="#E8DCD4" stroke-width="2" />
      <line x1="420" y1="1176" x2="580" y2="1176" stroke="${accent}" stroke-width="2.5" opacity="0.55" />
      ${kickerPath}
      ${headlinePaths}
      ${subPaths}
    </svg>`;

    await sharp(fullBleedPhoto)
      .composite([{ input: Buffer.from(overlaySvg), top: 0, left: 0 }])
      .png({ quality: 92 })
      .toFile(outputPath);

    return `/media/pins/${filename}`;
  }

  // Fallback full-bleed 1000 x 1500 studio layout when no product image is uploaded
  const headlineLines = wrapLinesForFont(fonts.display, concept.headlineOverlay, 56, 820, 3);
  const subLines = wrapLinesForFont(fonts.body, concept.subheadlineOverlay, 27, 780, 2);
  const titleLines = wrapLinesForFont(fonts.display, product.name, 38, 660, 2);
  const bulletLines = sellingPoints.slice(0, 3);

  const kickerPath = renderVectorText(fonts.bold, 'DIGITAL PDF · INSTANT DOWNLOAD', 500, 128, 20, accent, 'center', 3.5);
  const headlinePaths = headlineLines
    .map((line, idx) => renderVectorText(fonts.display, line, 500, 224 + idx * 68, 56, '#22181C', 'center'))
    .join('\n');
  const subPaths = subLines
    .map((line, idx) => renderVectorText(fonts.body, line, 500, 446 + idx * 36, 27, '#6E5A61', 'center'))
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

  return `/media/pins/${filename}`;
}
