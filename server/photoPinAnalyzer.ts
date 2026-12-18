import crypto from 'node:crypto';
import path from 'node:path';
import sharp from 'sharp';
import { Type } from '@google/genai';
import type {
  PhotoBoardMatchingMode,
  PhotoOrderMode,
  PhotoPinAnalysisSummary,
  PhotoPinCampaignMode,
  PhotoPinFramingMode,
} from '../src/types.ts';
import { PINS_DIR, listAllExistingPinTitles } from './db.ts';
import {
  fitWrappedText,
  getEditorialFonts,
  renderVectorText,
  resolveImageUrlToBuffer,
  tryGetGeminiClient,
} from './gemini.ts';
import { formatReadableAiError, generateGeminiWithFallback } from './geminiRetry.ts';

export const MAX_PHOTO_PIN_UPLOADS = 30;

export interface AnalyzedPhotoPinDraft {
  primaryImageUrl: string;
  headlineOverlay: string;
  seoTitle: string;
  seoDescription: string;
  keywords: string[];
  hashtags: string[];
  recommendedBoardId: string | null;
  recommendedBoardName: string | null;
}

export interface AnalyzeProductPhotosResult {
  analysis: PhotoPinAnalysisSummary;
  drafts: AnalyzedPhotoPinDraft[];
}

interface BoardOption {
  id: string;
  name: string;
  description?: string;
}

function clampCleanText(value: unknown, maxLen: number): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001F\u007F\u200B-\u200D\uFEFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .trim();
}

function sanitizeDescriptionText(value: unknown, maxLen = 780): string {
  return String(value ?? '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/(?:^|\s)#[\w-]+/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim()
    .slice(0, maxLen)
    .trim();
}

function normalizeKeywordList(items: unknown, fallback: string[], maxItems = 8): string[] {
  const raw = Array.isArray(items) ? items : [];
  const clean = raw
    .map((x) => clampCleanText(String(x || '').replace(/^#+/, ''), 45))
    .filter((x) => x.length >= 2);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of [...clean, ...fallback]) {
    const key = item.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
      if (out.length >= maxItems) break;
    }
  }
  return out;
}

function normalizeTitleKey(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function shuffleArrayRandomly<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function matchBestBoardLocally(
  boards: BoardOption[],
  searchText: string
): BoardOption | null {
  if (!boards.length) return null;
  const normalized = searchText.toLowerCase();
  const tokens = normalized
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);

  let bestBoard: BoardOption | null = null;
  let bestScore = -1;

  for (const board of boards) {
    const haystack = `${board.name} ${board.description || ''}`.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (haystack.includes(token)) {
        score += board.name.toLowerCase().includes(token) ? 3 : 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestBoard = board;
    }
  }

  return bestScore > 0 ? bestBoard : boards[0];
}

function resolveBoardFromNameOrId(
  boards: BoardOption[],
  recommendedNameOrId: unknown
): BoardOption | null {
  if (!boards.length || !recommendedNameOrId) return null;
  const target = String(recommendedNameOrId).trim().toLowerCase();
  if (!target) return null;
  const exactId = boards.find((b) => b.id.toLowerCase() === target);
  if (exactId) return exactId;
  const exactName = boards.find((b) => b.name.toLowerCase() === target);
  if (exactName) return exactName;
  const partialName = boards.find(
    (b) => b.name.toLowerCase().includes(target) || target.includes(b.name.toLowerCase())
  );
  return partialName ?? null;
}

function ensureUniqueSeoTitle(
  candidateTitle: string,
  usedTitleKeys: Set<string>,
  context: {
    productName: string;
    keywords: string[];
    highlights: string[];
    audience: string;
    headline: string;
    index: number;
  }
): string {
  const cleanCandidate = clampCleanText(
    candidateTitle.replace(/^(?:pic|photo|image|slide)\s*#?\d+[\s:–—-]*/i, ''),
    95
  );
  const candidateKey = normalizeTitleKey(cleanCandidate);
  if (candidateKey.length >= 8 && !usedTitleKeys.has(candidateKey)) {
    usedTitleKeys.add(candidateKey);
    return cleanCandidate;
  }

  const baseName = clampCleanText(context.productName, 48) || 'Featured Product';
  const kwPool = shuffleArrayRandomly(
    [...context.keywords, ...context.highlights]
      .map((k) => clampCleanText(k, 38))
      .filter((k) => k.length >= 3)
  );

  const angleModifiers = shuffleArrayRandomly([
    'Everyday Favorite',
    'Curated Style Spotlight',
    'Thoughtful Gift Pick',
    'Signature Design View',
    'Modern Shop Highlight',
    'Handpicked Feature Guide',
    'Detail & Craft Showcase',
    'Inspiring Daily Essential',
    'Aesthetic Collection Pick',
    'Must-Have Idea for You',
    'Fresh Inspiration Look',
    'Creative Lifestyle Choice',
    'Minimalist Detail View',
    'Timeless Gift Inspiration',
    'Trending Shop Discovery',
    'Quality Craft Closeup',
    'Practical & Stylish Pick',
    'Studio Favorite Highlight',
  ]);

  const candidateBank: string[] = [];

  for (const kw of kwPool) {
    candidateBank.push(`${baseName} — ${kw}`);
    candidateBank.push(`${kw}: ${baseName}`);
    candidateBank.push(`Discover ${baseName} with ${kw}`);
  }

  for (const mod of angleModifiers) {
    candidateBank.push(`${baseName} | ${mod}`);
    candidateBank.push(`${mod}: ${baseName}`);
  }

  if (context.headline) {
    candidateBank.push(`${clampCleanText(context.headline, 44)} — ${baseName}`);
  }

  if (context.audience) {
    const shortAudience = clampCleanText(context.audience.split(/[,;]/)[0], 34);
    if (shortAudience) {
      candidateBank.push(`${baseName} for ${shortAudience}`);
    }
  }

  for (const kw of kwPool) {
    for (const mod of angleModifiers.slice(0, 6)) {
      candidateBank.push(`${baseName} | ${kw} · ${mod}`);
    }
  }

  for (const rawOption of candidateBank) {
    const cleaned = clampCleanText(rawOption, 95);
    const key = normalizeTitleKey(cleaned);
    if (key.length >= 8 && !usedTitleKeys.has(key)) {
      usedTitleKeys.add(key);
      return cleaned;
    }
  }

  // Last-resort guaranteed collision-free natural combination
  const extraAdjectives = ['Refined', 'Bespoke', 'Chic', 'Classic', 'Vibrant', 'Artisan', 'Cozy', 'Sleek'];
  const extraNouns = ['Edition', 'Showcase', 'Highlight', 'Feature', 'Lookbook', 'Pick', 'Idea', 'Finds'];
  for (let attempt = 0; attempt < 40; attempt++) {
    const adj = extraAdjectives[(context.index + attempt) % extraAdjectives.length];
    const noun = extraNouns[(attempt * 3 + crypto.randomInt(0, extraNouns.length)) % extraNouns.length];
    const kw = kwPool[attempt % Math.max(1, kwPool.length)] || 'Shop Favorite';
    const synthesized = clampCleanText(`${adj} ${baseName} — ${kw} ${noun}`, 95);
    const key = normalizeTitleKey(synthesized);
    if (!usedTitleKeys.has(key)) {
      usedTitleKeys.add(key);
      return synthesized;
    }
  }

  const finalTitle = clampCleanText(`${baseName} — Curated ${crypto.randomBytes(2).toString('hex')}`, 95);
  usedTitleKeys.add(normalizeTitleKey(finalTitle));
  return finalTitle;
}

export async function preparePhotoPinAsset1000x1500(params: {
  sourceImageUrl: string;
  framingMode: PhotoPinFramingMode;
  headlineOverlay?: string;
  productName?: string;
}): Promise<string> {
  const buf = await resolveImageUrlToBuffer(params.sourceImageUrl);
  if (!buf) {
    throw new Error('Uploaded product photo could not be read from the server.');
  }

  const width = 1000;
  const height = 1500;
  const framing = params.framingMode;
  let canvasBuf: Buffer;

  if (framing === 'cover_crop') {
    canvasBuf = await sharp(buf)
      .rotate()
      .resize(width, height, { fit: 'cover', position: 'attention' })
      .sharpen({ sigma: 0.45 })
      .png()
      .toBuffer();
  } else if (framing === 'headline_card') {
    const baseImg = await sharp(buf)
      .rotate()
      .resize(width, height, { fit: 'cover', position: 'attention' })
      .sharpen({ sigma: 0.45 })
      .png()
      .toBuffer();

    const headline = clampCleanText(params.headlineOverlay || params.productName || 'Featured Product', 64);
    const subtitle = clampCleanText(params.productName && params.headlineOverlay ? params.productName : '', 54);
    const { display, body } = getEditorialFonts();
    const fittedTitle = fitWrappedText(display, headline, [58, 50, 44, 38], 840, 2);
    const lineHeight = Math.round(fittedTitle.fontSize * 1.18);
    const subFitted = subtitle ? fitWrappedText(body, subtitle, [26, 22], 840, 1) : { lines: [], fontSize: 22 };

    const totalTextHeight =
      fittedTitle.lines.length * lineHeight + (subFitted.lines.length > 0 ? 44 : 0);
    const firstLineY = Math.max(1080, 1420 - totalTextHeight);

    const titlePaths = fittedTitle.lines
      .map((line, idx) =>
        renderVectorText(display, line, 500, firstLineY + idx * lineHeight, fittedTitle.fontSize, '#FFFFFF', 'center')
      )
      .join('');

    const subPaths =
      subFitted.lines.length > 0
        ? renderVectorText(
            body,
            subFitted.lines[0],
            500,
            firstLineY + fittedTitle.lines.length * lineHeight + 18,
            subFitted.fontSize,
            '#F5E6EA',
            'center'
          )
        : '';

    const overlaySvg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="photoBottomGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#1A1115" stop-opacity="0" />
          <stop offset="52%" stop-color="#1A1115" stop-opacity="0" />
          <stop offset="76%" stop-color="#1A1115" stop-opacity="0.72" />
          <stop offset="100%" stop-color="#120B0E" stop-opacity="0.92" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="${width}" height="${height}" fill="url(#photoBottomGrad)" />
      <rect x="440" y="${firstLineY - 62}" width="120" height="4" rx="2" fill="#E88DA8" />
      ${titlePaths}
      ${subPaths}
    </svg>`;

    canvasBuf = await sharp(baseImg)
      .composite([{ input: Buffer.from(overlaySvg), top: 0, left: 0 }])
      .png()
      .toBuffer();
  } else {
    const bgLayer = await sharp(buf)
      .rotate()
      .resize(width, height, { fit: 'cover', position: 'centre' })
      .blur(26)
      .modulate({ brightness: 0.92, saturation: 0.85 })
      .png()
      .toBuffer();

    const fgFitted = await sharp(buf)
      .rotate()
      .resize(880, 1340, { fit: 'inside', withoutEnlargement: false })
      .sharpen({ sigma: 0.45 })
      .png()
      .toBuffer();

    const fgMeta = await sharp(fgFitted).metadata();
    const fw = fgMeta.width || 840;
    const fh = fgMeta.height || 1000;
    const pad = 18;
    const cardW = fw + pad * 2;
    const cardH = fh + pad * 2;
    const cardLeft = Math.round((width - cardW) / 2);
    const cardTop = Math.round((height - cardH) / 2);

    const radius = 16;
    const roundedMask = `<svg width="${fw}" height="${fh}" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="${fw}" height="${fh}" rx="${radius}" ry="${radius}" fill="#FFFFFF"/></svg>`;
    const roundedFg = await sharp(fgFitted)
      .ensureAlpha()
      .composite([{ input: Buffer.from(roundedMask), blend: 'dest-in' }])
      .png()
      .toBuffer();

    const cardFrameSvg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <rect x="${cardLeft + 6}" y="${cardTop + 14}" width="${cardW}" height="${cardH}" rx="26" ry="26" fill="#181014" fill-opacity="0.22" />
      <rect x="${cardLeft}" y="${cardTop}" width="${cardW}" height="${cardH}" rx="24" ry="24" fill="#FCF9F6" fill-opacity="0.96" stroke="#EAE0D8" stroke-width="2" />
    </svg>`;

    canvasBuf = await sharp(bgLayer)
      .composite([
        { input: Buffer.from(cardFrameSvg), top: 0, left: 0 },
        { input: roundedFg, top: cardTop + pad, left: cardLeft + pad },
      ])
      .png()
      .toBuffer();
  }

  const filename = `photo_pin_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.png`;
  const outputPath = path.resolve(PINS_DIR, filename);
  await sharp(canvasBuf).png().toFile(outputPath);
  return `/media/pins/${filename}`;
}

export async function analyzeProductPhotosAndDraftPins(params: {
  images: string[];
  productName?: string;
  etsyUrl?: string;
  notes?: string;
  campaignMode: PhotoPinCampaignMode;
  photoOrderMode?: PhotoOrderMode;
  requestedPinCount?: number;
  primaryImageIndex?: number;
  availableBoards?: BoardOption[];
  boardMatchingMode?: PhotoBoardMatchingMode;
  existingTitles?: string[];
}): Promise<AnalyzeProductPhotosResult> {
  const cleanImages = params.images.filter(Boolean).slice(0, MAX_PHOTO_PIN_UPLOADS);
  if (cleanImages.length === 0) {
    throw new Error('Upload at least 1 product photo before analyzing.');
  }

  const photoOrderMode: PhotoOrderMode = params.photoOrderMode === 'ordered' ? 'ordered' : 'random';
  const availableBoards = params.availableBoards ?? [];
  const boardMatchingMode: PhotoBoardMatchingMode =
    params.boardMatchingMode === 'auto_match' && availableBoards.length > 0 ? 'auto_match' : 'selected';

  // Build list of target images based on campaignMode + randomization
  let targetImages: string[];
  if (params.campaignMode === 'single_pin') {
    const manualIdx =
      typeof params.primaryImageIndex === 'number' && params.primaryImageIndex >= 0
        ? Math.min(cleanImages.length - 1, Math.trunc(params.primaryImageIndex))
        : null;
    const chosenIdx =
      photoOrderMode === 'random' && manualIdx === null
        ? crypto.randomInt(0, cleanImages.length)
        : manualIdx ?? 0;
    targetImages = [cleanImages[chosenIdx]];
  } else if (params.campaignMode === 'random_subset') {
    const desiredCount = Math.max(
      1,
      Math.min(cleanImages.length, Math.trunc(params.requestedPinCount ?? Math.min(5, cleanImages.length)))
    );
    targetImages = shuffleArrayRandomly(cleanImages).slice(0, desiredCount);
  } else {
    targetImages = photoOrderMode === 'random' ? shuffleArrayRandomly(cleanImages) : [...cleanImages];
  }

  // Combine caller-supplied + database titles to guarantee zero repeated titles
  const dbTitles = params.existingTitles ?? listAllExistingPinTitles(400);
  const usedTitleKeys = new Set<string>(dbTitles.map(normalizeTitleKey).filter(Boolean));

  // Prepare resized image thumbnails for Gemini Vision
  const thumbMaxDim = cleanImages.length > 12 ? 512 : 768;
  const thumbQuality = cleanImages.length > 12 ? 80 : 86;
  const payloadByUrl = new Map<string, string>();
  const allPayloads: Array<{ url: string; base64: string }> = [];

  for (const imgUrl of cleanImages) {
    const buf = await resolveImageUrlToBuffer(imgUrl);
    if (!buf) continue;
    try {
      const thumb = await sharp(buf)
        .rotate()
        .resize(thumbMaxDim, thumbMaxDim, { fit: 'inside' })
        .jpeg({ quality: thumbQuality })
        .toBuffer();
      const b64 = thumb.toString('base64');
      payloadByUrl.set(imgUrl, b64);
      allPayloads.push({ url: imgUrl, base64: b64 });
    } catch {
      // Skip unreadable thumbnail
    }
  }

  const buildFallback = (): AnalyzeProductPhotosResult => {
    const fallbackName = clampCleanText(params.productName, 90) || 'Featured Shop Product';
    const fallbackAudience = 'Shoppers & gift buyers looking for quality finds';
    const fallbackKeywords = normalizeKeywordList(
      fallbackName.split(/\s+/).filter((w) => w.length >= 3),
      ['gift idea', 'shop small', 'pinterest finds', 'product showcase', 'best seller', 'trending find'],
      8
    );
    const notesSnippet = clampCleanText(params.notes, 200);
    const summaryText = notesSnippet
      ? `${fallbackName} — ${notesSnippet}`
      : `Showcasing ${fallbackName} with crisp photography tailored for Pinterest discovery.`;
    const visualHighlights = [
      `${cleanImages.length} product ${cleanImages.length === 1 ? 'photo' : 'photos'} reviewed`,
      'Distinct non-repeating Pinterest angle crafted per pin',
      'Clean product showcase ready for board scheduling',
    ];
    const matchedBoard =
      boardMatchingMode === 'auto_match'
        ? matchBestBoardLocally(availableBoards, `${fallbackName} ${notesSnippet} ${fallbackKeywords.join(' ')}`)
        : null;

    const fbUsedKeys = new Set<string>(usedTitleKeys);
    const drafts: AnalyzedPhotoPinDraft[] = targetImages.map((imgUrl, idx) => {
      const angleModifiers = [
        'Closer Look & Details',
        'Everyday Styling Idea',
        'Thoughtful Gift Inspiration',
        'Signature Design Feature',
        'Modern Shop Favorite',
        'Quality Craft Spotlight',
        'Curated Aesthetic Pick',
        'Daily Essential Showcase',
      ];
      const angleSuffix = angleModifiers[(idx + crypto.randomInt(0, angleModifiers.length)) % angleModifiers.length];
      const headlineOverlay = clampCleanText(`${fallbackName}`, 54);
      const seoTitle = ensureUniqueSeoTitle(`${fallbackName} — ${angleSuffix}`, fbUsedKeys, {
        productName: fallbackName,
        keywords: fallbackKeywords,
        highlights: visualHighlights,
        audience: fallbackAudience,
        headline: headlineOverlay,
        index: idx,
      });
      const seoDescription = sanitizeDescriptionText(
        `${fallbackName}. ${
          notesSnippet ? `${notesSnippet}. ` : ''
        }Explore the ${angleSuffix.toLowerCase()}, clean design, and craftsmanship shown in this photo. Save this pin to revisit later or click through to view more in the shop.`
      );
      return {
        primaryImageUrl: imgUrl,
        headlineOverlay,
        seoTitle,
        seoDescription,
        keywords: fallbackKeywords,
        hashtags: fallbackKeywords.map((k) => k.toLowerCase().replace(/[^a-z0-9]+/g, '')).filter(Boolean).slice(0, 5),
        recommendedBoardId: matchedBoard?.id ?? null,
        recommendedBoardName: matchedBoard?.name ?? null,
      };
    });

    return {
      analysis: {
        detectedProductName: fallbackName,
        productSummary: summaryText,
        targetAudience: fallbackAudience,
        visualHighlights,
        keywords: fallbackKeywords,
        usedAiVision: false,
        recommendedBoardName: matchedBoard?.name ?? null,
      },
      drafts,
    };
  };

  const ai = tryGetGeminiClient();
  if (!ai || allPayloads.length === 0) {
    return buildFallback();
  }

  // Helper to run 1 Gemini Vision batch (<= 10 target pins per call for clean, complete JSON)
  const runGeminiBatch = async (paramsBatch: {
    contextPayloads: Array<{ url: string; base64: string }>;
    batchImages: string[];
    alreadyUsedTitles: string[];
    knownAnalysis?: PhotoPinAnalysisSummary | null;
    isSingleRandomPick: boolean;
  }): Promise<{
    analysis?: Partial<PhotoPinAnalysisSummary> & { recommendedBoardName?: string };
    pins: Array<{
      photoIndex?: number;
      headlineOverlay?: string;
      seoTitle?: string;
      seoDescription?: string;
      keywords?: string[];
      hashtags?: string[];
      recommendedBoardName?: string;
    }>;
  } | null> => {
    const boardInstruction =
      boardMatchingMode === 'auto_match' && availableBoards.length > 0
        ? `\nAvailable Pinterest Boards (choose the single best matching board name for this product/pin):\n${availableBoards
            .slice(0, 35)
            .map((b) => `- "${b.name}"${b.description ? ` (${clampCleanText(b.description, 80)})` : ''}`)
            .join('\n')}\n`
        : '';

    const forbiddenList = paramsBatch.alreadyUsedTitles.slice(0, 90);
    const forbiddenPrompt =
      forbiddenList.length > 0
        ? `\nFORBIDDEN ALREADY-USED TITLES (NEVER repeat, reuse, or slightly tweak these exact titles):\n${forbiddenList
            .map((t) => `- ${t}`)
            .join('\n')}\n`
        : '';

    const prompt = `You are an expert Pinterest SEO strategist, e-commerce copywriter, and product analyst.

Analyze the attached product photos of ONE product (${allPayloads.length} total photos uploaded).
${
  paramsBatch.knownAnalysis
    ? `Already identified product context:
- Product Name: ${paramsBatch.knownAnalysis.detectedProductName}
- Summary: ${paramsBatch.knownAnalysis.productSummary}
- Target Buyer: ${paramsBatch.knownAnalysis.targetAudience}`
    : `User-provided context (use if provided; otherwise infer accurately from the photos):
- Optional Product Name: ${params.productName?.trim() || 'Not specified — detect clearly from the photos'}
- Optional Destination URL: ${params.etsyUrl?.trim() || 'Not specified'}
- Optional Seller Notes: ${params.notes?.trim() || 'None'}`
}
${boardInstruction}
${forbiddenPrompt}
Task:
Write ${paramsBatch.batchImages.length} Pinterest pin${paramsBatch.batchImages.length === 1 ? '' : 's'} ready to publish:
${
  paramsBatch.isSingleRandomPick
    ? `- Analyze all attached photos together and pick 1 standout photo (set photoIndex to 0..${
        paramsBatch.contextPayloads.length - 1
      }) for a single high-converting Pinterest pin combining insights from all angles.`
    : `- Write 1 distinct Pinterest pin for EACH of the ${paramsBatch.batchImages.length} target photos below (in exact order 1..${paramsBatch.batchImages.length}). Give EVERY pin a completely fresh hook, angle, headline, and 100% unique title!`
}

Strict Rules:
- EVERY seoTitle MUST BE 100% UNIQUE. Never repeat any title from another pin or the forbidden list above. Vary hooks naturally (benefits, aesthetic detail, gift idea, use case, materials, problem solved).
- 100% accurate English spelling with zero typos.
- Do NOT include "Pic 1", "Photo 1", "Image 2", "(1)", or "#1" numbering in titles or headlines.
- Do NOT include URLs, domain names, or hashtags (#) inside seoDescription.
- seoTitle must be 35-95 characters, catchy, keyword-rich, and clear for Pinterest search.
- seoDescription must be 200-460 characters, benefit-focused, describing what is visible in that photo.
- keywords: 6 high-intent Pinterest search phrases (without #).
- hashtags: 5 short topical tag words (without #).
- headlineOverlay: 3-7 punchy words suitable for a framed pin card.`;

    const jsonSchema = {
      type: 'object',
      properties: {
        detectedProductName: { type: 'string' },
        productSummary: { type: 'string' },
        targetAudience: { type: 'string' },
        recommendedBoardName: { type: 'string' },
        visualHighlights: { type: 'array', items: { type: 'string' } },
        keywords: { type: 'array', items: { type: 'string' } },
        pins: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              photoIndex: { type: 'integer' },
              headlineOverlay: { type: 'string' },
              seoTitle: { type: 'string' },
              seoDescription: { type: 'string' },
              recommendedBoardName: { type: 'string' },
              keywords: { type: 'array', items: { type: 'string' } },
              hashtags: { type: 'array', items: { type: 'string' } },
            },
            required: ['headlineOverlay', 'seoTitle', 'seoDescription', 'keywords', 'hashtags'],
          },
        },
      },
      required: ['detectedProductName', 'productSummary', 'targetAudience', 'visualHighlights', 'keywords', 'pins'],
    };

    let rawText = '';

    try {
      const interactionInput: Array<
        { type: 'image'; mime_type: string; data: string } | { type: 'text'; text: string }
      > = [];
      paramsBatch.contextPayloads.forEach((img, idx) => {
        interactionInput.push({ type: 'text', text: `Photo ${idx + 1}:` });
        interactionInput.push({ type: 'image', mime_type: 'image/jpeg', data: img.base64 });
      });
      interactionInput.push({ type: 'text', text: prompt });

      const interaction = await ai.interactions.create({
        model: 'gemini-4-hydrogen',
        input: interactionInput,
        system_instruction:
          'Return strictly valid JSON matching the requested schema. Proofread every word carefully so there are zero spelling mistakes and zero repeated titles.',
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: jsonSchema,
        },
        store: false,
      });
      rawText = (interaction.output_text ?? '').trim();
    } catch (err) {
      console.warn('[photoPinAnalyzer] interactions.create fallback:', formatReadableAiError(err));
    }

    if (!rawText) {
      try {
        const parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [];
        paramsBatch.contextPayloads.forEach((img, idx) => {
          parts.push({ text: `Photo ${idx + 1}:` });
          parts.push({ inlineData: { data: img.base64, mimeType: 'image/jpeg' } });
        });
        parts.push({ text: prompt });

        const genRes = await generateGeminiWithFallback(ai, {
          contents: { parts },
          config: {
            systemInstruction:
              'Return strictly valid JSON matching the schema. Proofread every word so there are zero spelling mistakes and zero repeated titles.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                detectedProductName: { type: Type.STRING },
                productSummary: { type: Type.STRING },
                targetAudience: { type: Type.STRING },
                recommendedBoardName: { type: Type.STRING },
                visualHighlights: { type: Type.ARRAY, items: { type: Type.STRING } },
                keywords: { type: Type.ARRAY, items: { type: Type.STRING } },
                pins: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      photoIndex: { type: Type.INTEGER },
                      headlineOverlay: { type: Type.STRING },
                      seoTitle: { type: Type.STRING },
                      seoDescription: { type: Type.STRING },
                      recommendedBoardName: { type: Type.STRING },
                      keywords: { type: Type.ARRAY, items: { type: Type.STRING } },
                      hashtags: { type: Type.ARRAY, items: { type: Type.STRING } },
                    },
                    required: ['headlineOverlay', 'seoTitle', 'seoDescription', 'keywords', 'hashtags'],
                  },
                },
              },
              required: [
                'detectedProductName',
                'productSummary',
                'targetAudience',
                'visualHighlights',
                'keywords',
                'pins',
              ],
            },
          },
        });
        rawText = (genRes.text ?? '').trim();
      } catch (err) {
        console.warn('[photoPinAnalyzer] Gemini vision unavailable:', formatReadableAiError(err));
      }
    }

    if (!rawText) return null;

    const cleanedJson = rawText
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    let parsed: {
      detectedProductName?: string;
      productSummary?: string;
      targetAudience?: string;
      recommendedBoardName?: string;
      visualHighlights?: string[];
      keywords?: string[];
      pins?: Array<{
        photoIndex?: number;
        headlineOverlay?: string;
        seoTitle?: string;
        seoDescription?: string;
        recommendedBoardName?: string;
        keywords?: string[];
        hashtags?: string[];
      }>;
    } | null = null;

    try {
      parsed = JSON.parse(cleanedJson);
    } catch {
      const first = cleanedJson.indexOf('{');
      const last = cleanedJson.lastIndexOf('}');
      if (first >= 0 && last > first) {
        try {
          parsed = JSON.parse(cleanedJson.slice(first, last + 1));
        } catch {
          parsed = null;
        }
      }
    }

    if (!parsed || !Array.isArray(parsed.pins) || parsed.pins.length === 0) {
      return null;
    }

    return {
      analysis: {
        detectedProductName: parsed.detectedProductName,
        productSummary: parsed.productSummary,
        targetAudience: parsed.targetAudience,
        recommendedBoardName: parsed.recommendedBoardName,
        visualHighlights: parsed.visualHighlights,
        keywords: parsed.keywords,
      },
      pins: parsed.pins,
    };
  };

  const fallbackResult = buildFallback();
  let masterAnalysis: PhotoPinAnalysisSummary | null = null;
  const finalDrafts: AnalyzedPhotoPinDraft[] = [];
  const runningTitlesList = [...dbTitles];
  let anyAiVisionSucceeded = false;

  const isSingleRandomPick =
    params.campaignMode === 'single_pin' &&
    photoOrderMode === 'random' &&
    (params.primaryImageIndex === undefined || params.primaryImageIndex === null || params.primaryImageIndex < 0);

  if (params.campaignMode === 'single_pin') {
    const contextPayloads = allPayloads.slice(0, 12);
    const batchRes = await runGeminiBatch({
      contextPayloads,
      batchImages: targetImages,
      alreadyUsedTitles: runningTitlesList,
      isSingleRandomPick,
    });

    if (!batchRes) {
      return fallbackResult;
    }
    anyAiVisionSucceeded = true;

    const detectedName =
      clampCleanText(params.productName, 90) ||
      clampCleanText(batchRes.analysis?.detectedProductName, 90) ||
      fallbackResult.analysis.detectedProductName;
    const productKeywords = normalizeKeywordList(
      batchRes.analysis?.keywords,
      fallbackResult.analysis.keywords,
      8
    );
    const summaryText =
      clampCleanText(batchRes.analysis?.productSummary, 360) || fallbackResult.analysis.productSummary;
    const audienceText =
      clampCleanText(batchRes.analysis?.targetAudience, 160) || fallbackResult.analysis.targetAudience;
    const highlights = normalizeKeywordList(
      batchRes.analysis?.visualHighlights,
      fallbackResult.analysis.visualHighlights,
      5
    );
    const rawDraft = batchRes.pins[0];

    let chosenImgUrl = targetImages[0];
    if (
      isSingleRandomPick &&
      typeof rawDraft?.photoIndex === 'number' &&
      rawDraft.photoIndex >= 0 &&
      rawDraft.photoIndex < contextPayloads.length
    ) {
      chosenImgUrl = contextPayloads[rawDraft.photoIndex].url;
    }

    const matchedBoard =
      boardMatchingMode === 'auto_match'
        ? resolveBoardFromNameOrId(
            availableBoards,
            rawDraft?.recommendedBoardName || batchRes.analysis?.recommendedBoardName
          ) ??
          matchBestBoardLocally(availableBoards, `${detectedName} ${summaryText} ${productKeywords.join(' ')}`)
        : null;

    masterAnalysis = {
      detectedProductName: detectedName,
      productSummary: summaryText,
      targetAudience: audienceText,
      visualHighlights: highlights,
      keywords: productKeywords,
      usedAiVision: true,
      recommendedBoardName: matchedBoard?.name ?? null,
    };

    const headlineOverlay =
      clampCleanText(rawDraft?.headlineOverlay, 60) || clampCleanText(detectedName, 54);
    const uniqueTitle = ensureUniqueSeoTitle(rawDraft?.seoTitle || '', usedTitleKeys, {
      productName: detectedName,
      keywords: productKeywords,
      highlights,
      audience: audienceText,
      headline: headlineOverlay,
      index: 0,
    });
    const seoDescription =
      sanitizeDescriptionText(rawDraft?.seoDescription, 780) || fallbackResult.drafts[0].seoDescription;
    const pinKeywords = normalizeKeywordList(rawDraft?.keywords, productKeywords, 6);
    const pinHashtags = normalizeKeywordList(
      rawDraft?.hashtags,
      pinKeywords.map((k) => k.toLowerCase().replace(/[^a-z0-9]+/g, '')).filter(Boolean),
      5
    );

    finalDrafts.push({
      primaryImageUrl: chosenImgUrl,
      headlineOverlay,
      seoTitle: uniqueTitle,
      seoDescription,
      keywords: pinKeywords,
      hashtags: pinHashtags,
      recommendedBoardId: matchedBoard?.id ?? null,
      recommendedBoardName: matchedBoard?.name ?? null,
    });
  } else {
    // Process target images in batches of up to 10 so even 30 photos complete reliably
    const BATCH_SIZE = 10;
    for (let offset = 0; offset < targetImages.length; offset += BATCH_SIZE) {
      const sliceUrls = targetImages.slice(offset, offset + BATCH_SIZE);
      const batchPayloads: Array<{ url: string; base64: string }> = [];
      for (const u of sliceUrls) {
        const b64 = payloadByUrl.get(u);
        if (b64) batchPayloads.push({ url: u, base64: b64 });
      }
      if (batchPayloads.length === 0) continue;

      const batchRes = await runGeminiBatch({
        contextPayloads: batchPayloads,
        batchImages: sliceUrls,
        alreadyUsedTitles: runningTitlesList,
        knownAnalysis: masterAnalysis,
        isSingleRandomPick: false,
      });

      if (!batchRes) {
        // Use fallback for this slice while preserving strict unique titles
        const sliceFb = fallbackResult.drafts.slice(offset, offset + sliceUrls.length);
        for (let i = 0; i < sliceUrls.length; i++) {
          const fbItem = sliceFb[i] ?? fallbackResult.drafts[0];
          const uniqueTitle = ensureUniqueSeoTitle(fbItem.seoTitle, usedTitleKeys, {
            productName: masterAnalysis?.detectedProductName || fallbackResult.analysis.detectedProductName,
            keywords: masterAnalysis?.keywords || fallbackResult.analysis.keywords,
            highlights: masterAnalysis?.visualHighlights || fallbackResult.analysis.visualHighlights,
            audience: masterAnalysis?.targetAudience || fallbackResult.analysis.targetAudience,
            headline: fbItem.headlineOverlay,
            index: offset + i,
          });
          runningTitlesList.unshift(uniqueTitle);
          finalDrafts.push({
            ...fbItem,
            primaryImageUrl: sliceUrls[i],
            seoTitle: uniqueTitle,
          });
        }
        continue;
      }

      anyAiVisionSucceeded = true;

      if (!masterAnalysis) {
        const detectedName =
          clampCleanText(params.productName, 90) ||
          clampCleanText(batchRes.analysis?.detectedProductName, 90) ||
          fallbackResult.analysis.detectedProductName;
        const productKeywords = normalizeKeywordList(
          batchRes.analysis?.keywords,
          fallbackResult.analysis.keywords,
          8
        );
        const summaryText =
          clampCleanText(batchRes.analysis?.productSummary, 360) || fallbackResult.analysis.productSummary;
        const audienceText =
          clampCleanText(batchRes.analysis?.targetAudience, 160) || fallbackResult.analysis.targetAudience;
        const highlights = normalizeKeywordList(
          batchRes.analysis?.visualHighlights,
          fallbackResult.analysis.visualHighlights,
          5
        );
        const batchBoard =
          boardMatchingMode === 'auto_match'
            ? resolveBoardFromNameOrId(availableBoards, batchRes.analysis?.recommendedBoardName) ??
              matchBestBoardLocally(availableBoards, `${detectedName} ${summaryText} ${productKeywords.join(' ')}`)
            : null;

        masterAnalysis = {
          detectedProductName: detectedName,
          productSummary: summaryText,
          targetAudience: audienceText,
          visualHighlights: highlights,
          keywords: productKeywords,
          usedAiVision: true,
          recommendedBoardName: batchBoard?.name ?? null,
        };
      }

      for (let i = 0; i < sliceUrls.length; i++) {
        const rawDraft = batchRes.pins[i] ?? batchRes.pins[i % batchRes.pins.length];
        const fbItem = fallbackResult.drafts[offset + i] ?? fallbackResult.drafts[0];
        const headlineOverlay =
          clampCleanText(rawDraft?.headlineOverlay, 60) ||
          clampCleanText(masterAnalysis.detectedProductName, 54);
        const uniqueTitle = ensureUniqueSeoTitle(rawDraft?.seoTitle || '', usedTitleKeys, {
          productName: masterAnalysis.detectedProductName,
          keywords: masterAnalysis.keywords,
          highlights: masterAnalysis.visualHighlights,
          audience: masterAnalysis.targetAudience,
          headline: headlineOverlay,
          index: offset + i,
        });
        runningTitlesList.unshift(uniqueTitle);

        const seoDescription =
          sanitizeDescriptionText(rawDraft?.seoDescription, 780) || fbItem.seoDescription;
        const pinKeywords = normalizeKeywordList(rawDraft?.keywords, masterAnalysis.keywords, 6);
        const pinHashtags = normalizeKeywordList(
          rawDraft?.hashtags,
          pinKeywords.map((k) => k.toLowerCase().replace(/[^a-z0-9]+/g, '')).filter(Boolean),
          5
        );
        const draftBoard =
          boardMatchingMode === 'auto_match'
            ? resolveBoardFromNameOrId(
                availableBoards,
                rawDraft?.recommendedBoardName || masterAnalysis.recommendedBoardName
              ) ??
              matchBestBoardLocally(
                availableBoards,
                `${masterAnalysis.detectedProductName} ${uniqueTitle} ${pinKeywords.join(' ')}`
              )
            : null;

        finalDrafts.push({
          primaryImageUrl: sliceUrls[i],
          headlineOverlay,
          seoTitle: uniqueTitle,
          seoDescription,
          keywords: pinKeywords,
          hashtags: pinHashtags,
          recommendedBoardId: draftBoard?.id ?? null,
          recommendedBoardName: draftBoard?.name ?? null,
        });
      }
    }
  }

  return {
    analysis: masterAnalysis ?? { ...fallbackResult.analysis, usedAiVision: anyAiVisionSucceeded },
    drafts: finalDrafts.length > 0 ? finalDrafts : fallbackResult.drafts,
  };
}
