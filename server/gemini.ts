import { GoogleGenAI, Type } from '@google/genai';
import sharp from 'sharp';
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

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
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

async function resolveProductPreviewBuffer(product: EtsyProduct): Promise<Buffer | null> {
  const firstImg = product.images[0];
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
}): Promise<string> {
  const { product, concept, sellingPoints, mode } = params;
  const filename = `pin_${product.id}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.png`;
  const outputPath = path.resolve(PINS_DIR, filename);

  if (!outputPath.startsWith(PINS_DIR + path.sep)) {
    throw new Error('Invalid pin output path.');
  }

  if (mode === 'gemini_ai') {
    const ai = getGeminiClient();
    const parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [];
    const productImgBuf = await resolveProductPreviewBuffer(product);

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
      text: `Create an original vertical Pinterest pin aesthetic graphic (portrait 2:3 composition) for this digital PDF product: "${product.name}".
Art direction: ${concept.visualPrompt}
Color palette: soft blush pink, warm beige, and crisp white studio styling.
Include clean, high-contrast editorial typography space featuring the headline "${concept.headlineOverlay}" and subtitle "${concept.subheadlineOverlay}". No messy watermarks or distorted text.`,
    });

    const response = await ai.models.generateContent({
      model: 'gemini-3.1-flash-lite-image',
      contents: { parts },
      config: {
        imageConfig: {
          aspectRatio: '3:4',
        },
      },
    });

    let imageBuffer: Buffer | null = null;
    for (const part of response.candidates?.[0]?.content?.parts ?? []) {
      if (part.inlineData?.data) {
        imageBuffer = Buffer.from(part.inlineData.data, 'base64');
        break;
      }
    }

    if (!imageBuffer) {
      throw new Error(
        'Gemini image model did not return image bytes. Verify your paid API key in Settings > Secrets or use Editorial 1000x1500 Composite mode.'
      );
    }

    await sharp(imageBuffer)
      .resize(1000, 1500, { fit: 'cover', position: 'centre' })
      .png({ quality: 92 })
      .toFile(outputPath);

    return `/media/pins/${filename}`;
  }

  // Editorial 1000 x 1500 Server-Side Composite using Sharp + SVG + Product Image
  const accent = concept.accentHex || '#C84B78';
  const bgTint = concept.bgTintHex || '#FAF3EE';
  const headlineLines = wrapLines(concept.headlineOverlay, 22, 3);
  const subLines = wrapLines(concept.subheadlineOverlay, 38, 2);
  const bulletLines = sellingPoints.slice(0, 3).map((pt) => wrapLines(pt, 42, 1)[0] || '');

  const productImgBuf = await resolveProductPreviewBuffer(product);

  const headlineSvg = headlineLines
    .map(
      (line, idx) =>
        `<text x="500" y="${210 + idx * 66}" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="54" font-weight="700" fill="#22181C">${escapeXml(
          line
        )}</text>`
    )
    .join('\n');

  const subSvg = subLines
    .map(
      (line, idx) =>
        `<text x="500" y="${418 + idx * 34}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="24" font-weight="500" fill="#6E5A61">${escapeXml(
          line
        )}</text>`
    )
    .join('\n');

  const bulletsStartY = 1145;
  const bulletsSvg = bulletLines
    .filter(Boolean)
    .map(
      (line, idx) => `
      <circle cx="150" cy="${bulletsStartY + idx * 48 - 7}" r="5" fill="${accent}" />
      <text x="172" y="${bulletsStartY + idx * 48}" font-family="Arial, Helvetica, sans-serif" font-size="24" font-weight="500" fill="#3A2B30">${escapeXml(
        line
      )}</text>`
    )
    .join('\n');

  const mockupPlaceholder = productImgBuf
    ? ''
    : `
      <rect x="170" y="505" width="660" height="540" rx="22" fill="#FFFFFF" stroke="#E8DCD4" stroke-width="2" />
      <rect x="210" y="545" width="580" height="460" rx="14" fill="#FDF8F5" stroke="#EFE4DD" stroke-width="1.5" />
      <text x="500" y="750" text-anchor="middle" font-family="Georgia, serif" font-size="36" font-weight="600" fill="#22181C">${escapeXml(
        wrapLines(product.name, 24, 1)[0] || 'Digital PDF Printable'
      )}</text>
      <text x="500" y="805" text-anchor="middle" font-family="Arial, sans-serif" font-size="22" fill="${accent}">Instant Digital PDF Download</text>
      <line x1="360" y1="845" x2="640" y2="845" stroke="#E8D8DE" stroke-width="2" />
      <text x="500" y="895" text-anchor="middle" font-family="Arial, sans-serif" font-size="20" fill="#7D686F">${escapeXml(
        concept.conceptName
      )}</text>
    `;

  const svgOverlay = `
  <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="bgGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${bgTint}" />
        <stop offset="55%" stop-color="#FFFFFF" />
        <stop offset="100%" stop-color="#F6ECE4" />
      </linearGradient>
    </defs>
    <rect width="1000" height="1500" fill="url(#bgGrad)" />
    <rect x="40" y="40" width="920" height="1420" rx="28" fill="none" stroke="#E7D8CF" stroke-width="2" />

    <!-- Top editorial kicker -->
    <text x="500" y="118" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="20" font-weight="700" letter-spacing="4" fill="${accent}">DIGITAL PDF · INSTANT DOWNLOAD</text>
    <line x1="380" y1="140" x2="620" y2="140" stroke="${accent}" stroke-width="2" opacity="0.45" />

    ${headlineSvg}
    ${subSvg}

    <!-- Product Showcase Frame -->
    <rect x="135" y="485" width="730" height="580" rx="26" fill="#FFFFFF" stroke="#E5D7CE" stroke-width="2" />
    ${mockupPlaceholder}

    <!-- Key Highlights -->
    <line x1="135" y1="1100" x2="865" y2="1100" stroke="#EADFD7" stroke-width="1.5" />
    ${bulletsSvg}

    <!-- Bottom CTA Bar -->
    <rect x="210" y="1325" width="580" height="74" rx="37" fill="${accent}" />
    <text x="500" y="1371" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="24" font-weight="700" letter-spacing="1.5" fill="#FFFFFF">GET INSTANT PDF DOWNLOAD</text>
  </svg>`;

  const baseImage = sharp(Buffer.from(svgOverlay)).png();

  if (productImgBuf) {
    const framedProduct = await sharp(productImgBuf)
      .resize(680, 530, { fit: 'cover', position: 'centre' })
      .png()
      .toBuffer();

    await baseImage
      .composite([
        {
          input: framedProduct,
          top: 510,
          left: 160,
        },
      ])
      .png({ quality: 92 })
      .toFile(outputPath);
  } else {
    await baseImage.toFile(outputPath);
  }

  return `/media/pins/${filename}`;
}
