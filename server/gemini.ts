import { GoogleGenAI, Type } from '@google/genai';
import opentype, { type Font } from 'opentype.js';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { EtsyProduct, ImageSourceMode } from '../src/types.ts';
import { PINS_DIR, UPLOADS_DIR } from './db.ts';
import { signMediaUrl } from './auth.ts';
import { extractSharpScreenContent, restoreSharpScreenOntoScene, type ExtractedScreen } from './screenRestore.ts';
import { formatReadableAiError, generateGeminiWithFallback } from './geminiRetry.ts';
import {
  CURATED_PIN_STYLES,
  detectCustomPromptStylePlan,
  getStyleByNameOrId,
  getStyleModeLabel,
  promptAllowsHumanHands,
  type PinPresentationMedium,
  type PinVisualStyle,
  type PromotionalStyleMode,
} from './pinStyles.ts';
import { inspectPinImageQuality, type PinQualityReport } from './pinQualityCheck.ts';
import {
  extractPlannerPageStructure,
  renderTransformedPlannerSheet,
  type ExtractedPlannerPage,
} from './pageTransform.ts';
import {
  renderDeskFeaturePosterOntoBackdrop,
  type DeskPosterVariant,
} from './deskFeaturePoster.ts';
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
  styleMode?: PromotionalStyleMode;
  styleFitReason?: string;
}

export interface PageStyleRecommendationInput {
  pageLabel: string | null;
  sourceUrl: string | null;
}

export interface PageStyleRecommendation {
  styleMode: PromotionalStyleMode;
  fitReason: string;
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

function wordSafeClamp(text: string, maxLen: number): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen).replace(/\s+\S*$/, '').replace(/[-—–·|,:;]+$/, '').trim();
  return cut || clean.slice(0, maxLen).trim();
}

export async function recommendStylesForPdfPages(params: {
  product: EtsyProduct;
  pages: PageStyleRecommendationInput[];
  allowedModes: PromotionalStyleMode[];
  rotationOffset?: number;
  allowAiVision?: boolean;
  excludeMode?: PromotionalStyleMode | null;
}): Promise<PageStyleRecommendation[]> {
  const {
    product,
    pages,
    allowedModes,
    rotationOffset = 0,
    allowAiVision = true,
    excludeMode = null,
  } = params;

  const safeAllowed: PromotionalStyleMode[] =
    allowedModes.length > 0
      ? allowedModes
      : ['minimalist_ad', 'lifestyle_mockup', 'colourful_poster', 'desk_feature_poster'];

  if (pages.length === 0) return [];
  if (safeAllowed.length === 1) {
    return pages.map(() => ({
      styleMode: safeAllowed[0],
      fitReason: 'Matched requested single prompt style.',
    }));
  }

  const pageBuffers = await Promise.all(
    pages.map((p, idx) =>
      p.sourceUrl ? resolveImageUrlToBuffer(p.sourceUrl) : resolveProductPreviewBuffer(product, idx)
    )
  );

  // Heuristic local fit analyzer (works without GEMINI_API_KEY and as fallback)
  const localRankings = await Promise.all(
    pages.map(async (p, idx): Promise<{ ranked: PromotionalStyleMode[]; reason: string }> => {
      const label = String(p.pageLabel || '').toLowerCase();
      const buf = pageBuffers[idx];

      let isColorfulRich = false;
      let isBrightCleanSheet = false;
      if (buf) {
        try {
          const stats = await sharp(buf).stats();
          const ch = stats.channels;
          const rMean = ch[0]?.mean ?? 200;
          const gMean = ch[1]?.mean ?? 200;
          const bMean = ch[2]?.mean ?? 200;
          const meanLuma = (rMean + gMean + bMean) / 3;
          const chromaSpread = Math.max(rMean, gMean, bMean) - Math.min(rMean, gMean, bMean);
          const avgStdev = (ch[0]?.stdev + ch[1]?.stdev + ch[2]?.stdev) / 3;
          isColorfulRich = chromaSpread >= 18 || (meanLuma < 175 && avgStdev >= 32);
          isBrightCleanSheet = meanLuma >= 200 && chromaSpread < 16;
        } catch {
          // Ignore image stat errors
        }
      }

      if (/\b(?:cover|title|overview|front)\b/i.test(label) || (idx === 0 && /\bpage\s*1\b/i.test(label) && isColorfulRich)) {
        const order: PromotionalStyleMode[] =
          (rotationOffset + idx) % 2 === 0
            ? ['desk_feature_poster', 'minimalist_ad', 'colourful_poster', 'lifestyle_mockup', 'page_transform']
            : ['minimalist_ad', 'desk_feature_poster', 'colourful_poster', 'lifestyle_mockup', 'page_transform'];
        return {
          ranked: order,
          reason: 'Cover/overview artwork shines as an Etsy desk feature poster or sleek storefront ad.',
        };
      }

      if (
        /\b(?:tracker|habit|budget|expense|finance|checklist|worksheet|todo|to-do|meal|goal|mood|sleep|water)\b/i.test(
          label
        ) ||
        isBrightCleanSheet
      ) {
        const order: PromotionalStyleMode[] =
          (rotationOffset + idx) % 3 === 0
            ? ['desk_feature_poster', 'page_transform', 'colourful_poster', 'lifestyle_mockup', 'minimalist_ad']
            : (rotationOffset + idx) % 3 === 1
            ? ['page_transform', 'desk_feature_poster', 'colourful_poster', 'lifestyle_mockup', 'minimalist_ad']
            : ['colourful_poster', 'desk_feature_poster', 'page_transform', 'lifestyle_mockup', 'minimalist_ad'];
        return {
          ranked: order,
          reason: 'Structured tracker/worksheet page fits a feature-callout desk poster, redesign, or pastel poster.',
        };
      }

      if (/\b(?:daily|weekly|monthly|schedule|agenda|calendar|routine|plan)\b/i.test(label)) {
        return {
          ranked: ['lifestyle_mockup', 'desk_feature_poster', 'page_transform', 'minimalist_ad', 'colourful_poster'],
          reason: 'Daily/weekly planning layout pairs naturally with an in-use stylus mockup or desk feature showcase.',
        };
      }

      const rotatedBase: PromotionalStyleMode[] = [
        'desk_feature_poster',
        'lifestyle_mockup',
        'minimalist_ad',
        'colourful_poster',
        'page_transform',
      ];
      const shift = Math.abs(rotationOffset + idx) % rotatedBase.length;
      return {
        ranked: [...rotatedBase.slice(shift), ...rotatedBase.slice(0, shift)],
        reason: 'Balanced planner spread matched to varied Etsy promotional styling.',
      };
    })
  );

  let aiRankings: Array<{ ranked: PromotionalStyleMode[]; reason: string }> | null = null;
  const ai = allowAiVision ? tryGetGeminiClient() : null;

  if (ai && pageBuffers.some(Boolean)) {
    try {
      const parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [];
      for (let i = 0; i < pages.length; i++) {
        const buf = pageBuffers[i];
        const lbl = pages[i].pageLabel || `Page ${i + 1}`;
        parts.push({ text: `PDF Page Index ${i} (label: "${lbl}"):` });
        if (buf) {
          const thumb = await sharp(buf).resize(512, 512, { fit: 'inside' }).png().toBuffer();
          parts.push({ inlineData: { data: thumb.toString('base64'), mimeType: 'image/png' } });
        } else {
          parts.push({ text: '(No preview pixels attached; judge from page label and product context.)' });
        }
      }
      parts.push({
        text: `Analyze each attached PDF page for "${product.name}" FIRST, then rank which promotional styles from [${safeAllowed.join(', ')}] best fit EACH page visually and functionally:
- "lifestyle_mockup": Best for daily/weekly/monthly planning spreads or calendars where showing hands holding a stylus/pen on a cozy desk demonstrates real-life usability.
- "minimalist_ad": Best for sleek covers, clean minimal templates, and high-contrast spreads that look premium on a marble/stone/neutral desk with editorial serif typography.
- "colourful_poster": Best for bold covers or feature-rich sheets suited for soft pastel Etsy bestseller graphic posters.
- "desk_feature_poster": Best for rich Etsy storefront showcases combining warm sunlit wooden desk photography with angled planner spreads, stacked icon feature callout pills, sticky notes, and page-count seal badges.
- "page_transform": Best for plain, black-and-white, or functional interior planner sheets (trackers, checklists, tables, daily/weekly worksheets) that benefit from a polished visual layout redesign (NEVER rank "page_transform" #1 for an already-illustrated decorative cover!).

Return a JSON array "recommendations" with one entry per page index (0..${pages.length - 1}), ranking all allowed modes from best fit to least fit in "rankedModes", and giving a concise 1-sentence "fitReason".`,
      });

      const res = await generateGeminiWithFallback(ai, {
        contents: { parts },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              recommendations: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    index: { type: Type.INTEGER },
                    rankedModes: { type: Type.ARRAY, items: { type: Type.STRING } },
                    fitReason: { type: Type.STRING },
                  },
                  required: ['index', 'rankedModes', 'fitReason'],
                },
              },
            },
            required: ['recommendations'],
          },
        },
      });

      const raw = (res.text ?? '')
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      const parsed = JSON.parse(raw) as {
        recommendations?: Array<{ index?: number; rankedModes?: string[]; fitReason?: string }>;
      };

      if (Array.isArray(parsed.recommendations) && parsed.recommendations.length > 0) {
        aiRankings = pages.map((_, idx) => {
          const match = parsed.recommendations?.find((r) => Number(r.index) === idx) ?? parsed.recommendations?.[idx];
          const validRanked = (match?.rankedModes ?? []).filter((m): m is PromotionalStyleMode =>
            safeAllowed.includes(m as PromotionalStyleMode)
          );
          const mergedRanked = [...validRanked, ...safeAllowed.filter((m) => !validRanked.includes(m))];
          return {
            ranked: mergedRanked,
            reason: String(match?.fitReason || localRankings[idx].reason).replace(/\s+/g, ' ').trim().slice(0, 160),
          };
        });
      }
    } catch (err) {
      console.warn('[recommendStylesForPdfPages] Vision fit check fallback:', err instanceof Error ? err.message : err);
    }
  }

  const chosenRankings = aiRankings ?? localRankings;
  const usedInBatch = new Set<PromotionalStyleMode>();
  if (excludeMode && safeAllowed.length >= 2) {
    usedInBatch.add(excludeMode);
  }

  // Rotate tie-breaker offset when all pages have identical top preference across consecutive runs
  const results: PageStyleRecommendation[] = [];
  for (let i = 0; i < pages.length; i++) {
    const rec = chosenRankings[i] ?? localRankings[i];
    const filteredRanked = rec.ranked.filter((m) => safeAllowed.includes(m));
    const completePool = [...filteredRanked, ...safeAllowed.filter((m) => !filteredRanked.includes(m))];

    // Subtle rotation among top 2 fits on repeated batches when the top fit repeats across runs
    const candidates =
      i === 0 && rotationOffset > 0 && completePool.length >= 2 && rotationOffset % 2 === 1
        ? [completePool[1], completePool[0], ...completePool.slice(2)]
        : completePool;

    let picked = candidates.find((m) => !usedInBatch.has(m));
    if (!picked) {
      usedInBatch.clear();
      picked = candidates[0] ?? safeAllowed[i % safeAllowed.length];
    }
    usedInBatch.add(picked);

    results.push({
      styleMode: picked,
      fitReason: rec.reason,
    });
  }

  return results;
}

export async function analyzeProductAndCreateConcepts(
  product: EtsyProduct,
  count: number,
  existingSignatures: { seoTitle: string; conceptName: string }[],
  conceptPlans?: ConceptGenerationPlan[],
  customImagePrompt?: string | null,
  options?: { allowFallback?: boolean }
): Promise<ProductPinAnalysis> {
  const allowFallback = options?.allowFallback ?? true;
  const ai = allowFallback ? tryGetGeminiClient() : getGeminiClient();

  const existingList =
    existingSignatures.length > 0
      ? existingSignatures
          .slice(0, 20)
          .map((item, idx) => `${idx + 1}. "${item.seoTitle}" (Concept: ${item.conceptName})`)
          .join('\n')
      : 'None yet.';

  const trimmedCustomPrompt = typeof customImagePrompt === 'string' ? clampCustomImagePrompt(customImagePrompt) : '';

  const describeStyleModeForAnalysis = (mode: PromotionalStyleMode): string => {
    switch (mode) {
      case 'lifestyle_mockup':
        return 'STYLE A (Realistic Lifestyle Mockup): Real-world photography showing the planner on a tablet/printed pages with natural human hands holding a stylus/pen, cozy desk accessories (coffee, plants, glasses, notebooks, stationery), natural daylight, realistic shadows, varied camera angle (no dark bottom gradient overlay).';
      case 'minimalist_ad':
        return 'STYLE B (Minimalist Premium Etsy Advertisement): Clean marble/stone/neutral desk background with coffee cup, pen, subtle flowers, soft natural lighting, dark translucent gradient at the bottom with large serif headline and short benefit-focused subtitle (no hands).';
      case 'colourful_poster':
        return 'STYLE C (Colourful Etsy Promotional Poster): Vibrant illustrated graphic-design Etsy bestseller advertisement with central planner page, pastel pink/purple/yellow/mint/blue accents, colourful feature labels, hand-drawn arrows, stars & hearts, paper textures, decorative illustrations, and bold marketing headline.';
      case 'desk_feature_poster':
        return 'STYLE D (Etsy Desk Feature Poster): High-converting sunlit wooden desk photograph with coffee, plant, and pen props, featuring an angled planner page/cover with stacked icon benefit callouts, sticky note or scalloped seal badge, crisp top serif headline, and bottom tagline ribbon.';
      case 'page_transform':
        return 'STEP 7 (AI PDF Page Visual Transformation): Full-page upgraded planner page design recreating the exact attached PDF page—preserving every original heading, wording, tracker category, and table/writing layout while upgrading typography, spacing, visual hierarchy, complementary colours, tasteful decorative icons/borders, and subtle background.';
      case 'custom_freeform':
        return 'CUSTOM USER DIRECTION: Follow the user custom prompt aesthetic, framing, angle, lighting, props, and mood faithfully.';
    }
  };

  const planInstructions =
    conceptPlans && conceptPlans.length > 0
      ? conceptPlans
          .map((plan, idx) => {
            const pageNote = plan.pageLabel ? `Selected Page: ${plan.pageLabel}` : 'Selected Page: Product overview';
            const medium = plan.medium ?? resolvePresentationMedium(product, undefined, idx + 1);
            const sMode: PromotionalStyleMode = plan.styleMode ?? 'minimalist_ad';
            const mediumNote =
              sMode === 'page_transform'
                ? 'Presentation: Full-Page Transformed Planner Sheet'
                : sMode === 'colourful_poster'
                ? 'Presentation: Illustrated Etsy Promotional Poster'
                : sMode === 'desk_feature_poster'
                ? 'Presentation: Etsy Sunlit Desk Feature Poster'
                : medium === 'paper'
                ? 'Presentation: Printed A4/US Letter Paper Sheet'
                : 'Presentation: Digital Tablet Mockup';
            const fitNote = plan.styleFitReason ? ` | Page-Fit Rationale: ${plan.styleFitReason}` : '';
            return `- Concept ${idx + 1}: ${pageNote} | ${mediumNote} | Style Mode: ${describeStyleModeForAnalysis(sMode)}${fitNote} | Palette: "${plan.style.name}" (${plan.style.paletteName}; accent ${plan.style.accentHex}, bgTint ${plan.style.bgTintHex})`;
          })
          .join('\n')
      : '';

  const customDirectionNote = trimmedCustomPrompt
    ? `User Custom Image Prompt (TOP PRIORITY — strictly honor the requested style(s), aesthetics, transformation instructions, and rules below):\n"""\n${trimmedCustomPrompt}\n"""\n\n`
    : '';

  const hasAnyHandsMode = Boolean(
    conceptPlans?.some((p) => promptAllowsHumanHands(trimmedCustomPrompt, p.styleMode ?? 'minimalist_ad'))
  );
  const hasPosterOrTransform = Boolean(
    conceptPlans?.some(
      (p) =>
        p.styleMode === 'colourful_poster' ||
        p.styleMode === 'desk_feature_poster' ||
        p.styleMode === 'page_transform' ||
        p.styleMode === 'custom_freeform'
    )
  );

  const visualPromptRule =
    hasAnyHandsMode || hasPosterOrTransform
      ? '   - visualPrompt: Detailed art-direction prompt (2-4 sentences) specifically tailored to THIS concept’s assigned Style Mode and the user’s custom instructions. For Style A lifestyle mockups, include natural human hands using a stylus, angled desk photography, and real props. For Style B minimalist ads, describe the clean stone/neutral desk and NO hands/overlay text. For Style C colourful posters, describe pastel pink/purple/yellow/mint/blue accents, paper textures, hand-drawn arrows/stars/hearts, bold marketing layout around the central planner page. For Style D desk feature posters, describe warm sunlit wooden desk props (potted plant, latte cup, pen) surrounding an angled planner showcase. For Step 7 page transformation, describe how to visually upgrade this exact attached PDF page’s typography, spacing, theme colors, borders, and icons while preserving all original headings and structure.'
      : '   - visualPrompt: Detailed prompt describing ONLY the physical desk/table surface, natural lighting, and fresh props matching the assigned style, presentation medium (printed paper flatlay vs digital tablet), and color palette. Strictly NEVER include human hands, faces, typography, text overlays, headlines, banners, or graphic space.';

  const prompt = `You are a Pinterest SEO strategist, Etsy product photographer, and graphic designer specializing in digital PDF and printable planners.

Analyze this digital PDF product and generate ${count} DISTINCT Pinterest pin concepts:
- Product Name: ${product.name}
- Product Listing URL: ${product.etsyUrl}
- Target Audience: ${product.targetAudience}
- Main Keywords: ${product.keywords.join(', ')}
- Product Description: ${product.description}

${customDirectionNote}${
  planInstructions
    ? `Assigned Page & Distinct Style Plan for each concept (FOLLOW EACH CONCEPT'S ASSIGNED STYLE MODE STRICTLY — never force different concepts into the same visual style! Inspect each attached page image and tailor that concept to what is visible on THAT page):\n${planInstructions}\n`
    : ''
}Previously used titles and concepts for this product (DO NOT repeat or closely paraphrase any of these):
${existingList}

Requirements:
1. Identify 4 concise, high-converting selling points specific to this digital PDF product. Never invent hyperlinks, clickable tabs, editable features, printable formats, or bonus pages unless verified by the product details or attached PDF pages.
2. Create ${count} completely distinct pin concepts — if a specific PDF page image is attached for a concept, tailor the headlineOverlay, subheadlineOverlay, seoTitle, seoDescription, and conceptAngle directly to what is actually shown on that specific page while honoring its assigned Style Mode & color palette.
3. For each concept:
   - conceptName: Short 2-5 word internal name reflecting the specific page & assigned style (e.g., "Lifestyle Stylus Daily Spread" or "Colourful Habit Poster").
   - conceptAngle: 1 sentence explaining the marketing angle and audience hook for this specific page.
${visualPromptRule}
   - headlineOverlay: Punchy 4-8 word pin headline tailored to this specific page. Always non-empty. Strictly NEVER add "Pic 1", "Pic 2", "Photo 1", "Page 1", or "#1" numbering.
   - subheadlineOverlay: Clear, descriptive 10-18 word product benefit description explaining what is on this page. No URLs, hashtags, or pic/page numbers.
   - seoTitle: REQUIRED non-empty high-converting Pinterest SEO title (35-90 characters, max 95 characters, natural English describing this specific printable/digital page). Strictly NEVER include "Pic 1", "Pic 2", "Photo 1", "Image 2", "Page 1", "#1", or any index/numbering suffix.
   - seoDescription: 240-420 character Pinterest SEO description incorporating main keywords naturally, clear call-to-action to shop the product, and mentioning the digital PDF download. Do NOT include any URLs, website links, domain names, or hashtags (#) in seoDescription.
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

  const buildFallbackAnalysis = (): ProductPinAnalysis => {
    const cleanKeywords = (product.keywords || []).map((k) => String(k).trim()).filter(Boolean);
    const shortName = stripPinNumberingSuffix(product.name).trim() || 'Digital PDF Planner';
    const audience = (product.targetAudience || 'busy creatives and planners').trim();
    const firstSentence =
      (product.description || '')
        .replace(/https?:\/\/\S+/gi, '')
        .split(/(?<=[.!?])\s+/)[0]
        ?.trim() || `Thoughtfully structured digital PDF layout for ${audience}.`;

    const sellingPoints = [
      cleanKeywords[0] ? wordSafeClamp(`${cleanKeywords[0]} Ready`, 36) : 'Instant Digital PDF',
      product.pdfPages.length > 0 ? `${product.pdfPages.length} Printable Pages` : 'Clean Page Layouts',
      wordSafeClamp(`For ${audience}`, 36),
      'Reusable Across Devices',
    ];

    const fallbackFocusVariations = [
      { angleTag: 'Daily Planning In Real Life', descTag: 'visualize calm daily planning in action' },
      { angleTag: 'Clean Organized Layout', descTag: 'organize priorities and schedules effortlessly' },
      { angleTag: 'Structured Printable Spread', descTag: 'keep goals, tasks, and habits on one clear page' },
      { angleTag: 'Calm Focused Routine', descTag: 'turn daily planning into a simple, stress-free habit' },
      { angleTag: 'Refined Digital Edition', descTag: 'enjoy crisp typography and balanced spacing on every page' },
    ];

    const styleCopyMap: Record<
      PromotionalStyleMode,
      { conceptPrefix: string; angle: string; visual: string; headlineSuffix: string }
    > = {
      lifestyle_mockup: {
        conceptPrefix: 'Lifestyle Stylus Desk Spread',
        angle: `Natural sunlit desk mockup helping ${audience} visualize daily planning in action.`,
        visual: 'Angled natural daylight studio desk photography with hands using a stylus on a modern planner display, plain ceramic coffee cup, plants, and cozy stationery.',
        headlineSuffix: 'Daily Planning In Real Life',
      },
      minimalist_ad: {
        conceptPrefix: 'Minimalist Studio Showcase',
        angle: `Clean stone-desk Etsy advertisement highlighting structure and clarity for ${audience}.`,
        visual: 'Minimalist overhead stone and linen flatlay with natural morning shadows, coffee mug, and slim pen.',
        headlineSuffix: 'Clean Organized Layout',
      },
      colourful_poster: {
        conceptPrefix: 'Colourful Etsy Feature Poster',
        angle: `Eye-catching pastel promotional graphic highlighting standout planner benefits for ${audience}.`,
        visual: 'Vibrant pastel illustrated Etsy promotional poster with pink, purple, yellow, mint, and blue accents, hand-drawn stars, arrows, and paper texture.',
        headlineSuffix: 'Everything In One PDF',
      },
      desk_feature_poster: {
        conceptPrefix: 'Desk Feature Callout Poster',
        angle: `Sunlit wooden desk Etsy poster combining warm photography with scannable benefit badges for ${audience}.`,
        visual: 'Warm sunlit oak desk flatlay with ceramic latte cup, lush potted greenery, fountain pen, and clear central tabletop space.',
        headlineSuffix: 'Plan & Track With Clarity',
      },
      page_transform: {
        conceptPrefix: 'Enhanced Page Design',
        angle: `Polished full-page visual upgrade showcasing the clean typography and structure of ${shortName}.`,
        visual: 'Standalone professionally redesigned digital planner sheet with refined typography, clear sections, tasteful borders, and harmonious theme colors.',
        headlineSuffix: 'Refined Page Layout',
      },
      custom_freeform: {
        conceptPrefix: 'Custom Styled Showcase',
        angle: `Custom-directed visual showcase crafted for ${audience} exploring ${shortName}.`,
        visual: trimmedCustomPrompt.slice(0, 260) || `Clean studio visual presentation for ${shortName}.`,
        headlineSuffix: 'Featured Planner Spread',
      },
    };

    const usedFallbackTitles = new Set<string>();
    const concepts: GeneratedPinConcept[] = Array.from({ length: count }, (_, idx) => {
      const plan = conceptPlans?.[idx];
      const sMode: PromotionalStyleMode = plan?.styleMode ?? 'minimalist_ad';
      const styleMeta = plan?.style ?? CURATED_PIN_STYLES[idx % CURATED_PIN_STYLES.length];
      const tpl = styleCopyMap[sMode];
      const variation = fallbackFocusVariations[idx % fallbackFocusVariations.length];
      const pageHint = plan?.pageLabel && !/^(?:page|photo|image)\s*\d+/i.test(plan.pageLabel) ? plan.pageLabel : '';

      let titleTag = pageHint || (idx === 0 ? tpl.headlineSuffix : variation.angleTag);
      let seoTitle = wordSafeClamp(`${shortName} — ${titleTag}`, 95);
      if (usedFallbackTitles.has(seoTitle.toLowerCase())) {
        titleTag = variation.angleTag;
        seoTitle = wordSafeClamp(`${shortName} — ${titleTag}`, 95);
        if (usedFallbackTitles.has(seoTitle.toLowerCase())) {
          seoTitle = wordSafeClamp(`${shortName} · ${tpl.conceptPrefix}`, 95);
        }
      }
      usedFallbackTitles.add(seoTitle.toLowerCase());

      const seoDescription = wordSafeClamp(
        `${wordSafeClamp(firstSentence, 160)} Tailored for ${audience} to ${variation.descTag}, this instant digital PDF download keeps your goals, notes, and schedule clear and easy to follow. Explore the full listing today!`,
        400
      )
        .replace(/https?:\/\/\S+/gi, '')
        .replace(/(?:^|\s)#[\w-]+/g, '')
        .replace(/\s+/g, ' ')
        .trim();

      return {
        conceptName: wordSafeClamp(`${tpl.conceptPrefix}${pageHint ? ` · ${pageHint}` : ''}`, 60),
        conceptAngle: tpl.angle,
        visualPrompt: tpl.visual,
        headlineOverlay: wordSafeClamp(`${wordSafeClamp(shortName, 36)} · ${titleTag}`, 64),
        subheadlineOverlay: wordSafeClamp(firstSentence, 120),
        seoTitle,
        seoDescription,
        keywords: (cleanKeywords.length > 0 ? cleanKeywords : ['digital planner pdf', 'printable planner', 'etsy printable']).slice(0, 6),
        hashtags: [],
        accentHex: styleMeta.accentHex || '#C84B78',
        bgTintHex: styleMeta.bgTintHex || '#FAF3EE',
      };
    });

    return { sellingPoints, concepts };
  };

  if (!ai) {
    return buildFallbackAnalysis();
  }

  contentsParts.push({ text: prompt });

  let response;
  try {
    response = await generateGeminiWithFallback(ai, {
      contents: { parts: contentsParts },
      config: {
        systemInstruction:
          'Return strictly valid JSON matching the schema. Keep titles crisp, human, and free of spammy all-caps shouting. Proofread every English word across all fields — strictly 100% accurate English spelling with zero typos.',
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
  } catch (err) {
    if (allowFallback) {
      console.warn('[analyzeProductAndCreateConcepts] Gemini unavailable, using structured local concept builder:', formatReadableAiError(err));
      return buildFallbackAnalysis();
    }
    throw err;
  }

  const rawText = (response.text ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!rawText) {
    if (allowFallback) return buildFallbackAnalysis();
    throw new Error('Gemini returned an empty response while analyzing the product.');
  }

  let parsed: ProductPinAnalysis | null = null;
  try {
    parsed = JSON.parse(rawText) as ProductPinAnalysis;
  } catch {
    const firstBrace = rawText.indexOf('{');
    const lastBrace = rawText.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        parsed = JSON.parse(rawText.slice(firstBrace, lastBrace + 1)) as ProductPinAnalysis;
      } catch {
        parsed = null;
      }
    }
  }

  if (!parsed || !Array.isArray(parsed.concepts) || parsed.concepts.length === 0) {
    if (allowFallback) {
      console.warn('[analyzeProductAndCreateConcepts] Gemini returned invalid/empty JSON; using structured local concept builder.');
      return buildFallbackAnalysis();
    }
    throw new Error('Gemini returned malformed concept JSON while analyzing the product.');
  }

  const fallbackAnalysis = buildFallbackAnalysis();
  const normalizedRawConcepts = parsed.concepts.slice(0, count);
  if (normalizedRawConcepts.length < count) {
    for (let k = normalizedRawConcepts.length; k < count; k++) {
      if (fallbackAnalysis.concepts[k]) {
        normalizedRawConcepts.push(fallbackAnalysis.concepts[k]);
      }
    }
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

  const batchSeenSeoTitles = new Set<string>();
  const batchSeenHeadlines = new Set<string>();

  return {
    sellingPoints: (parsed.sellingPoints?.length ? parsed.sellingPoints : fallbackAnalysis.sellingPoints).slice(0, 5),
    concepts: normalizedRawConcepts.map((c, idx) => {
      const fb = fallbackAnalysis.concepts[idx % fallbackAnalysis.concepts.length];
      const planPage = conceptPlans?.[idx]?.pageLabel;
      const fallbackTopic =
        sanitizeTitleCandidate(c.conceptName) ||
        (planPage && !/^(?:page|photo|image)\s*\d+/i.test(planPage) ? planPage : '') ||
        sanitizeTitleCandidate(fb?.conceptName);
      const rawHeadline = sanitizeTitleCandidate(c.headlineOverlay);
      const rawSeo = sanitizeTitleCandidate(c.seoTitle);

      let cleanHeadline =
        stripPinNumberingSuffix(rawHeadline) ||
        stripPinNumberingSuffix(rawSeo) ||
        rawHeadline ||
        fb?.headlineOverlay ||
        (fallbackTopic ? `${product.name} · ${fallbackTopic}` : `${product.name} Guide`);
      if (batchSeenHeadlines.has(cleanHeadline.toLowerCase()) && fb?.headlineOverlay) {
        cleanHeadline = fb.headlineOverlay;
      }
      batchSeenHeadlines.add(cleanHeadline.toLowerCase());

      const resolvedSeoBase =
        stripPinNumberingSuffix(rawSeo) ||
        cleanHeadline ||
        fb?.seoTitle ||
        (fallbackTopic ? `${product.name} — ${fallbackTopic}` : `${product.name} · Printable PDF`) ||
        'Instant Digital PDF Printable';
      let cleanSeoTitle = wordSafeSlice(resolvedSeoBase, 95) || `${product.name} Printable`.slice(0, 95);
      if (batchSeenSeoTitles.has(cleanSeoTitle.toLowerCase()) && fb?.seoTitle) {
        cleanSeoTitle = fb.seoTitle;
      }
      batchSeenSeoTitles.add(cleanSeoTitle.toLowerCase());

      const cleanDesc = String(c.seoDescription || fb?.seoDescription || '')
        .replace(/https?:\/\/\S+/gi, '')
        .replace(/(?:^|\s)#[\w-]+/g, '')
        .replace(/\s{2,}/g, ' ')
        .replace(/\s+([.,!?;:])/g, '$1')
        .trim();

      return {
        ...c,
        conceptName: sanitizeTitleCandidate(c.conceptName) || fb?.conceptName || `Pin Concept ${idx + 1}`,
        conceptAngle: sanitizeTitleCandidate(c.conceptAngle) || fb?.conceptAngle || '',
        visualPrompt: sanitizeTitleCandidate(c.visualPrompt) || fb?.visualPrompt || '',
        headlineOverlay: cleanHeadline,
        subheadlineOverlay: sanitizeTitleCandidate(c.subheadlineOverlay) || fb?.subheadlineOverlay || '',
        seoTitle: cleanSeoTitle,
        seoDescription: cleanDesc || fb?.seoDescription || '',
        keywords: Array.isArray(c.keywords) && c.keywords.length > 0 ? c.keywords : fb?.keywords || [],
        hashtags: [],
        accentHex: /^#[0-9A-Fa-f]{6}$/.test(c.accentHex) ? c.accentHex : fb?.accentHex || '#C84B78',
        bgTintHex: /^#[0-9A-Fa-f]{6}$/.test(c.bgTintHex) ? c.bgTintHex : fb?.bgTintHex || '#FAF3EE',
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

export function getEditorialFonts(): { display: Font; body: Font; bold: Font } {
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

export function fitWrappedText(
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

export function renderVectorText(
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
  styleMode?: PromotionalStyleMode;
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
  styleMode?: PromotionalStyleMode;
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
    styleMode,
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

  if (mode === 'original_photo') {
    if (!resolvedSourceBuf) {
      throw new Error(
        'Original Photo mode requires at least one uploaded photo or PDF page on this product (or choose a Reference Image).'
      );
    }
    const meta = await sharp(resolvedSourceBuf).metadata();
    const isNativeJpeg = meta.format === 'jpeg';
    const isNativePng = meta.format === 'png';
    const exactExt = isNativeJpeg ? 'jpg' : 'png';
    const exactFilename = `pin_${product.id}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.${exactExt}`;
    const exactOutputPath = path.resolve(PINS_DIR, exactFilename);
    if (!exactOutputPath.startsWith(PINS_DIR + path.sep)) {
      throw new Error('Invalid pin output path.');
    }
    if (isNativeJpeg || isNativePng) {
      fs.writeFileSync(exactOutputPath, resolvedSourceBuf);
    } else {
      await sharp(resolvedSourceBuf).rotate().png({ compressionLevel: 8 }).toFile(exactOutputPath);
    }
    return {
      imagePath: `/media/pins/${exactFilename}`,
      qualityReport: null,
      styleNameUsed: 'Original Photo (Same Image)',
      fellBackToEditorial: false,
    };
  }

  const fonts = getEditorialFonts();
  const accent = style.accentHex || concept.accentHex || '#C84B78';
  const bgTint = style.bgTintHex || concept.bgTintHex || '#FAF3EE';
  const productImgBuf = resolvedSourceBuf;

  const activeStyleMode: PromotionalStyleMode =
    styleMode ??
    detectCustomPromptStylePlan(customImagePrompt, 1, Math.max(0, conceptIndex - 1), Boolean(productImgBuf))[0];
  const allowHands = promptAllowsHumanHands(customImagePrompt, activeStyleMode);
  const styleLabel = getStyleModeLabel(activeStyleMode, style.name);

  const verifiedFormatLabel = (() => {
    const productMetaText = [product.name, product.description, ...(product.keywords || [])].join(' ');
    if (product.pdfFormat === 'hyperlinked_tablet') return 'HYPERLINKED DIGITAL PDF';
    if (product.pdfFormat === 'printable_paper') return 'PRINTABLE PDF';
    if (/\b(?:hyperlinked|clickable\s+tabs)\b/i.test(productMetaText)) return 'HYPERLINKED DIGITAL PDF';
    if (/\b(?:printable|print\s*at\s*home|a4|us\s*letter)\b/i.test(productMetaText)) return 'PRINTABLE DIGITAL PDF';
    return 'DIGITAL PDF';
  })();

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
    sanitizeForFont(fonts.display, rawHeadlineCandidate) ||
    sanitizeForFont(fonts.display, String(concept.seoTitle || '')) ||
    sanitizeForFont(fonts.display, String(product.name || '')) ||
    'Digital PDF Printable';

  const sharedGeminiVision = tryGetGeminiClient();
  let cachedPageStructure: ExtractedPlannerPage | null | undefined = undefined;
  const getRedesignedPageBuffer = async (targetStyle: PinVisualStyle, sourceBuf: Buffer): Promise<Buffer> => {
    if (cachedPageStructure === undefined && sharedGeminiVision) {
      cachedPageStructure = await extractPlannerPageStructure(sharedGeminiVision, sourceBuf);
    }
    if (cachedPageStructure) {
      return renderTransformedPlannerSheet({
        structure: cachedPageStructure,
        style: targetStyle,
        textTools: {
          fonts,
          wrapLinesForFont,
          fitWrappedText,
          renderVectorText,
        },
        fallbackTitle: effectiveHeadline,
        width: 820,
        height: 1140,
      });
    }
    return sharp(sourceBuf)
      .resize(820, 1140, { fit: 'inside', withoutEnlargement: false })
      .modulate({ saturation: 1.08, brightness: 1.01 })
      .sharpen({ sigma: 0.75 })
      .png()
      .toBuffer();
  };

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
      verifiedFormatLabel,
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
    const useVectorPosterAndPageComposite =
      Boolean(productImgBuf) &&
      (activeStyleMode === 'colourful_poster' ||
        activeStyleMode === 'desk_feature_poster' ||
        activeStyleMode === 'page_transform');
    const deskPosterVariant: DeskPosterVariant = (() => {
      const hint = `${product.name} ${effectiveHeadline} ${concept.conceptName}`.toLowerCase();
      if (/\b(budget|finance|expense|saving|money|emerald|cover)\b/.test(hint)) {
        return conceptIndex % 2 === 0 ? 'sticky_pastel' : 'emerald_seal';
      }
      if (/\b(adhd|daily|habit|self[- ]?care|mood|focus|wellness|water)\b/.test(hint)) {
        return conceptIndex % 2 === 1 ? 'sticky_pastel' : 'emerald_seal';
      }
      return conceptIndex % 2 === 0 ? 'sticky_pastel' : 'emerald_seal';
    })();

    const subjectOrientationHint = isPaperMedium
      ? extractedScreen?.orientation === 'landscape'
        ? 'horizontal landscape printed A4/US Letter planner paper sheet'
        : 'vertical portrait A4/US Letter printed planner paper sheet'
      : extractedScreen?.orientation === 'landscape'
      ? 'horizontal landscape-oriented sleek dark-bezel tablet'
      : 'vertical portrait-oriented sleek dark-bezel tablet';

    const rawCustomPrompt = typeof customImagePrompt === 'string' ? clampCustomImagePrompt(customImagePrompt) : '';

    const sanitizeConceptMood = (rawMood: string): string => {
      let cleaned = rawMood || '';
      if (!allowHands) {
        cleaned = cleaned.replace(/\b(hand|hands|finger|fingers|wrist|sleeve|face|faces|head)\b/gi, '');
      }
      if (activeStyleMode === 'minimalist_ad') {
        cleaned = cleaned.replace(
          /\b(typography|text|copy|headline|subheadline|overlay|caption|banner|lettering|words|font|title|quote|watermark|watermarks|dark\s+box(?:es)?|graphic\s+space|space\s+for\s+\w+)\b/gi,
          ''
        );
      }
      if (isPaperMedium && activeStyleMode === 'minimalist_ad') {
        cleaned = cleaned.replace(/\b(tablet|tablets|ipad|ipads|e-reader|ereader|stylus|apple\s*pencil|screen|bezel)\b/gi, '');
      }
      return cleaned.replace(/\s{2,}/g, ' ').trim();
    };

    const cleanSceneMood = sanitizeConceptMood(concept.visualPrompt || '');

    const extractStyleFocusedCustomDirection = (rawPrompt: string, modeType: PromotionalStyleMode): string => {
      if (!rawPrompt) return '';
      const isMultiStyleDoc =
        /\b(?:UNIVERSAL\s+AI\s+PLANNER|STEP\s*3:|STEP\s*7:|STYLE\s*A:|STYLE\s*B:|STYLE\s*C:|STYLE\s*D:)\b/i.test(rawPrompt);

      if (!isMultiStyleDoc) {
        // Keep the user's actual custom prompt verbatim (up to 1400 chars) instead of discarding it!
        return rawPrompt.replace(/\s+/g, ' ').trim().slice(0, 1400);
      }

      // Extract the specific style section + any custom additions from a structured multi-style prompt
      const sections: string[] = [];
      if (modeType === 'lifestyle_mockup') {
        const m = rawPrompt.match(/STYLE\s*A:[\s\S]*?(?=\n\s*STYLE\s*B:|\n\s*STEP\s*4:|$)/i);
        if (m) sections.push(m[0]);
      } else if (modeType === 'minimalist_ad') {
        const m = rawPrompt.match(/STYLE\s*B:[\s\S]*?(?=\n\s*STYLE\s*C:|\n\s*STEP\s*4:|$)/i);
        if (m) sections.push(m[0]);
      } else if (modeType === 'colourful_poster') {
        const m = rawPrompt.match(/STYLE\s*C:[\s\S]*?(?=\n\s*STYLE\s*D:|\n\s*STEP\s*4:|$)/i);
        if (m) sections.push(m[0]);
      } else if (modeType === 'desk_feature_poster') {
        const m = rawPrompt.match(/STYLE\s*D:[\s\S]*?(?=\n\s*STEP\s*4:|$)/i);
        if (m) sections.push(m[0]);
      } else if (modeType === 'page_transform') {
        const m = rawPrompt.match(/STEP\s*7:[\s\S]*$/i);
        if (m) sections.push(m[0]);
      }

      const condensed = (sections.join(' ') || rawPrompt).replace(/\s+/g, ' ').trim();
      return condensed.slice(0, 1200);
    };

    const focusedUserDirection = extractStyleFocusedCustomDirection(rawCustomPrompt, activeStyleMode);

    const buildScenePrompt = (targetStyle: PinVisualStyle, extraStrictFraming = false): string => {
      const refContentDesc = visionReferenceSummary
        ? isPaperMedium
          ? `printed clearly on matte bright white A4/US Letter paper showing ${visionReferenceSummary}`
          : `displaying ${visionReferenceSummary}`
        : isPaperMedium
        ? 'printed cleanly on bright white A4/US Letter planner paper'
        : 'displaying the exact attached digital planner page layout';

      if (activeStyleMode === 'lifestyle_mockup') {
        const angles = [
          'natural 3/4 perspective desktop photography',
          'cozy angled over-the-desk studio shot',
          'warm sunlit side-angle close-up lifestyle shot',
        ];
        const cameraAngle = angles[(Math.max(1, conceptIndex) - 1) % angles.length];
        const deviceDesc = isPaperMedium
          ? `printed planner pages (${refContentDesc}) resting flat on an attractive desk beside a fine pen — keep all 4 paper corners crisp and 100% uncovered`
          : `sleek dark-bezel tablet displaying the actual planner page (${refContentDesc}) with natural human hands in a cozy knit sweater sleeve holding ONLY the outer bezel edge or holding a white stylus near the lower-right corner so the entire rectangular screen face and all 4 corners remain 100% visible and unobstructed`;
        const framingClause = extraStrictFraming
          ? 'CRITICAL FRAMING: Do NOT let fingers, stylus, pen, or cup touch or cover ANY part of the rectangular screen or paper sheet.'
          : 'Keep hands/stylus strictly on the outer bezel or desk edge so they never cover the text area.';
        return `Realistic professional Etsy lifestyle product photography in vertical 2:3 composition (${cameraAngle}) for "${product.name}". ${cleanSceneMood ? `${cleanSceneMood}. ` : ''}Show a ${deviceDesc}. ${framingClause} Surround with attractive desk environment (${targetStyle.geminiArtDirection}; plain solid-color ceramic coffee/tea cup with ZERO text, fresh botanicals, glasses, completely blank unprinted closed leather notebook with ZERO cover text), natural window daylight, crisp realistic shadows, natural human hands and realistic proportions. ${focusedUserDirection ? `Style guidance: ${focusedUserDirection.slice(0, 650)}. ` : ''}Single cohesive photograph (not a collage, strictly NO text overlays, NO printed words on mugs or notebooks, NO misspelled words, NO gibberish letters, no watermarks).`.slice(
          0,
          8000
        );
      }

      if (activeStyleMode === 'colourful_poster') {
        if (useVectorPosterAndPageComposite) {
          return `Soft seamless pastel abstract watercolor and bokeh paper wash BACKGROUND ONLY in vertical 2:3 composition. Gentle pastel pink, lavender purple, butter yellow, mint green and sky blue color gradients fading into a wide bright smooth cream-white center, top and bottom. ${cleanSceneMood ? `Color mood: ${cleanSceneMood}. ` : ''}CRITICAL RULE: strictly abstract soft color washes ONLY — NO drawings, NO icons, NO shapes, NO lines, NO banners, NO paper sheets, NO tablets, strictly ZERO text, ZERO words, ZERO letters, ZERO numbers, and NO watermarks anywhere.`.slice(
            0,
            8000
          );
        }
        const featureTags = sellingPoints.slice(0, 3).join(' · ');
        return `Attractive illustrated Etsy bestseller graphic-design promotional poster in vertical 2:3 composition for "${product.name}". Large bold legible top headline reading "${effectiveHeadline}". Show the central planner page clearly displayed in crisp detail (${refContentDesc}) on a charming pastel paper-textured background with pastel pink, purple, yellow, mint and soft blue graphic accents, decorative hand-drawn arrows, stars and hearts, subtle decorative botanical/sparkle illustrations, and colourful feature callout labels${featureTags ? ` (${featureTags})` : ''}. ${cleanSceneMood ? `Art direction: ${cleanSceneMood}. ` : ''}${focusedUserDirection ? `Poster direction: ${focusedUserDirection.slice(0, 650)}. ` : ''}Clean, professionally balanced Etsy promotional poster (single poster, not a split collage, 100% accurate English spelling, no watermarks).`.slice(
          0,
          8000
        );
      }

      if (activeStyleMode === 'desk_feature_poster') {
        if (useVectorPosterAndPageComposite) {
          return `Warm sunlit natural oak wooden desk flatlay STUDIO BACKGROUND ONLY in vertical 2:3 composition. Soft morning window light at the top, a white ceramic potted green plant in the upper-left edge, a plain solid ceramic coffee/latte cup on a cork coaster near the far outer right edge, and a slim gold-and-black pen along the outer edge, leaving a completely clear wide uncluttered wooden tabletop across the center and bottom. CRITICAL RULE: strictly blank wooden desk background ONLY — NO planner books, NO paper sheets, NO notebooks, NO tablets, NO sticky notes, NO badges, strictly ZERO text, ZERO words, ZERO letters, ZERO numbers, and NO watermarks anywhere.`.slice(
            0,
            8000
          );
        }
        return `Attractive warm sunlit wooden desk Etsy promotional poster in vertical 2:3 composition for "${product.name}" with potted green plant, coffee cup, pen, angled planner cover (${refContentDesc}), crisp headline "${effectiveHeadline}", and clean feature pills (100% accurate English spelling, no watermarks).`.slice(
          0,
          8000
        );
      }

      if (activeStyleMode === 'page_transform') {
        if (useVectorPosterAndPageComposite) {
          return `Soft seamless aesthetic watercolor paper wash and gentle outer corner tint BACKGROUND ONLY in vertical 2:3 composition (${targetStyle.paletteName}), subtle clean paper grain, leaving a wide bright smooth off-white center. ${cleanSceneMood ? `Palette notes: ${cleanSceneMood}. ` : ''}CRITICAL RULE: strictly abstract subtle stationery background ONLY — NO drawings, NO lines, NO fake handwriting, NO table grids, strictly ZERO text, ZERO words, ZERO letters, ZERO numbers, and NO tablet/desk mockups.`.slice(
            0,
            8000
          );
        }
        return `AI digital planner page visual transformation in vertical 2:3 composition for "${product.name}". Directly transform and recreate the attached reference PDF planner page into an attractive, polished, commercially marketable digital planner page image. Preserve every original heading, label, wording, tracker category, and table/writing layout faithfully while upgrading typography, balanced spacing, alignment, visual hierarchy, complementary theme colors (${targetStyle.paletteName}), tasteful decorative illustrations/icons, refined borders, and subtle clean paper/digital background. ${cleanSceneMood ? `Page design notes: ${cleanSceneMood}. ` : ''}${focusedUserDirection ? `Transformation rules: ${focusedUserDirection.slice(0, 650)}. ` : ''}Full-page standalone planner sheet design (NOT inside a tablet mockup, NOT a desk flatlay, no dark marketing banner, 100% accurate English spelling, no watermarks).`.slice(
          0,
          8000
        );
      }

      if (activeStyleMode === 'custom_freeform') {
        const handClause = allowHands
          ? 'Keep any hands on the outer bezel or desk edge so the screen/page face and all 4 corners remain completely unobstructed.'
          : 'No unwanted text watermarks or deformed artifacts.';
        return `${focusedUserDirection ? `FOLLOW USER CUSTOM PROMPT CAREFULLY: ${focusedUserDirection}. ` : ''}${cleanSceneMood ? `Scene direction: ${cleanSceneMood}. ` : ''}Vertical 2:3 Pinterest promotional visual showcasing "${product.name}" (${refContentDesc}) with all 4 corners of the displayed page or dark-bezel tablet clearly visible in the upper 65% of the frame and an uncluttered lower surface for typography. Color harmony: ${targetStyle.paletteName}. ${handClause} High resolution, sharp details, blank unprinted props only, strictly NO added AI text overlays, NO text banners, NO stray gibberish labels on props, NO misspelled words, single cohesive image (not a collage).`.slice(
          0,
          8000
        );
      }

      // Default: 'minimalist_ad' (Style B: Minimalist Premium Etsy Advertisement)
      const sceneVariation = targetStyle.buildSceneDescription(subjectOrientationHint, presentationMedium);
      const userCustomClause = focusedUserDirection
        ? `STYLE B DIRECTION: ${focusedUserDirection.slice(0, 650)}. `
        : '';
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

      return `${userCustomClause}Minimalist premium Etsy advertisement photograph in vertical 2:3 overhead composition showcasing "${product.name}": ${sceneVariation} ${cleanSceneMood}. The ${subjectOrientationHint} is ${refContentDesc}. Color palette: ${targetStyle.paletteName}. ${framingGuard} Extend one continuous uncluttered stone/marble/neutral surface smoothly all the way to the bottom edge for typography (${forbiddenList}). Full-bleed edge-to-edge photograph.`.slice(
        0,
        8000
      );
    };

    const buildCompactScenePrompt = (targetStyle: PinVisualStyle, maxChars = 650): string => {
      const clampWords = (text: string, limit: number): string => {
        const clean = text.replace(/\s+/g, ' ').trim();
        if (clean.length <= limit) return clean;
        const cut = clean.slice(0, limit).replace(/\s+\S*$/, '').trim();
        return cut || clean.slice(0, limit).trim();
      };

      const shortName = product.name.replace(/\s+/g, ' ').trim().slice(0, 75);
      const shortMood = cleanSceneMood ? cleanSceneMood.slice(0, 110) : '';
      const shortDirection = focusedUserDirection
        ? focusedUserDirection
            .replace(/\b(?:STYLE\s*[ABCD]:|STEP\s*\d+:)\s*/gi, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 220)
        : '';

      if (activeStyleMode === 'lifestyle_mockup') {
        const angles = ['3/4 perspective desk photo', 'cozy angled studio shot', 'warm sunlit side-angle close-up'];
        const angle = angles[(Math.max(1, conceptIndex) - 1) % angles.length];
        const subject = isPaperMedium
          ? 'flat printed A4 planner sheet resting on desk beside a fine pen (all 4 paper corners completely visible)'
          : 'sleek dark-bezel tablet displaying planner page with hands holding ONLY outer edge or stylus beside bezel (screen 100% uncovered)';
        return clampWords(
          `Realistic Etsy lifestyle product photography, vertical 2:3 (${angle}) for "${shortName}". Show ${subject}, plain blank ceramic coffee cup, fresh plants, glasses, completely blank unprinted leather notebook, natural daylight, realistic shadows. Palette: ${targetStyle.paletteName}. ${shortDirection ? `${shortDirection}. ` : ''}${shortMood} Strictly NO text overlays, NO words on mugs or books, NO misspelled words, NO gibberish letters. Single photo.`,
          maxChars
        );
      }

      if (activeStyleMode === 'colourful_poster') {
        if (useVectorPosterAndPageComposite) {
          return clampWords(
            `Soft pastel abstract watercolor bokeh wash BACKGROUND ONLY, vertical 2:3. Gentle pastel pink, lavender, mint, yellow and sky blue gradients fading into smooth bright cream-white center. Strictly abstract color washes ONLY — NO drawings, NO lines, ZERO text, ZERO words, ZERO letters, ZERO numbers, ZERO banners, ZERO mockups.`,
            maxChars
          );
        }
        const headlineShort = clampWords(effectiveHeadline, 56);
        const tagText = sellingPoints.slice(0, 2).join(', ');
        return clampWords(
          `Vibrant illustrated Etsy bestseller promotional poster, vertical 2:3 for "${shortName}". Bold legible top title "${headlineShort}". Central crisp planner page on pastel paper-textured backdrop with pastel pink, purple, yellow, mint and blue accents, hand-drawn stars, arrows, hearts, sparkle illustrations${tagText ? `, labels: ${tagText}` : ''}. ${shortDirection ? `${shortDirection}. ` : ''}Accurate English spelling. Single poster.`,
          maxChars
        );
      }

      if (activeStyleMode === 'desk_feature_poster') {
        if (useVectorPosterAndPageComposite) {
          return clampWords(
            `Warm sunlit oak wooden desk flatlay BACKGROUND ONLY, vertical 2:3. Soft bright morning sunlight at top, white potted greenery in upper-left edge, plain solid latte cup on cork coaster at far outer right edge, slim gold pen at edge, completely open clear wood desk center. Strictly empty desk ONLY — NO books, NO sheets, NO tablets, NO badges, ZERO text, ZERO words, ZERO letters.`,
            maxChars
          );
        }
        return clampWords(
          `Warm sunlit oak wooden desk Etsy poster, vertical 2:3 for "${shortName}". Greenery, latte cup, angled planner cover, crisp title "${clampWords(effectiveHeadline, 52)}", clean benefit pills. Accurate spelling.`,
          maxChars
        );
      }

      if (activeStyleMode === 'page_transform') {
        if (useVectorPosterAndPageComposite) {
          return clampWords(
            `Soft abstract watercolor paper wash & subtle edge tint BACKGROUND ONLY, vertical 2:3. Theme palette (${targetStyle.paletteName}), smooth bright clean off-white center. Strictly abstract paper wash ONLY — NO drawings, NO lines, NO fake writing, ZERO text, ZERO words, ZERO letters, ZERO table grids, NO tablet.`,
            maxChars
          );
        }
        return clampWords(
          `Polished commercially marketable digital planner page design, vertical 2:3 for "${shortName}". Recreate and upgrade the planner page layout with refined typography, clear sections, balanced spacing, theme colors (${targetStyle.paletteName}), tasteful borders and subtle decorative icons. ${shortDirection ? `${shortDirection}. ` : ''}Full-page standalone planner sheet, accurate spelling, not inside a tablet.`,
          maxChars
        );
      }

      if (activeStyleMode === 'custom_freeform') {
        return clampWords(
          `${shortDirection ? `${shortDirection}. ` : ''}Vertical 2:3 high-resolution Etsy promotional visual for "${shortName}". Keep screen or planner sheet flat in upper 65% with all 4 corners unobstructed and clean uncluttered lower margin. Blank unprinted props only. Palette: ${targetStyle.paletteName}. ${shortMood} Strictly NO AI text overlays, NO text banners, NO misspelled words, NO garbled letters. Single cohesive image.`,
          maxChars
        );
      }

      // minimalist_ad (Style B)
      const coreLook = targetStyle.getArtDirection(presentationMedium);
      return clampWords(
        `Minimalist Etsy ad overhead 2:3 photo for "${shortName}": ${coreLook} Keep ${subjectOrientationHint} centered in upper 65% with 12% margins and all 4 corners unobstructed; lower quarter smooth empty surface. Palette: ${targetStyle.paletteName}. ${shortDirection ? `${shortDirection}. ` : ''}No hands, no text overlays.`,
        maxChars
      );
    };

    const generateGeminiScene = async (
      targetStyle: PinVisualStyle,
      extraStrictFraming = false
    ): Promise<Buffer> => {
      const ai = geminiAi ?? getGeminiClient();
      const parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [];
      if (extractedScreen && !useVectorPosterAndPageComposite) {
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

      const backdropPrompt = buildCompactScenePrompt(targetStyle, 640);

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

      const publicBaseUrl = (() => {
        const raw =
          process.env.APP_URL?.trim() ||
          (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN.trim()}` : '');
        return raw ? raw.replace(/\/+$/, '') : '';
      })();

      const resolvePublicRefUrl = (): string | null => {
        const rawSrc =
          sourceImageUrl ||
          (product.pdfPages.length > 0 ? product.pdfPages[Math.max(0, conceptIndex - 1) % product.pdfPages.length] : product.images[0]) ||
          null;
        if (!rawSrc) return null;
        if (rawSrc.startsWith('https://')) return rawSrc;
        if (rawSrc.startsWith('/media/') && publicBaseUrl.startsWith('https://')) {
          return `${publicBaseUrl}${signMediaUrl(rawSrc)}`;
        }
        return null;
      };

      const publicRefUrl = resolvePublicRefUrl();
      const supportsImageInput = (modelId: string): boolean =>
        /\b(klein|kontext|flux-2-flex|mai-image-2)\b/i.test(modelId);

      const candidates: Array<{ model: string; prompt: string; refUrl?: string | null }> = [];

      if (envPollinationsModel) {
        candidates.push({
          model: envPollinationsModel,
          prompt: backdropPrompt,
          refUrl: !useVectorPosterAndPageComposite && supportsImageInput(envPollinationsModel) ? publicRefUrl : null,
        });
      }
      if (envPollinationsModel !== 'flux') {
        candidates.push({ model: 'flux', prompt: backdropPrompt, refUrl: null });
      }
      if (envPollinationsModel !== 'zimage') {
        candidates.push({ model: 'zimage', prompt: backdropPrompt, refUrl: null });
      }

      let lastErr: unknown = null;
      for (const candidate of candidates) {
        for (let attempt = 0; attempt < 2; attempt++) {
          const activeRefUrl = attempt === 0 ? candidate.refUrl ?? null : null;
          const pollinationsPrompt = activeRefUrl
            ? (
                (activeStyleMode === 'page_transform'
                  ? 'Redesign and upgrade the planner page from the reference image: '
                  : activeStyleMode === 'custom_freeform'
                  ? 'Use the reference image ONLY for the planner page content; create a brand-new scene matching this prompt: '
                  : 'Place the planner page from the reference image into this new style: ') + candidate.prompt
              ).slice(0, 720)
            : candidate.prompt;
          try {
            return await callPollinations(
              candidate.model,
              pollinationsPrompt,
              activeRefUrl
            );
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
            if (attempt === 0 && candidate.refUrl && !isPollinationsQuotaOrRate(errMsg)) {
              // Retry same model cleanly without reference image URL if image fetch/input failed
              continue;
            }
            if (
              attempt === 0 &&
              (errMsg.includes('HTTP 429') ||
                errMsg.includes('HTTP 500') ||
                errMsg.includes('HTTP 502') ||
                errMsg.includes('HTTP 503') ||
                errMsg.toLowerCase().includes('timeout') ||
                errMsg.toLowerCase().includes('rate limit'))
            ) {
              await new Promise((r) => setTimeout(r, 2200));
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
        const refSourceBuf =
          includeRefImage && !useVectorPosterAndPageComposite ? extractedScreen?.screenBuf ?? productImgBuf : null;
        const form = new FormData();
        const refInstruction =
          activeStyleMode === 'page_transform'
            ? 'Reference image 0 is the original planner PDF page — visually redesign and transform this exact page with upgraded typography, spacing, theme colors, and tasteful decorative polish while preserving all original headings and structure.'
            : activeStyleMode === 'colourful_poster'
            ? 'Reference image 0 shows the planner page — showcase it clearly at the center of a brand-new colourful illustrated Etsy promotional poster following the full style direction below.'
            : activeStyleMode === 'lifestyle_mockup'
            ? 'Reference image 0 shows the planner page — create a brand-new lifestyle desk photograph displaying it on a tablet/planner with human hands using a stylus, following the full style direction below.'
            : activeStyleMode === 'custom_freeform'
            ? 'Use reference image 0 ONLY for the planner product page content. Do NOT copy the background of reference image 0 — generate a brand-new scene strictly following this user prompt:'
            : 'Reference image 0 shows the exact product layout — place that planner page into this brand-new minimalist overhead studio scene:';
        const effectivePrompt = refSourceBuf
          ? `${refInstruction} ${promptText}`.slice(0, 4000)
          : promptText.slice(0, 4000);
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

      const flux2Prompt = buildScenePrompt(targetStyle, extraStrictFraming).slice(0, 3200);
      const textOnlyPrompt = buildCompactScenePrompt(targetStyle, 720);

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
    const customPromptForbidsText =
      activeStyleMode === 'custom_freeform' &&
      /\b(?:no\s+text|no\s+title|no\s+headline|without\s+text|no\s+overlay|text[\s-]?free|no\s+words)\b/i.test(
        rawCustomPrompt
      );
    const applyBottomScrim =
      activeStyleMode === 'minimalist_ad' ||
      (activeStyleMode === 'custom_freeform' && !customPromptForbidsText) ||
      ((activeStyleMode === 'colourful_poster' ||
        activeStyleMode === 'desk_feature_poster' ||
        activeStyleMode === 'page_transform') &&
        !useVectorPosterAndPageComposite);
    const overlaySvg = applyBottomScrim ? renderBottomEditorialScrimSvg(buildPhotoDescription()) : null;
    const enforceZeroDiffusionText = mode !== 'gemini_ai' || skipQualityCheck || !geminiAi;
    const shouldRequireScreenRestore =
      Boolean(extractedScreen) &&
      (activeStyleMode === 'minimalist_ad' ||
        (enforceZeroDiffusionText &&
          (activeStyleMode === 'lifestyle_mockup' || activeStyleMode === 'custom_freeform')));
    const shouldAttemptSoftScreenRestore =
      Boolean(extractedScreen) &&
      !shouldRequireScreenRestore &&
      (activeStyleMode === 'lifestyle_mockup' || activeStyleMode === 'custom_freeform');
    const minPassScore = 8;

    let bestPinBuf: Buffer | null = null;
    let bestScore = -1;
    let bestReport: PinQualityReport | null = null;
    let bestStyleName = styleLabel;

    for (let attempt = 0; attempt < maxQaAttempts; attempt++) {
      const attemptStyle =
        attempt === 0
          ? style
          : alternateStyles[(attempt - 1) % Math.max(1, alternateStyles.length)] ?? style;
      const attemptLabel = getStyleModeLabel(activeStyleMode, attemptStyle.name);
      const strictFraming = attempt > 0;

      const rawSceneBuf = await generateScene(attemptStyle, strictFraming);
      let fullBleedBg: Buffer = await sharp(rawSceneBuf)
        .resize(1000, 1500, { fit: 'cover', position: 'centre', kernel: sharp.kernel.lanczos3 })
        .sharpen({ sigma: 0.65 })
        .png()
        .toBuffer();

      let screenRestoredOk = true;
      if (extractedScreen && (shouldRequireScreenRestore || shouldAttemptSoftScreenRestore)) {
        if (geminiAi) {
          const restoreResult = await restoreSharpScreenOntoScene(
            geminiAi,
            fullBleedBg,
            extractedScreen,
            presentationMedium,
            { allowFullFrame: activeStyleMode !== 'minimalist_ad' }
          );
          if (restoreResult.restored) {
            fullBleedBg = restoreResult.buf;
          } else if (shouldRequireScreenRestore || restoreResult.reason !== 'occluded') {
            console.warn(
              `[screenRestore] ${mode} (${activeStyleMode}) attempt ${attempt + 1}/${maxQaAttempts} did not restore ${presentationMedium} (${restoreResult.reason}); retrying.`
            );
            if (attempt < maxQaAttempts - 1) {
              screenRestoredOk = false;
            } else {
              const blurredBg = await sharp(fullBleedBg)
                .blur(10)
                .modulate({ brightness: 0.85, saturation: 0.94 })
                .png()
                .toBuffer();
              fullBleedBg = isPaperMedium
                ? await compositeStudioPaperSheetOntoBackdrop(blurredBg, extractedScreen)
                : await compositeStudioTabletOntoBackdrop(blurredBg, extractedScreen);
            }
          }
        } else if (
          shouldRequireScreenRestore ||
          activeStyleMode === 'lifestyle_mockup' ||
          activeStyleMode === 'custom_freeform'
        ) {
          const blurredBg = await sharp(fullBleedBg)
            .blur(10)
            .modulate({ brightness: 0.86, saturation: 0.94 })
            .png()
            .toBuffer();
          fullBleedBg = isPaperMedium
            ? await compositeStudioPaperSheetOntoBackdrop(blurredBg, extractedScreen)
            : await compositeStudioTabletOntoBackdrop(blurredBg, extractedScreen);
        }
      }

      if (!screenRestoredOk) {
        continue;
      }

      if (useVectorPosterAndPageComposite && productImgBuf) {
        const sharpPageSrc = extractedScreen?.screenBuf ?? productImgBuf;
        if (activeStyleMode === 'colourful_poster') {
          const pageBuf = await sharp(sharpPageSrc)
            .resize(620, 790, { fit: 'inside', withoutEnlargement: false })
            .sharpen({ sigma: 0.6 })
            .png()
            .toBuffer();
          const pMeta = await sharp(pageBuf).metadata();
          const pw = pMeta.width || 560;
          const ph = pMeta.height || 740;
          const pLeft = Math.round((1000 - pw) / 2);
          const pTop = Math.round(350 + (790 - ph) / 2);

          const posterHeadlineFit = fitWrappedText(fonts.display, effectiveHeadline, [58, 50, 44], 860, 2);
          const posterSubFit = fitWrappedText(fonts.body, buildPhotoDescription(), [23, 21, 19], 820, 2);
          const headlinePaths = posterHeadlineFit.lines
            .map((line, idx) =>
              renderVectorText(fonts.display, line, 500, 146 + idx * Math.round(posterHeadlineFit.fontSize * 1.15), posterHeadlineFit.fontSize, '#2B1B2E', 'center')
            )
            .join('\n');
          const subPaths = posterSubFit.lines
            .map((line, idx) =>
              renderVectorText(fonts.body, line, 500, 266 + idx * 30, posterSubFit.fontSize, '#5C4461', 'center')
            )
            .join('\n');
          const chips = [
            { text: wordSafeClamp(sellingPoints[0] || 'Clean Planner Layout', 34), fill: '#FAD4E2', stroke: '#E996B6', x: 70, y: 1215 },
            { text: wordSafeClamp(sellingPoints[1] || 'Instant Digital PDF', 34), fill: '#D8F5E5', stroke: '#86D5AB', x: 520, y: 1215 },
            { text: wordSafeClamp(sellingPoints[2] || verifiedFormatLabel, 34), fill: '#FFF2B8', stroke: '#E8CB61', x: 70, y: 1315 },
            { text: wordSafeClamp(sellingPoints[3] || 'Organized & Easy Use', 34), fill: '#DCEEFF', stroke: '#8ABCEB', x: 520, y: 1315 },
          ];
          const chipsSvg = chips
            .map((chip) => {
              const chipFit = fitWrappedText(fonts.bold, chip.text, [20, 18, 16, 14.5], 366, 1);
              const labelText = chipFit.lines[0] || '';
              const textPath = renderVectorText(fonts.bold, labelText, chip.x + 205, chip.y + 43, chipFit.fontSize, '#2B1B2E', 'center');
              return `<rect x="${chip.x}" y="${chip.y}" width="410" height="68" rx="16" fill="${chip.fill}" fill-opacity="0.97" stroke="${chip.stroke}" stroke-width="2.5" />${textPath}`;
            })
            .join('\n');
          const posterVeilOpacity = !geminiAi || skipQualityCheck ? '0.86' : '0.68';

          const posterOverlaySvg = `
          <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <linearGradient id="topPosterWash" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#FFF9FB" stop-opacity="0.97" />
                <stop offset="82%" stop-color="#FFF9FB" stop-opacity="0.92" />
                <stop offset="100%" stop-color="#FFF9FB" stop-opacity="0" />
              </linearGradient>
              <linearGradient id="bottomPosterWash" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#FFF9FB" stop-opacity="0" />
                <stop offset="26%" stop-color="#FFF9FB" stop-opacity="0.92" />
                <stop offset="100%" stop-color="#FFF9FB" stop-opacity="0.98" />
              </linearGradient>
            </defs>
            <rect x="26" y="26" width="948" height="1448" rx="28" fill="#FFFDFB" fill-opacity="${posterVeilOpacity}" stroke="#F1D4E0" stroke-width="2" />
            <rect x="0" y="0" width="1000" height="335" fill="url(#topPosterWash)" />
            <rect x="0" y="1175" width="1000" height="325" fill="url(#bottomPosterWash)" />
            <!-- Crisp vector stars, hearts, sparkles & flourish arrows in outer margins -->
            <path d="M108 400 L116 421 L138 422 L120 435 L127 456 L108 444 L89 456 L96 435 L78 422 L100 421 Z" fill="#F9C74F" stroke="#D99B26" stroke-width="2" />
            <path d="M96 540 Q138 502 168 548" fill="none" stroke="#9B72CF" stroke-width="3.5" stroke-linecap="round" />
            <path d="M152 548 L169 550 L165 533" fill="none" stroke="#9B72CF" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" />
            <path d="M112 795 Q118 820 142 826 Q118 832 112 857 Q106 832 82 826 Q106 820 112 795 Z" fill="#86D5AB" opacity="0.88" />
            <circle cx="104" cy="968" r="10" fill="#FAD4E2" />
            <path d="M892 435 C892 419 866 417 866 437 C866 453 892 469 892 469 C892 469 918 453 918 437 C918 417 892 419 892 435 Z" fill="#F48FB1" stroke="#D85C8A" stroke-width="2" />
            <path d="M896 618 Q902 640 924 646 Q902 652 896 674 Q890 652 868 646 Q890 640 896 618 Z" fill="#E6D8FF" stroke="#9B72CF" stroke-width="1.5" />
            <path d="M904 812 Q866 770 832 798" fill="none" stroke="#4CA984" stroke-width="3.5" stroke-linecap="round" />
            <path d="M848 803 L831 799 L837 783" fill="none" stroke="#4CA984" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" />
            <circle cx="894" cy="974" r="9" fill="#FFF2B8" stroke="#E8CB61" stroke-width="1.5" />
            ${headlinePaths}
            ${subPaths}
            <rect x="${pLeft + 12}" y="${pTop + 16}" width="${pw}" height="${ph}" rx="16" fill="#2B1B2E" fill-opacity="0.18" />
            <rect x="${pLeft - 6}" y="${pTop - 6}" width="${pw + 12}" height="${ph + 12}" rx="14" fill="#FFFFFF" stroke="#E996B6" stroke-width="3" />
            ${chipsSvg}
          </svg>`;

          fullBleedBg = await sharp(fullBleedBg)
            .composite([
              { input: Buffer.from(posterOverlaySvg), top: 0, left: 0 },
              { input: pageBuf, top: pTop, left: pLeft },
            ])
            .png({ quality: 92 })
            .toBuffer();
        } else if (activeStyleMode === 'desk_feature_poster') {
          fullBleedBg = await renderDeskFeaturePosterOntoBackdrop({
            backdropBuf: fullBleedBg,
            pageBuf: sharpPageSrc,
            variant: deskPosterVariant,
            headline: effectiveHeadline,
            subtitle: buildPhotoDescription(),
            sellingPoints,
            formatLabel: verifiedFormatLabel,
            pageCount: product.pdfPages.length,
            pageTagLabel: concept.conceptName,
            isPaperMedium,
            textTools: {
              fonts,
              fitWrappedText,
              renderVectorText,
              wordSafeClamp,
            },
          });
        } else if (activeStyleMode === 'page_transform') {
          const transformedPage = await getRedesignedPageBuffer(attemptStyle, sharpPageSrc);
          const pMeta = await sharp(transformedPage).metadata();
          const pw = pMeta.width || 760;
          const ph = pMeta.height || 1080;
          const pLeft = Math.round((1000 - pw) / 2);
          const pTop = Math.round(215 + (1140 - ph) / 2);
          const headerFit = fitWrappedText(fonts.display, effectiveHeadline, [40, 34, 28, 24], 820, 1);
          const headerPath = renderVectorText(
            fonts.display,
            headerFit.lines[0] || wordSafeClamp(product.name, 42),
            500,
            116,
            headerFit.fontSize,
            style.textHex,
            'center'
          );
          const subTagPath = renderVectorText(
            fonts.bold,
            `${verifiedFormatLabel} · DESIGNED EDITION`,
            500,
            154,
            17,
            accent,
            'center',
            3.5
          );
          const footerFit = fitWrappedText(fonts.body, buildPhotoDescription(), [20, 18, 16], 780, 1);
          const footerPath = renderVectorText(
            fonts.body,
            footerFit.lines[0] || '',
            500,
            1432,
            footerFit.fontSize,
            style.mutedTextHex,
            'center'
          );
          const pageOverlaySvg = `
          <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
            <rect width="1000" height="1500" fill="#FFFDFB" fill-opacity="0.28" />
            <rect x="42" y="42" width="916" height="1416" rx="24" fill="#FFFDFB" fill-opacity="0.96" stroke="${accent}" stroke-opacity="0.38" stroke-width="2.5" />
            <rect x="56" y="56" width="888" height="1388" rx="18" fill="none" stroke="${accent}" stroke-opacity="0.18" stroke-width="1.5" />
            ${headerPath}
            ${subTagPath}
            <line x1="340" y1="176" x2="660" y2="176" stroke="${accent}" stroke-width="2" opacity="0.45" />
            <rect x="${pLeft + 12}" y="${pTop + 16}" width="${pw}" height="${ph}" rx="14" fill="${style.scrimHex}" fill-opacity="0.14" />
            <rect x="${pLeft - 5}" y="${pTop - 5}" width="${pw + 10}" height="${ph + 10}" rx="12" fill="#FFFFFF" stroke="${accent}" stroke-opacity="0.45" stroke-width="3" />
            ${footerPath}
          </svg>`;

          fullBleedBg = await sharp(fullBleedBg)
            .composite([
              { input: Buffer.from(pageOverlaySvg), top: 0, left: 0 },
              { input: transformedPage, top: pTop, left: pLeft },
            ])
            .png({ quality: 92 })
            .toBuffer();
        }
      }

      const candidatePinBuf = overlaySvg
        ? await sharp(fullBleedBg)
            .composite([{ input: Buffer.from(overlaySvg), top: 0, left: 0 }])
            .png({ quality: 92 })
            .toBuffer()
        : fullBleedBg;

      if (skipQualityCheck || !geminiAi) {
        await sharp(candidatePinBuf).toFile(outputPath);
        return {
          imagePath: `/media/pins/${filename}`,
          qualityReport: null,
          styleNameUsed: attemptLabel,
          fellBackToEditorial: false,
        };
      }

      const qa = await inspectPinImageQuality(
        geminiAi,
        candidatePinBuf,
        product.name,
        effectiveHeadline,
        presentationMedium,
        {
          styleMode: activeStyleMode,
          allowHumanHands: allowHands,
          expectBottomHeadline: applyBottomScrim,
          customPromptHint: focusedUserDirection || rawCustomPrompt || null,
          minScore: minPassScore,
        }
      );
      if (qa.score > bestScore) {
        bestScore = qa.score;
        bestPinBuf = candidatePinBuf;
        bestReport = qa;
        bestStyleName = attemptLabel;
      }

      if (qa.checkedWithAi && qa.approved && qa.score >= minPassScore) {
        await sharp(candidatePinBuf).toFile(outputPath);
        return {
          imagePath: `/media/pins/${filename}`,
          qualityReport: qa,
          styleNameUsed: attemptLabel,
          fellBackToEditorial: false,
        };
      }

      console.warn(
        `[pinQualityCheck] ${mode} (${activeStyleMode}) attempt ${attempt + 1}/${maxQaAttempts} flagged (${qa.score}/10): ${qa.summary}`
      );
    }

    const canKeepAiRender =
      Boolean(bestPinBuf) &&
      (Boolean(
        bestReport?.checkedWithAi &&
          (bestReport?.approved || bestScore >= minPassScore || (!productImgBuf && bestScore >= 7))
      ) ||
        (!productImgBuf && !bestReport?.checkedWithAi));

    if (bestPinBuf && canKeepAiRender) {
      await sharp(bestPinBuf).toFile(outputPath);
      return {
        imagePath: `/media/pins/${filename}`,
        qualityReport: bestReport,
        styleNameUsed: bestStyleName,
        fellBackToEditorial: false,
      };
    }

    console.warn(`[pinQualityCheck] All ${mode} (${activeStyleMode}) attempts scored below ${minPassScore}/10 threshold; falling back to Editorial composite.`);
  }

  // Editorial 1000 x 1500 Full-Bleed Edge-to-Edge Studio Composite with Vector Fonts
  if (activeStyleMode === 'desk_feature_poster' && productImgBuf) {
    const editorialMedium = resolvePresentationMedium(product, undefined, conceptIndex);
    const deskVariant: DeskPosterVariant = (() => {
      const hint = `${product.name} ${effectiveHeadline} ${concept.conceptName}`.toLowerCase();
      if (/\b(budget|finance|expense|saving|money|emerald|cover)\b/.test(hint)) {
        return conceptIndex % 2 === 0 ? 'sticky_pastel' : 'emerald_seal';
      }
      if (/\b(adhd|daily|habit|self[- ]?care|mood|focus|wellness|water)\b/.test(hint)) {
        return conceptIndex % 2 === 1 ? 'sticky_pastel' : 'emerald_seal';
      }
      return conceptIndex % 2 === 0 ? 'sticky_pastel' : 'emerald_seal';
    })();

    const deskPosterBuf = await renderDeskFeaturePosterOntoBackdrop({
      backdropBuf: null,
      pageBuf: productImgBuf,
      variant: deskVariant,
      headline: effectiveHeadline,
      subtitle: buildPhotoDescription(),
      sellingPoints,
      formatLabel: verifiedFormatLabel,
      pageCount: product.pdfPages.length,
      pageTagLabel: concept.conceptName,
      isPaperMedium: editorialMedium === 'paper',
      textTools: {
        fonts,
        fitWrappedText,
        renderVectorText,
        wordSafeClamp,
      },
    });

    await sharp(deskPosterBuf).toFile(outputPath);

    return {
      imagePath: `/media/pins/${filename}`,
      qualityReport: null,
      styleNameUsed: styleLabel,
      fellBackToEditorial: mode !== 'editorial_composite',
    };
  }

  if (activeStyleMode === 'colourful_poster' && productImgBuf) {
    const pageBuf = await sharp(productImgBuf)
      .resize(620, 790, { fit: 'inside', withoutEnlargement: false })
      .sharpen({ sigma: 0.55 })
      .png()
      .toBuffer();
    const pMeta = await sharp(pageBuf).metadata();
    const pw = pMeta.width || 560;
    const ph = pMeta.height || 740;
    const pLeft = Math.round((1000 - pw) / 2);
    const pTop = Math.round(350 + (790 - ph) / 2);

    const posterHeadlineFit = fitWrappedText(fonts.display, effectiveHeadline, [58, 50, 44], 860, 2);
    const posterSubFit = fitWrappedText(fonts.body, buildPhotoDescription(), [23, 21, 19], 820, 2);
    const headlinePaths = posterHeadlineFit.lines
      .map((line, idx) =>
        renderVectorText(fonts.display, line, 500, 146 + idx * Math.round(posterHeadlineFit.fontSize * 1.15), posterHeadlineFit.fontSize, '#2B1B2E', 'center')
      )
      .join('\n');
    const subPaths = posterSubFit.lines
      .map((line, idx) =>
        renderVectorText(fonts.body, line, 500, 266 + idx * 30, posterSubFit.fontSize, '#5C4461', 'center')
      )
      .join('\n');

    const chips = [
      { text: wordSafeClamp(sellingPoints[0] || 'Clean Planner Layout', 34), fill: '#FAD4E2', stroke: '#E996B6', x: 70, y: 1215 },
      { text: wordSafeClamp(sellingPoints[1] || 'Instant Digital PDF', 34), fill: '#D8F5E5', stroke: '#86D5AB', x: 520, y: 1215 },
      { text: wordSafeClamp(sellingPoints[2] || verifiedFormatLabel, 34), fill: '#FFF2B8', stroke: '#E8CB61', x: 70, y: 1315 },
      { text: wordSafeClamp(sellingPoints[3] || 'Organized & Easy Use', 34), fill: '#DCEEFF', stroke: '#8ABCEB', x: 520, y: 1315 },
    ];

    const chipsSvg = chips
      .map((chip) => {
        const chipFit = fitWrappedText(fonts.bold, chip.text, [20, 18, 16, 14.5], 366, 1);
        const labelText = chipFit.lines[0] || '';
        const textPath = renderVectorText(fonts.bold, labelText, chip.x + 205, chip.y + 43, chipFit.fontSize, '#2B1B2E', 'center');
        return `
          <rect x="${chip.x}" y="${chip.y}" width="410" height="68" rx="16" fill="${chip.fill}" stroke="${chip.stroke}" stroke-width="2.5" />
          ${textPath}
        `;
      })
      .join('\n');

    const posterSvg = `
    <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="pastelPosterBg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#FFF4F8" />
          <stop offset="35%" stop-color="#FDF8EE" />
          <stop offset="70%" stop-color="#F2FBF7" />
          <stop offset="100%" stop-color="#F3EEFF" />
        </linearGradient>
      </defs>
      <rect width="1000" height="1500" fill="url(#pastelPosterBg)" />
      <!-- Pastel corner shapes -->
      <circle cx="95" cy="110" r="78" fill="#FAD4E2" opacity="0.55" />
      <circle cx="910" cy="180" r="95" fill="#E6D8FF" opacity="0.55" />
      <circle cx="110" cy="1080" r="88" fill="#FFF2B8" opacity="0.65" />
      <circle cx="905" cy="990" r="92" fill="#D2F4E3" opacity="0.65" />
      <!-- Hand-drawn stars, hearts & curved arrows -->
      <path d="M128 320 L137 344 L162 345 L142 360 L149 384 L128 370 L107 384 L114 360 L94 345 L119 344 Z" fill="#F9C74F" stroke="#D99B26" stroke-width="2.5" />
      <path d="M876 360 C876 342 848 340 848 362 C848 380 876 398 876 398 C876 398 904 380 904 362 C904 340 876 342 876 360 Z" fill="#F48FB1" stroke="#D85C8A" stroke-width="2.5" />
      <path d="M115 470 Q155 430 190 475" fill="none" stroke="#9B72CF" stroke-width="4" stroke-linecap="round" />
      <path d="M174 475 L191 477 L187 460" fill="none" stroke="#9B72CF" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M885 780 Q845 735 805 765" fill="none" stroke="#4CA984" stroke-width="4" stroke-linecap="round" />
      <path d="M820 770 L804 766 L810 750" fill="none" stroke="#4CA984" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" />
      ${headlinePaths}
      ${subPaths}
      <rect x="${pLeft + 12}" y="${pTop + 16}" width="${pw}" height="${ph}" rx="16" fill="#C9B4D8" fill-opacity="0.32" />
      <rect x="${pLeft - 4}" y="${pTop - 4}" width="${pw + 8}" height="${ph + 8}" rx="14" fill="#FFFFFF" stroke="#E996B6" stroke-width="3" />
      ${chipsSvg}
    </svg>`;

    await sharp(Buffer.from(posterSvg))
      .composite([{ input: pageBuf, top: pTop, left: pLeft }])
      .png({ quality: 92 })
      .toFile(outputPath);

    return {
      imagePath: `/media/pins/${filename}`,
      qualityReport: null,
      styleNameUsed: styleLabel,
      fellBackToEditorial: mode !== 'editorial_composite',
    };
  }

  if (activeStyleMode === 'lifestyle_mockup' && productImgBuf) {
    const rawPage = await sharp(productImgBuf)
      .resize(620, 820, { fit: 'inside', withoutEnlargement: false })
      .sharpen({ sigma: 0.55 })
      .png()
      .toBuffer();
    const pm = await sharp(rawPage).metadata();
    const pw = pm.width || 560;
    const ph = pm.height || 760;
    const bezel = 20;
    const tabletW = pw + bezel * 2;
    const tabletH = ph + bezel * 2;

    const tiltedTablet = await sharp({
      create: {
        width: tabletW,
        height: tabletH,
        channels: 4,
        background: { r: 24, g: 22, b: 26, alpha: 1 },
      },
    })
      .composite([{ input: rawPage, top: bezel, left: bezel }])
      .png()
      .toBuffer();

    const rotatedTablet = await sharp(tiltedTablet)
      .rotate(-5, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer();
    const rm = await sharp(rotatedTablet).metadata();
    const rw = rm.width || tabletW + 60;
    const rh = rm.height || tabletH + 60;
    const tLeft = Math.round((1000 - rw) / 2);
    const tTop = Math.round(310 + (940 - rh) / 2);

    const lifestyleHeadlineFit = fitWrappedText(fonts.display, effectiveHeadline, [48, 44, 40], 840, 2);
    const lifestyleHeadlinePaths = lifestyleHeadlineFit.lines
      .map((line, idx) =>
        renderVectorText(fonts.display, line, 80, 128 + idx * 58, lifestyleHeadlineFit.fontSize, style.textHex, 'left')
      )
      .join('\n');
    const lifestyleKicker = renderVectorText(
      fonts.bold,
      `${verifiedFormatLabel} · LIFESTYLE PREVIEW`,
      80,
      78,
      18,
      accent,
      'left',
      3
    );
    const captionFit = fitWrappedText(fonts.body, buildPhotoDescription(), [22, 20], 820, 2);
    const captionPaths = captionFit.lines
      .map((line, idx) =>
        renderVectorText(fonts.body, line, 500, 1365 + idx * 32, captionFit.fontSize, style.mutedTextHex, 'center')
      )
      .join('\n');

    const lifestyleBgSvg = `
    <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="lifestyleDeskGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${bgTint}" />
          <stop offset="55%" stop-color="${style.surfaceHex}" />
          <stop offset="100%" stop-color="#EDE2D8" />
        </linearGradient>
        <linearGradient id="sunbeam" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.45" />
          <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0" />
        </linearGradient>
      </defs>
      <rect width="1000" height="1500" fill="url(#lifestyleDeskGrad)" />
      <polygon points="0,0 620,0 1000,980 280,1500 0,1500" fill="url(#sunbeam)" />
      <!-- Decorative ceramic cup & botanical ring on upper right -->
      <circle cx="885" cy="145" r="88" fill="#E6D5C7" opacity="0.55" />
      <circle cx="885" cy="145" r="64" fill="#FFFFFF" opacity="0.82" />
      <circle cx="885" cy="145" r="50" fill="#B57B52" opacity="0.72" />
      <!-- Subtle pen / stylus prop beside tablet -->
      <g transform="translate(835, 620) rotate(14)">
        <rect x="0" y="0" width="16" height="360" rx="8" fill="#FFFFFF" stroke="#D5C8BE" stroke-width="2" />
        <polygon points="2,360 14,360 8,384" fill="#B89F8D" />
      </g>
      <!-- Angled soft shadow behind tablet -->
      <g transform="translate(${tLeft + 26}, ${tTop + 32}) rotate(-5)">
        <rect x="30" y="30" width="${tabletW}" height="${tabletH}" rx="28" fill="#2A1C16" fill-opacity="0.18" />
      </g>
      ${lifestyleKicker}
      ${lifestyleHeadlinePaths}
      ${captionPaths}
    </svg>`;

    await sharp(Buffer.from(lifestyleBgSvg))
      .composite([{ input: rotatedTablet, top: Math.max(220, tTop), left: Math.max(20, tLeft) }])
      .png({ quality: 92 })
      .toFile(outputPath);

    return {
      imagePath: `/media/pins/${filename}`,
      qualityReport: null,
      styleNameUsed: styleLabel,
      fellBackToEditorial: mode !== 'editorial_composite',
    };
  }

  if (activeStyleMode === 'page_transform' && productImgBuf) {
    const transformedPage = await getRedesignedPageBuffer(style, productImgBuf);
    const pMeta = await sharp(transformedPage).metadata();
    const pw = pMeta.width || 760;
    const ph = pMeta.height || 1080;
    const pLeft = Math.round((1000 - pw) / 2);
    const pTop = Math.round(215 + (1140 - ph) / 2);
    const headerFit = fitWrappedText(fonts.display, effectiveHeadline, [40, 34, 28, 24], 820, 1);
    const headerPath = renderVectorText(
      fonts.display,
      headerFit.lines[0] || wordSafeClamp(product.name, 42),
      500,
      116,
      headerFit.fontSize,
      style.textHex,
      'center'
    );
    const subTagPath = renderVectorText(
      fonts.bold,
      `${verifiedFormatLabel} · DESIGNED EDITION`,
      500,
      154,
      17,
      accent,
      'center',
      3.5
    );
    const footerFit = fitWrappedText(fonts.body, buildPhotoDescription(), [20, 18, 16], 780, 1);
    const footerPath = renderVectorText(
      fonts.body,
      footerFit.lines[0] || '',
      500,
      1432,
      footerFit.fontSize,
      style.mutedTextHex,
      'center'
    );
    const transformedSvg = `
    <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="pageTransformCanvas" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${bgTint}" />
          <stop offset="50%" stop-color="#FFFFFF" />
          <stop offset="100%" stop-color="${style.surfaceHex}" />
        </linearGradient>
      </defs>
      <rect width="1000" height="1500" fill="url(#pageTransformCanvas)" />
      <rect x="38" y="38" width="924" height="1424" rx="28" fill="none" stroke="${accent}" stroke-opacity="0.32" stroke-width="2.5" />
      <rect x="52" y="52" width="896" height="1396" rx="20" fill="none" stroke="${accent}" stroke-opacity="0.16" stroke-width="1.5" />
      <circle cx="96" cy="96" r="10" fill="${accent}" opacity="0.28" />
      <circle cx="904" cy="96" r="10" fill="${accent}" opacity="0.28" />
      ${headerPath}
      ${subTagPath}
      <line x1="340" y1="176" x2="660" y2="176" stroke="${accent}" stroke-width="2" opacity="0.45" />
      <rect x="${pLeft + 12}" y="${pTop + 16}" width="${pw}" height="${ph}" rx="14" fill="${style.scrimHex}" fill-opacity="0.14" />
      <rect x="${pLeft - 5}" y="${pTop - 5}" width="${pw + 10}" height="${ph + 10}" rx="12" fill="#FFFFFF" stroke="${accent}" stroke-opacity="0.45" stroke-width="3" />
      ${footerPath}
    </svg>`;

    await sharp(Buffer.from(transformedSvg))
      .composite([{ input: transformedPage, top: pTop, left: pLeft }])
      .png({ quality: 92 })
      .toFile(outputPath);

    return {
      imagePath: `/media/pins/${filename}`,
      qualityReport: null,
      styleNameUsed: styleLabel,
      fellBackToEditorial: mode !== 'editorial_composite',
    };
  }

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

        const kickerPath = renderVectorText(fonts.bold, verifiedFormatLabel, 72, 118, 20, '#F6B8CC', 'left', 3.5);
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
          styleNameUsed: styleLabel,
          fellBackToEditorial: mode !== 'editorial_composite',
        };
      }

      // Landscape Variant B: Style-matched pastel tinted studio canvas + full-width sharp uncropped photo
      const kickerPath = renderVectorText(fonts.bold, verifiedFormatLabel, 500, 114, 19, accent, 'center', 3.5);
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
        styleNameUsed: styleLabel,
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
        styleNameUsed: styleLabel,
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
    const bulletFit = sellingPoints[0]
      ? fitWrappedText(fonts.bold, `· ${sellingPoints[0]}`, [21, 18, 16], 740, 1)
      : { lines: [], fontSize: 21 };
    const bulletLine = bulletFit.lines[0] || '';

    const kickerPath = renderVectorText(fonts.bold, verifiedFormatLabel, 500, 102, 19, accent, 'center', 3.5);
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
        ? renderVectorText(fonts.bold, bulletLine, 500, bulletY, bulletFit.fontSize, accent, 'center')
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
      styleNameUsed: styleLabel,
      fellBackToEditorial: mode !== 'editorial_composite',
    };
  }

  // Fallback full-bleed 1000 x 1500 studio layout when no product image is uploaded
  const fallbackHeadlineFit = fitWrappedText(fonts.display, effectiveHeadline, [56, 48, 42], 820, 3);
  const fallbackSubFit = fitWrappedText(fonts.body, concept.subheadlineOverlay, [27, 24, 21], 780, 2);
  const titleLines = wrapLinesForFont(fonts.display, product.name, 38, 660, 2);
  const bulletLines = sellingPoints.slice(0, 3);

  const kickerPath = renderVectorText(fonts.bold, verifiedFormatLabel, 500, 128, 20, accent, 'center', 3.5);
  const headlinePaths = fallbackHeadlineFit.lines
    .map((line, idx) => renderVectorText(fonts.display, line, 500, 224 + idx * 68, fallbackHeadlineFit.fontSize, '#22181C', 'center'))
    .join('\n');
  const subPaths = fallbackSubFit.lines
    .map((line, idx) => renderVectorText(fonts.body, line, 500, 446 + idx * 36, fallbackSubFit.fontSize, '#6E5A61', 'center'))
    .join('\n');
  const cardTitlePaths = titleLines
    .map((line, idx) => renderVectorText(fonts.display, line, 500, 740 + idx * 48, 38, '#22181C', 'center'))
    .join('\n');
  const cardSubFit = fitWrappedText(fonts.bold, concept.conceptName.toUpperCase(), [20, 17, 15], 640, 1);
  const cardSubPath = renderVectorText(fonts.bold, cardSubFit.lines[0] || '', 500, 880, cardSubFit.fontSize, accent, 'center', 2.0);
  const bulletsSvg = bulletLines
    .map((pt, idx) => {
      const bFit = fitWrappedText(fonts.body, pt, [24, 21, 18], 680, 1);
      const wrapped = bFit.lines[0] || '';
      if (!wrapped) return '';
      return `
        <circle cx="152" cy="${1150 + idx * 52 - 7}" r="5" fill="${accent}" />
        ${renderVectorText(fonts.body, wrapped, 174, 1150 + idx * 52, bFit.fontSize, '#3A2B30', 'left')}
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
    styleNameUsed: styleLabel,
    fellBackToEditorial: mode !== 'editorial_composite',
  };
}
