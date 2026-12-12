import { GoogleGenAI, Type } from '@google/genai';
import opentype, { type Font } from 'opentype.js';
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
2. Create ${count} completely distinct pin concepts — each concept MUST use a DIFFERENT camera angle, desk surface, lighting mood, and prop arrangement (for example: Concept 1 = overhead 90-degree flatlay on travertine stone with matcha cup; Concept 2 = 45-degree side-angle tablet propped on wooden stand in a sunlit cafe with iced coffee and glasses; Concept 3 = close-up three-quarter perspective with a person's hand holding a stylus writing on the tablet beside linen books and warm candle).
3. For each concept:
   - conceptName: Short 2-4 word internal name for the design direction.
   - conceptAngle: 1 sentence explaining the marketing angle and audience hook.
   - visualPrompt: Detailed prompt describing ONLY the brand-new camera angle, desk/table surface, natural lighting, and fresh styling props for this vertical 2:3 (1000x1500) lifestyle photograph, explicitly changing the setting and composition from the reference image while keeping a calmer darker bottom area for typography.
   - headlineOverlay: Punchy 4-8 word pin headline for the vertical graphic.
   - subheadlineOverlay: Clear, descriptive 10-18 word product description for the pin graphic (highlighting what is inside and the main benefit, e.g. "Hyperlinked daily, weekly and monthly PDF pages to plan calm, focused study weeks."). No URLs or hashtags.
   - seoTitle: High-converting Pinterest SEO title, max 95 characters, natural English.
   - seoDescription: 240-420 character Pinterest SEO description incorporating main keywords naturally, clear call-to-action to shop the product, and mentioning the instant digital PDF download. Do NOT include any URLs, website links, domain names, or hashtags (#) in seoDescription.
   - keywords: 6 high-intent Pinterest search keywords.
   - hashtags: 6 relevant Pinterest topic keywords (used internally only, never inside seoDescription).
   - accentHex: A refined rose/pink hex color (e.g. "#C84B78" or "#B83B68").
   - bgTintHex: A soft warm beige or blush hex color (e.g. "#FAF3EE" or "#FCEEF2").`;

  const contentsParts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [];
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
  contentsParts.push({ text: prompt });

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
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
      seoDescription: String(c.seoDescription || '')
        .replace(/https?:\/\/\S+/gi, '')
        .replace(/(?:^|\s)#[\w-]+/g, '')
        .replace(/\s{2,}/g, ' ')
        .replace(/\s+([.,!?;:])/g, '$1')
        .trim(),
      hashtags: [],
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

  const buildPhotoDescription = (): string => {
    const base = String(concept.subheadlineOverlay || '').trim();
    const firstPoint = String(sellingPoints[0] || '').trim();
    const combined = base && base.length < 75 && firstPoint ? `${base} · ${firstPoint}` : base || firstPoint;
    return combined
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/(?:^|\s)#[\w-]+/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim()
      .slice(0, 165);
  };

  const renderBottomEditorialScrimSvg = (photoDesc: string): string => {
    const headlineLines = wrapLinesForFont(fonts.display, concept.headlineOverlay, 54, 856, 2);
    const descLines = wrapLinesForFont(fonts.body, photoDesc, 25, 856, 3);

    const lastDescY = 1446;
    const descStartY = lastDescY - (Math.max(1, descLines.length) - 1) * 35;
    const headlineBottomY = descStartY - 44;
    const startHeadlineY = headlineBottomY - (Math.max(1, headlineLines.length) - 1) * 64;
    const kickerY = startHeadlineY - 66;
    const accentBarY = kickerY - 26;
    const scrimTop = Math.max(760, accentBarY - 190);
    const scrimHeight = 1500 - scrimTop;

    const headlinePaths = headlineLines
      .map((line, idx) => renderVectorText(fonts.display, line, 72, startHeadlineY + idx * 64, 54, '#FFFFFF', 'left'))
      .join('\n');
    const descPaths = descLines
      .map((line, idx) => renderVectorText(fonts.body, line, 72, descStartY + idx * 35, 25, '#F2E8E2', 'left'))
      .join('\n');
    const kickerPath = renderVectorText(
      fonts.bold,
      'INSTANT DIGITAL PDF',
      72,
      kickerY,
      20,
      '#F6B8CC',
      'left',
      3.5
    );

    return `
    <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="editorialBottomScrim" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#191014" stop-opacity="0" />
          <stop offset="32%" stop-color="#191014" stop-opacity="0.62" />
          <stop offset="100%" stop-color="#191014" stop-opacity="0.94" />
        </linearGradient>
      </defs>
      <rect x="0" y="${scrimTop}" width="1000" height="${scrimHeight}" fill="url(#editorialBottomScrim)" />
      <rect x="72" y="${accentBarY}" width="64" height="4" rx="2" fill="${accent}" />
      ${kickerPath}
      ${headlinePaths}
      ${descPaths}
    </svg>`;
  };

  if (mode === 'cloudflare_ai') {
    const cfAccountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim().replace(/^["']|["']$/g, '');
    const cfToken = process.env.CLOUDFLARE_API_TOKEN?.trim().replace(/^["']|["']$/g, '');
    const envModel = process.env.CLOUDFLARE_IMAGE_MODEL?.trim().replace(/^["']|["']$/g, '') || '';
    const cfModel =
      !envModel ||
      envModel === '@cf/black-forest-labs/flux-1-schnell' ||
      envModel === '@cf/black-forest-labs/flux-2-klein-4b'
        ? '@cf/black-forest-labs/flux-2-klein-9b'
        : envModel;

    if (!cfAccountId || !cfToken) {
      throw new Error(
        'CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must be set in Railway Variables (or AI Studio Secrets) to use Free Cloudflare AI.'
      );
    }

    const SCENE_DIRECTIONS = [
      'Overhead 90-degree top-down flatlay camera angle on a pale travertine stone desk in crisp morning daylight. Tilt the tablet slightly diagonally in the upper-middle frame, styled with a matcha latte in a handmade ceramic cup, a cream linen journal, brass paperclips, and dried eucalyptus stems casting delicate leaf shadows.',
      'Dynamic 45-degree three-quarter lifestyle camera angle in a cozy sunlit reading nook or minimalist cafe. Stand the tablet upright at an inviting viewing angle on a warm walnut surface beside an iced latte in ribbed glass, tortoiseshell reading glasses, soft sheer window curtains, and blurred greenery bokeh.',
      'Close-up editorial perspective with a natural hand holding a sleek white stylus pen gently writing on the tablet screen, angled across a textured warm beige linen and pale oak tabletop beside an open clothbound book, an amber glass scented candle, and soft golden-hour window sunlight.',
      'Elevated three-quarter studio shot on a soft matte cream plaster and warm blush-sand surface. Restage the tablet at a fresh perspective angle surrounded by a minimalist ceramic vase with dried botanicals, a fountain pen, an espresso cup, and dramatic architectural window-blind shadows.',
    ];
    const sceneVariation = SCENE_DIRECTIONS[(Math.max(1, conceptIndex) - 1) % SCENE_DIRECTIONS.length];

    const scenePrompt = productImgBuf
      ? `Create a brand-new vertical 2:3 lifestyle photograph with a completely DIFFERENT camera angle, surface, lighting, and props from input_image_0. Take ONLY the digital planner / tablet screen design shown in input_image_0 and restage it inside this fresh scene for "${product.name}": ${sceneVariation} Additional creative direction: ${concept.visualPrompt}. Do NOT copy the original camera angle, wooden table, or background objects from input_image_0 — re-compose and transform the entire environment so it looks like a newly photographed studio shoot, keeping the tablet screen clean and realistic in the upper two-thirds and the bottom quarter softly shadowed and uncluttered for typography. Strictly 50mm f/1.8 DSLR photography, no text overlays, no watermarks, no borders.`
      : `Vertical 2:3 sun-drenched editorial studio lifestyle photograph showcasing "${product.name}": ${sceneVariation} ${concept.visualPrompt}. Sleek tablet displaying a crisp minimalist digital planner page, shot on 50mm f/1.8 DSLR photography, softly darker calmer bottom quarter for text readability, strictly no text overlays, borders, or watermarks.`;

    const trimmedPrompt = scenePrompt.slice(0, 1900);

    const parseCloudflareResponse = async (cfRes: Response): Promise<Buffer> => {
      const contentType = cfRes.headers.get('content-type') || '';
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
        return Buffer.from(json.result.image, 'base64');
      }
      return Buffer.from(await cfRes.arrayBuffer());
    };

    const runFlux2Multipart = async (modelId: string): Promise<Buffer> => {
      const form = new FormData();
      form.append('prompt', trimmedPrompt);
      form.append('width', '1024');
      form.append('height', '1536');
      if (modelId.includes('flux-2-dev')) {
        form.append('steps', '20');
      }

      if (productImgBuf) {
        const refPng = await sharp(productImgBuf)
          .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
          .png()
          .toBuffer();
        form.append('input_image_0', new Blob([new Uint8Array(refPng)], { type: 'image/png' }), 'product.png');
      }

      const res = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAccountId)}/ai/run/${modelId}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfToken}`,
          },
          body: form,
        }
      );
      return parseCloudflareResponse(res);
    };

    const runJsonFallbackModel = async (modelId: string): Promise<Buffer> => {
      const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAccountId)}/ai/run/${modelId}`;
      const callJson = (payload: Record<string, unknown>) =>
        fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        });

      let res = await callJson(
        modelId.includes('flux-1-schnell') ? { prompt: trimmedPrompt, steps: 4 } : { prompt: trimmedPrompt }
      );
      if (!res.ok && res.status === 400) {
        const errPreview = await res.clone().text().catch(() => '');
        if (errPreview.includes('Additional or unevaluated properties') || errPreview.includes('Bad input')) {
          res = await callJson({ prompt: trimmedPrompt });
        }
      }
      return parseCloudflareResponse(res);
    };

    let aiBgBuffer: Buffer;
    if (cfModel.includes('flux-2')) {
      try {
        aiBgBuffer = await runFlux2Multipart(cfModel);
      } catch (flux2Err) {
        const msg = flux2Err instanceof Error ? flux2Err.message : '';
        if (msg.includes('401') || msg.includes('403') || msg.toLowerCase().includes('authentication')) {
          throw flux2Err;
        }
        try {
          aiBgBuffer =
            cfModel !== '@cf/black-forest-labs/flux-2-klein-4b'
              ? await runFlux2Multipart('@cf/black-forest-labs/flux-2-klein-4b')
              : await runJsonFallbackModel('@cf/black-forest-labs/flux-1-schnell');
        } catch {
          aiBgBuffer = await runJsonFallbackModel('@cf/black-forest-labs/flux-1-schnell');
        }
      }
    } else {
      aiBgBuffer = await runJsonFallbackModel(cfModel);
    }

    const fullBleedBg = await sharp(aiBgBuffer)
      .resize(1000, 1500, { fit: 'cover', position: 'centre' })
      .sharpen({ sigma: 0.65 })
      .png()
      .toBuffer();

    const overlaySvg = renderBottomEditorialScrimSvg(buildPhotoDescription());

    await sharp(fullBleedBg)
      .composite([{ input: Buffer.from(overlaySvg), top: 0, left: 0 }])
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
      const overlaySvg = renderBottomEditorialScrimSvg(buildPhotoDescription());

      await sharp(fullBleedPhoto)
        .composite([{ input: Buffer.from(overlaySvg), top: 0, left: 0 }])
        .png({ quality: 92 })
        .toFile(outputPath);

      return `/media/pins/${filename}`;
    }

    // Variant B: Full-bleed edge-to-edge photo + floating warm-cream editorial bottom band
    const headlineLines = wrapLinesForFont(fonts.display, concept.headlineOverlay, 48, 810, 2);
    const subLines = wrapLinesForFont(fonts.body, buildPhotoDescription(), 24, 800, 3);
    const startHeadlineY = headlineLines.length === 1 ? 1244 : 1204;

    const kickerPath = renderVectorText(
      fonts.bold,
      'DIGITAL PDF DOWNLOAD',
      500,
      1130,
      19,
      accent,
      'center',
      3.5
    );
    const headlinePaths = headlineLines
      .map((line, idx) => renderVectorText(fonts.display, line, 500, startHeadlineY + idx * 58, 48, '#22181C', 'center'))
      .join('\n');
    const subStartY = startHeadlineY + headlineLines.length * 58 + 8;
    const subPaths = subLines
      .map((line, idx) => renderVectorText(fonts.body, line, 500, subStartY + idx * 32, 24, '#5E4B52', 'center'))
      .join('\n');

    const overlaySvg = `
    <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
      <rect x="44" y="1076" width="912" height="380" rx="22" fill="#FCF8F4" fill-opacity="0.97" stroke="#E8DCD4" stroke-width="2" />
      <line x1="420" y1="1148" x2="580" y2="1148" stroke="${accent}" stroke-width="2.5" opacity="0.55" />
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
