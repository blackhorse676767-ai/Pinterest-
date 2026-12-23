import crypto from 'node:crypto';
import type { EtsyProduct, GeneratedPin, ImageSourceMode } from '../src/types.ts';
import { clampCustomImagePrompt } from '../src/promptLimits.ts';
import {
  getNowPartsInZone,
  getTimeZoneShortLabel,
  resolveIanaTimeZone,
} from '../src/timezones.ts';
import {
  addHistoryEntry,
  claimScheduledPhotoPinForPublishing,
  computeNextScheduledAtForSettings,
  createScheduledPhotoPin,
  db,
  getAutomationSettings,
  getExistingPinsForProduct,
  getPhotoRotationCampaignById,
  getPinById,
  getProductById,
  getRotationCycleState,
  getScheduledPhotoPinById,
  listAllExistingPinTitles,
  listDuePhotoRotationCampaigns,
  listDueScheduledPhotoPins,
  listHistory,
  markProductPromoted,
  normalizeContentHash,
  pickNextPhotoIndexForRotation,
  recordPdfRotationAdvance,
  recordPhotoRotationRun,
  recordScheduleSlotCompletion,
  selectNextFairProduct,
  selectRandomActiveProduct,
} from './db.ts';
import {
  analyzeProductPhotosAndDraftPins,
  preparePhotoPinAsset1000x1500,
} from './photoPinAnalyzer.ts';
import {
  areTitlesNearDuplicate,
  selectNextPdfWithAiRotationGuard,
  type RotationSelectionDecision,
} from './pdfRotationGuard.ts';
import {
  analyzeProductAndCreateConcepts,
  generatePinImageWithQuality,
  recommendStylesForPdfPages,
  resolvePresentationMedium,
  stripPinNumberingSuffix,
  tryGetGeminiClient,
  type ConceptGenerationPlan,
} from './gemini.ts';
import {
  CURATED_PIN_STYLES,
  extractAllowedStyleModes,
  inferStyleModeFromStyleName,
  pickRandomPagesForProduct,
  pickVariedStyles,
  promptAllowsHumanHands,
} from './pinStyles.ts';
import { inspectPinImageQuality, readPinFileBuffer, type PinQualityReport } from './pinQualityCheck.ts';
import {
  getPinterestStatus,
  publishPinToPinterest,
  publishScheduledPhotoPinToPinterest,
  type PublishPinResult,
} from './pinterest.ts';
import { resolveBoardForAutomation } from './boardSelector.ts';

export async function ensurePinPassesQualityCheck(pin: GeneratedPin): Promise<{
  pin: GeneratedPin;
  report: PinQualityReport;
  regenerated: boolean;
}> {
  const ai = tryGetGeminiClient();
  const product = getProductById(pin.productId);
  const medium = product ? resolvePresentationMedium(product, undefined, pin.conceptIndex) : 'tablet';
  const settings = getAutomationSettings();
  const pinBuf = readPinFileBuffer(pin.imagePath);
  const effectivePrompt = settings.customImagePrompt || settings.generatorCustomImagePrompt || null;
  const inferredStyleMode = inferStyleModeFromStyleName(pin.styleName);
  const customPromptForbidsText =
    inferredStyleMode === 'custom_freeform' &&
    /\b(?:no\s+text|no\s+title|no\s+headline|without\s+text|no\s+overlay|text[\s-]?free|no\s+words)\b/i.test(
      effectivePrompt || ''
    );
  const styleMinScore = inferredStyleMode && inferredStyleMode !== 'minimalist_ad' ? 6 : 8;
  const initialQaOptions = {
    styleMode: inferredStyleMode,
    allowHumanHands: promptAllowsHumanHands(effectivePrompt, inferredStyleMode),
    expectBottomHeadline:
      (inferredStyleMode ?? 'minimalist_ad') === 'minimalist_ad' ||
      (inferredStyleMode === 'custom_freeform' && !customPromptForbidsText),
    customPromptHint: effectivePrompt,
    minScore: styleMinScore,
  };

  const report: PinQualityReport = pinBuf
    ? await inspectPinImageQuality(ai, pinBuf, pin.productName, pin.headlineOverlay, medium, initialQaOptions)
    : {
        approved: false,
        score: 1,
        issues: ['Pin image file is missing or unreadable.'],
        summary: 'Pin image file is missing or unreadable.',
        checkedWithAi: false,
      };

  if (report.approved && report.score >= styleMinScore) {
    return { pin, report, regenerated: false };
  }

  if (!product) {
    return { pin, report, regenerated: false };
  }

  const cleanStyles =
    inferredStyleMode === 'lifestyle_mockup'
      ? CURATED_PIN_STYLES.filter((s) => s.name !== pin.styleName)
      : CURATED_PIN_STYLES.filter((s) => !s.hasHumanHands && s.name !== pin.styleName);
  const chosenStyle =
    cleanStyles[0] ?? CURATED_PIN_STYLES.find((s) => !s.hasHumanHands) ?? CURATED_PIN_STYLES[0];
  const pagePick = pickRandomPagesForProduct(product, 1, [pin.sourcePageLabel])[0];

  const regenOutcome = await generatePinImageWithQuality({
    product,
    concept: {
      conceptName: pin.conceptName,
      conceptAngle: pin.conceptAngle,
      visualPrompt: pin.visualPrompt,
      headlineOverlay: pin.headlineOverlay,
      subheadlineOverlay: pin.subheadlineOverlay,
      seoTitle: pin.seoTitle,
      seoDescription: pin.seoDescription,
      keywords: pin.keywords,
      hashtags: pin.hashtags,
      accentHex: chosenStyle.accentHex,
      bgTintHex: chosenStyle.bgTintHex,
    },
    sellingPoints: pin.sellingPoints,
    mode: pin.imageMode,
    conceptIndex: pin.conceptIndex,
    sourceImageUrl: pagePick?.sourceUrl ?? null,
    visualStyle: chosenStyle,
    cloudflareModel: settings.cloudflareModel,
    pollinationsModel: settings.pollinationsModel,
    customImagePrompt: effectivePrompt,
    styleMode: inferredStyleMode,
    skipQualityCheck: false,
  });

  const finalStyleName = regenOutcome.fellBackToEditorial
    ? `${regenOutcome.styleNameUsed} (Editorial Fallback)`
    : regenOutcome.styleNameUsed;

  db.prepare(`UPDATE pins SET image_path = ?, source_page_label = ?, style_name = ? WHERE id = ?`).run(
    regenOutcome.imagePath,
    pagePick?.pageLabel ?? pin.sourcePageLabel,
    finalStyleName,
    pin.id
  );

  const updatedPin = getPinById(pin.id) ?? pin;
  addHistoryEntry({
    pinId: updatedPin.id,
    productId: updatedPin.productId,
    productName: updatedPin.productName,
    designConcept: updatedPin.conceptName,
    seoTitle: updatedPin.seoTitle,
    eventType: 'generated',
    details: `AI Quality Guard flagged visual issue (${report.summary}) and auto-regenerated pin image (${finalStyleName}).`,
  });

  let finalReport = regenOutcome.qualityReport;
  if (!finalReport) {
    const updatedBuf = readPinFileBuffer(updatedPin.imagePath);
    const updatedStyleMode = inferStyleModeFromStyleName(updatedPin.styleName) ?? inferredStyleMode;
    finalReport = updatedBuf
      ? await inspectPinImageQuality(ai, updatedBuf, updatedPin.productName, updatedPin.headlineOverlay, medium, {
          styleMode: updatedStyleMode,
          allowHumanHands: promptAllowsHumanHands(effectivePrompt, updatedStyleMode),
          expectBottomHeadline:
            (updatedStyleMode ?? 'minimalist_ad') === 'minimalist_ad' ||
            (updatedStyleMode === 'custom_freeform' && !customPromptForbidsText),
          customPromptHint: effectivePrompt,
          minScore: updatedStyleMode && updatedStyleMode !== 'minimalist_ad' ? 6 : 8,
        })
      : {
          approved: true,
          score: 8,
          issues: [],
          summary: 'Auto-regenerated using clean Editorial Composite.',
          checkedWithAi: false,
        };
  }

  return { pin: updatedPin, report: finalReport, regenerated: true };
}

export interface GenerationBatchResult {
  product: EtsyProduct;
  sellingPoints: string[];
  pins: GeneratedPin[];
  publishedCount: number;
  warnings: string[];
  boardName?: string | null;
  boardReason?: string;
  rotationDecision?: RotationSelectionDecision | null;
}

export async function runPinGenerationForProduct(options: {
  productId?: number | null;
  selectionMode?: 'fair_rotation' | 'specific' | 'random';
  count?: 1 | 2 | 3 | 4 | 5;
  imageMode?: ImageSourceMode;
  referenceImageUrl?: string | null;
  cloudflareModel?: string;
  pollinationsModel?: string;
  customImagePrompt?: string | null;
  autoPublishIfEnabled?: boolean;
  forceAutoPublish?: boolean;
  triggerSource: 'manual' | 'scheduler';
}): Promise<GenerationBatchResult> {
  const settings = getAutomationSettings();
  const count = options.count ?? settings.pinsPerDay;
  const imageMode = options.imageMode ?? settings.preferredImageMode;
  const resolvedCloudflareModel = options.cloudflareModel ?? settings.cloudflareModel ?? '';
  const resolvedPollinationsModel = options.pollinationsModel ?? settings.pollinationsModel ?? '';
  const cleanCustomImagePrompt =
    typeof options.customImagePrompt === 'string'
      ? clampCustomImagePrompt(options.customImagePrompt) || null
      : null;

  let rotationDecision: RotationSelectionDecision | null = null;
  let product: EtsyProduct | null = null;

  if (options.selectionMode === 'random') {
    product = selectRandomActiveProduct();
  } else if (options.selectionMode === 'specific' && options.productId) {
    product = getProductById(options.productId);
  }

  if (!product) {
    const cycleState = getRotationCycleState();
    const recentRuns = listHistory(12).map((h) => ({
      productId: h.productId,
      productName: h.productName,
      createdAt: h.createdAt,
      eventType: h.eventType,
    }));
    rotationDecision = await selectNextPdfWithAiRotationGuard(
      settings.autoQualityCheck !== false ? tryGetGeminiClient() : null,
      {
        activeProducts: cycleState.activeProducts,
        usedInCycleIds: cycleState.usedInCycleIds,
        lastProductId: cycleState.lastRotatedProductId,
        customOrderIds: cycleState.rotationOrderIds,
        recentRuns,
      }
    );
    product = rotationDecision?.product ?? selectNextFairProduct();
  }

  if (!product) {
    throw new Error('No active digital PDF products available in the library. Add a product first.');
  }

  const existingSignatures = getExistingPinsForProduct(product.id);
  const existingHashSet = new Set(existingSignatures.map((s) => s.contentHash));
  const existingTitles = existingSignatures.map((s) => s.seoTitle);

  const pickedPages = pickRandomPagesForProduct(
    product,
    count,
    existingSignatures.map((s) => s.sourcePageLabel)
  );
  const pickedStyles = pickVariedStyles(count);

  const customRefUrl = options.referenceImageUrl?.trim() || null;
  const hasProductVisual = Boolean(customRefUrl || product.pdfPages.length > 0 || product.images.length > 0);
  if (imageMode === 'original_photo' && !hasProductVisual) {
    throw new Error(
      `Original Photo mode needs at least 1 photo or PDF page on "${product.name}" (or upload a Reference Image).`
    );
  }
  const allowedModes = extractAllowedStyleModes(cleanCustomImagePrompt, hasProductVisual);
  const targetPages = Array.from({ length: count }, (_, idx) => ({
    pageLabel: customRefUrl ? 'Custom Reference Image' : pickedPages[idx]?.pageLabel ?? null,
    sourceUrl: customRefUrl || (pickedPages[idx]?.sourceUrl ?? null),
  }));
  const pageStyleRecommendations =
    imageMode === 'original_photo'
      ? []
      : await recommendStylesForPdfPages({
          product,
          pages: targetPages,
          allowedModes,
          rotationOffset: existingSignatures.length,
          allowAiVision: settings.autoQualityCheck !== false,
        });
  const conceptPlans: ConceptGenerationPlan[] = targetPages.map((pg, idx) => ({
    pageLabel: pg.pageLabel,
    sourceUrl: pg.sourceUrl,
    style: pickedStyles[idx % pickedStyles.length],
    medium: resolvePresentationMedium(product, undefined, idx + 1),
    styleMode: pageStyleRecommendations[idx]?.styleMode ?? allowedModes[idx % allowedModes.length],
    styleFitReason: pageStyleRecommendations[idx]?.fitReason,
  }));

  let analysis = await (async () => {
    if (imageMode !== 'original_photo') {
      return analyzeProductAndCreateConcepts(
        product,
        count,
        existingSignatures,
        conceptPlans,
        cleanCustomImagePrompt,
        { allowFallback: imageMode !== 'gemini_ai' }
      );
    }

    // Original Photo mode: analyze the exact selected photo(s) with AI Vision without creating any new image
    const allExistingTitles = listAllExistingPinTitles(400);
    const chosenUrls = targetPages
      .map((p) => p.sourceUrl)
      .filter((u): u is string => Boolean(u));
    const uniqueSourceUrls = chosenUrls.length > 0 ? chosenUrls : product.images.slice(0, count);
    const photoResult = await analyzeProductPhotosAndDraftPins({
      images: uniqueSourceUrls,
      productName: product.name,
      etsyUrl: product.etsyUrl,
      notes: product.description,
      campaignMode: 'one_per_photo',
      photoOrderMode: 'ordered',
      existingTitles: allExistingTitles,
    });

    const accentPalette = ['#C84B78', '#3B6E5C', '#9E6240'];
    const bgPalette = ['#FAF3EE', '#F1F7F4', '#FAF6F0'];
    return {
      sellingPoints:
        photoResult.analysis.visualHighlights.length > 0
          ? photoResult.analysis.visualHighlights.slice(0, 4)
          : product.keywords.slice(0, 4),
      concepts: photoResult.drafts.slice(0, count).map((draft, idx) => ({
        conceptName: 'Original Photo Analysis',
        conceptAngle: `AI analyzed ${targetPages[idx]?.pageLabel || 'product photo'} and kept the exact original image`,
        visualPrompt: 'Original uploaded photo kept unmodified — no new image generated.',
        headlineOverlay: draft.headlineOverlay,
        subheadlineOverlay: photoResult.analysis.productSummary.slice(0, 110),
        seoTitle: draft.seoTitle,
        seoDescription: draft.seoDescription,
        keywords: draft.keywords,
        hashtags: draft.hashtags,
        accentHex: accentPalette[idx % accentPalette.length],
        bgTintHex: bgPalette[idx % bgPalette.length],
      })),
    };
  })();
  const batchId = `batch_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  let pinterestStatus = await getPinterestStatus(false);
  if (pinterestStatus.connected && (settings.boardSelectionMode === 'smart' || Boolean(product.boardId))) {
    try {
      pinterestStatus = await getPinterestStatus(true);
    } catch {
      // Keep non-board status if Pinterest boards endpoint is temporarily unavailable
    }
  }
  const resolvedBoard = await resolveBoardForAutomation({
    product,
    mode: settings.boardSelectionMode,
    defaultBoardId: pinterestStatus.selectedBoardId,
    defaultBoardName: pinterestStatus.selectedBoardName,
    boards: pinterestStatus.boards,
  });
  const createdPins: GeneratedPin[] = [];
  const warnings: string[] = [];
  let publishedCount = 0;

  if (rotationDecision) {
    addHistoryEntry({
      productId: product.id,
      productName: product.name,
      designConcept: rotationDecision.checkedWithAi ? 'AI PDF Rotation Check' : 'PDF Rotation Check',
      seoTitle: `Cycle ${rotationDecision.cyclePosition}/${rotationDecision.cycleTotal}${
        rotationDecision.cycleRepeated ? ' (Cycle Repeated)' : ''
      }`,
      eventType: 'generated',
      details: rotationDecision.reason,
    });
  }

  for (let i = 0; i < analysis.concepts.length; i++) {
    const concept = analysis.concepts[i];
    const plan = conceptPlans[i] ?? conceptPlans[0];
    const rawCandidate =
      stripPinNumberingSuffix(concept.seoTitle) ||
      concept.seoTitle ||
      stripPinNumberingSuffix(concept.headlineOverlay) ||
      concept.headlineOverlay ||
      `${product.name} · Printable PDF`;
    let candidateTitle = rawCandidate.replace(/\s+/g, ' ').trim().slice(0, 95);
    if (!candidateTitle || /^(?:null|undefined)$/i.test(candidateTitle)) {
      candidateTitle = `${product.name} Printable`.slice(0, 95);
    }
    let contentHash = normalizeContentHash(product.id, candidateTitle, concept.conceptName);

    // Duplicate & near-duplicate prevention without adding ugly "Pic 1" / "Photo 1" / "Page 1" suffixes
    const isNearDuplicateTitle = existingTitles.some((prev) => areTitlesNearDuplicate(prev, candidateTitle));
    if (existingHashSet.has(contentHash) || isNearDuplicateTitle) {
      const naturalTags = [
        stripPinNumberingSuffix(concept.conceptName),
        'Printable Layout',
        'Daily Focus Edition',
        'Calm Desk Guide',
        'Instant PDF Spread',
        'Organized Routine',
      ].filter((tag) => tag.length >= 4);

      const chosenTag =
        naturalTags.find(
          (tag) =>
            !candidateTitle.toLowerCase().includes(tag.toLowerCase()) &&
            !existingTitles.some((prev) => areTitlesNearDuplicate(prev, `${candidateTitle.slice(0, 70)} — ${tag}`))
        ) ?? naturalTags[i % naturalTags.length];

      if (chosenTag && !candidateTitle.toLowerCase().includes(chosenTag.toLowerCase())) {
        const prefix = candidateTitle.slice(0, 70).replace(/\s+\S*$/, '').trim() || candidateTitle.slice(0, 70).trim();
        candidateTitle = `${prefix} — ${chosenTag}`.slice(0, 95).trim();
      }
      contentHash = normalizeContentHash(product.id, candidateTitle, `${concept.conceptName}-${Date.now()}-${i}`);
    }
    existingHashSet.add(contentHash);
    existingTitles.push(candidateTitle);

    const imageOutcome = await generatePinImageWithQuality({
      product,
      concept: { ...concept, seoTitle: candidateTitle },
      sellingPoints: analysis.sellingPoints,
      mode: imageMode,
      conceptIndex: i + 1,
      sourceImageUrl: plan?.sourceUrl ?? null,
      visualStyle: plan?.style ?? null,
      cloudflareModel: resolvedCloudflareModel,
      pollinationsModel: resolvedPollinationsModel,
      customImagePrompt: cleanCustomImagePrompt,
      styleMode: plan?.styleMode,
      skipQualityCheck: settings.autoQualityCheck === false,
    });

    const resolvedStyleLabel = imageOutcome.fellBackToEditorial
      ? `${imageOutcome.styleNameUsed} (Editorial Fallback)`
      : imageOutcome.styleNameUsed;

    const insertResult = db
      .prepare(
        `INSERT INTO pins (
          product_id, product_name, etsy_url, concept_index, concept_name, concept_angle,
          visual_prompt, headline_overlay, subheadline_overlay, seo_title, seo_description,
          keywords_json, hashtags_json, content_hash, image_path, image_mode, source_page_label,
          style_name, status, board_id, board_name, generation_batch_id, selling_points_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        product.id,
        product.name,
        product.etsyUrl,
        i + 1,
        concept.conceptName,
        concept.conceptAngle,
        concept.visualPrompt,
        concept.headlineOverlay,
        concept.subheadlineOverlay,
        candidateTitle,
        concept.seoDescription,
        JSON.stringify(concept.keywords),
        JSON.stringify(concept.hashtags),
        contentHash,
        imageOutcome.imagePath,
        imageMode,
        plan?.pageLabel ?? null,
        resolvedStyleLabel,
        'pending_approval',
        resolvedBoard.boardId,
        resolvedBoard.boardName,
        batchId,
        JSON.stringify(analysis.sellingPoints)
      );

    const newPinId = Number(insertResult.lastInsertRowid);
    const savedPin = getPinById(newPinId);
    if (savedPin) {
      if (imageOutcome.fellBackToEditorial) {
        warnings.push(
          `Pin #${savedPin.id}: AI render failed visual inspection and was rebuilt cleanly using Editorial Composite.`
        );
      }

      const modeLabel =
        imageMode === 'original_photo'
          ? 'Original Photo (No AI Image)'
          : imageMode === 'gemini_ai'
          ? 'Gemini AI'
          : imageMode === 'cloudflare_ai'
          ? 'Cloudflare AI + Product'
          : imageMode === 'pollinations_ai'
          ? 'Pollinations AI + Product'
          : 'Editorial Composite';
      const qaNote = imageOutcome.qualityReport
        ? `QA ${imageOutcome.qualityReport.score}/10`
        : null;
      const mediumLabel =
        imageMode === 'original_photo'
          ? 'Exact Original Photo'
          : plan?.medium === 'paper'
          ? 'Printed Paper'
          : 'Tablet Mockup';
      const metaParts = [
        modeLabel,
        mediumLabel,
        plan?.pageLabel,
        resolvedStyleLabel,
        qaNote,
        resolvedBoard.boardName ? `Board: ${resolvedBoard.boardName}` : null,
      ]
        .filter(Boolean)
        .join(' · ');

      addHistoryEntry({
        pinId: savedPin.id,
        productId: product.id,
        productName: product.name,
        designConcept: savedPin.conceptName,
        seoTitle: savedPin.seoTitle,
        eventType: 'generated',
        details: `Generated 1000x1500 pin (${metaParts}; ${resolvedBoard.reason}) via ${options.triggerSource}`,
      });

      const shouldAutoPublish =
        Boolean(options.forceAutoPublish) ||
        (Boolean(options.autoPublishIfEnabled) &&
          settings.publishingMode === 'auto' &&
          settings.autoPublishConfirmed);

      if (shouldAutoPublish) {
        const targetBoardId = savedPin.boardId || pinterestStatus.selectedBoardId;
        if (pinterestStatus.connected && targetBoardId) {
          let pinToPublish = savedPin;
          if (settings.autoQualityCheck !== false && !imageOutcome.qualityReport?.approved) {
            const qaCheck = await ensurePinPassesQualityCheck(savedPin);
            pinToPublish = qaCheck.pin;
            if (qaCheck.regenerated) {
              warnings.push(`Pin #${savedPin.id} was auto-regenerated by AI Quality Guard before publishing.`);
            }
          }
          const pubResult = await publishPinToPinterest(
            pinToPublish,
            pinToPublish.boardId ?? pinterestStatus.selectedBoardId,
            pinToPublish.boardName ?? pinterestStatus.selectedBoardName
          );
          if (pubResult.success) {
            publishedCount += 1;
            if (pubResult.titleWarning) {
              warnings.push(`Pin #${savedPin.id}: ${pubResult.titleWarning}`);
            }
          } else if (pubResult.error) {
            warnings.push(`Pin #${savedPin.id} saved, but auto-publish failed: ${pubResult.error}`);
          }
        } else {
          warnings.push(
            `Pin #${savedPin.id} held in Awaiting Approval because Pinterest account or board is not connected.`
          );
        }
      }

      const refreshedPin = getPinById(newPinId);
      if (refreshedPin) {
        createdPins.push(refreshedPin);
      }
    }
  }

  if (createdPins.length > 0) {
    markProductPromoted(product.id);
    recordPdfRotationAdvance(product.id);
  }

  return {
    product: getProductById(product.id) ?? product,
    sellingPoints: analysis.sellingPoints,
    pins: createdPins,
    publishedCount,
    warnings,
    boardName: resolvedBoard.boardName,
    boardReason: resolvedBoard.reason,
    rotationDecision,
  };
}

const SCHEDULER_LOCK_TIMEOUT_MS = 6 * 60_000;
let schedulerStartedAt: number | null = null;

function isSchedulerLocked(): boolean {
  return schedulerStartedAt !== null && Date.now() - schedulerStartedAt < SCHEDULER_LOCK_TIMEOUT_MS;
}

export async function runDailyAutomationCycle(
  triggerSource: 'manual' | 'scheduler',
  slotInfo?: { slotIndex: number; slotTimePkt: string; totalSlots: number }
): Promise<{
  ran: boolean;
  summary: string;
  result?: GenerationBatchResult;
}> {
  if (isSchedulerLocked()) {
    return { ran: false, summary: 'Scheduled batch is already running.' };
  }

  schedulerStartedAt = Date.now();
  try {
    const settings = getAutomationSettings();
    const resolvedTz = resolveIanaTimeZone(settings.timezoneLabel);
    const tzShort = getTimeZoneShortLabel(resolvedTz);
    const todayStr = getNowPartsInZone(resolvedTz).dateStr;
    const isSpreadSlot = Boolean(slotInfo);

    const result = await runPinGenerationForProduct({
      productId: settings.scheduledProductId ?? null,
      selectionMode: settings.scheduledProductId ? 'specific' : 'fair_rotation',
      count: isSpreadSlot ? 1 : settings.pinsPerDay,
      imageMode: settings.preferredImageMode,
      cloudflareModel: settings.cloudflareModel,
      pollinationsModel: settings.pollinationsModel,
      customImagePrompt: settings.customImagePrompt || settings.generatorCustomImagePrompt || null,
      autoPublishIfEnabled: true,
      triggerSource,
    });

    const isScheduledTrigger = triggerSource === 'scheduler';
    const isSingleDateDone =
      isScheduledTrigger &&
      !slotInfo &&
      settings.scheduleDateMode === 'single_date' &&
      Boolean(settings.scheduledDate) &&
      settings.scheduledDate === todayStr;

    const boardSuffix = result.boardName ? ` → Board: "${result.boardName}"` : '';
    const pinTitles = result.pins.map((p) => p.seoTitle.trim()).filter(Boolean);
    const titlesSnippet =
      pinTitles.length > 0 ? ` · Titles: ${pinTitles.map((t) => `"${t}"`).join(' | ')}` : '';
    const warningsSnippet =
      result.warnings.length > 0 ? ` · Note: ${result.warnings[0]}` : '';
    const baseSummary = slotInfo
      ? `Time ${slotInfo.slotIndex + 1}/${slotInfo.totalSlots} (${slotInfo.slotTimePkt} ${tzShort}): Generated 1 pin for "${result.product.name}" (${
          result.publishedCount > 0 ? 'published via schedule' : 'awaiting approval'
        }${boardSuffix})${titlesSnippet}.${warningsSnippet}`
      : `Generated ${result.pins.length} pins for "${result.product.name}" (${
          result.publishedCount > 0
            ? `${result.publishedCount} published via ${isScheduledTrigger ? 'schedule' : 'manual batch'}`
            : 'awaiting approval'
        }${boardSuffix})${titlesSnippet}.${warningsSnippet}`;
    const summary = isSingleDateDone
      ? `${baseSummary} (One-time scheduled date ${settings.scheduledDate} completed — scheduler paused.)`
      : baseSummary;

    if (isScheduledTrigger && slotInfo) {
      recordScheduleSlotCompletion(slotInfo.slotIndex, settings.pinsPerDay, summary);
    } else {
      const nextEnabled = isSingleDateDone ? false : settings.enabled;
      const effectiveLastRunDate = isScheduledTrigger ? todayStr : settings.lastRunDate;
      const nextAt = computeNextScheduledAtForSettings({
        enabled: nextEnabled,
        scheduleTimingMode: settings.scheduleTimingMode ?? 'single_batch',
        scheduledDate: settings.scheduledDate,
        scheduleDateMode: settings.scheduleDateMode,
        runTimePkt: settings.runTimeUtc,
        runTimesPkt: settings.runTimesPkt ?? ['11:00', '16:00', '21:00', '13:30', '18:30'],
        pinsPerDay: settings.pinsPerDay,
        lastRunDate: effectiveLastRunDate,
        todayCompletedSlots: settings.todayCompletedSlots ?? [],
        timeZone: resolvedTz,
      });

      db.prepare(
        `UPDATE automation_settings
         SET enabled = ?,
             last_run_at = datetime('now'),
             last_run_date = ?,
             last_run_summary = ?,
             next_scheduled_at = ?
         WHERE id = 1`
      ).run(nextEnabled ? 1 : 0, effectiveLastRunDate, summary, nextAt);
    }

    addHistoryEntry({
      productId: result.product.id,
      productName: result.product.name,
      designConcept: slotInfo
        ? `Scheduled Slot ${slotInfo.slotIndex + 1}/${slotInfo.totalSlots}`
        : `${result.pins.length} Daily Pins`,
      seoTitle: pinTitles.join(' · ') || summary,
      eventType: 'scheduler_run',
      details: `${isScheduledTrigger ? 'Scheduled daily run' : 'Manual batch run'}: ${summary}`,
    });

    return { ran: true, summary, result };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Daily scheduled batch failed.';
    db.prepare(
      `UPDATE automation_settings
       SET last_run_at = datetime('now'),
           last_run_summary = ?
       WHERE id = 1`
    ).run(`Error: ${errMsg}`);
    return { ran: false, summary: errMsg };
  } finally {
    schedulerStartedAt = null;
  }
}

type ScheduleDueEvaluation =
  | { due: false; reason: string }
  | { due: true; slotInfo?: { slotIndex: number; slotTimePkt: string; totalSlots: number }; tzShort: string };

function evaluateScheduleDue(): ScheduleDueEvaluation {
  const settings = getAutomationSettings();
  if (!settings.enabled) {
    return { due: false, reason: 'Daily schedule is paused.' };
  }

  const resolvedTz = resolveIanaTimeZone(settings.timezoneLabel);
  const now = new Date();
  const tzShort = getTimeZoneShortLabel(resolvedTz, now);
  const zoneNow = getNowPartsInZone(resolvedTz, now);

  if (settings.scheduledDate && zoneNow.dateStr < settings.scheduledDate) {
    return { due: false, reason: `Waiting until scheduled date ${settings.scheduledDate} (${tzShort}).` };
  }

  if (
    settings.scheduledDate &&
    settings.scheduleDateMode === 'single_date' &&
    zoneNow.dateStr > settings.scheduledDate
  ) {
    db.prepare(`UPDATE automation_settings SET enabled = 0, next_scheduled_at = NULL WHERE id = 1`).run();
    return {
      due: false,
      reason: `One-time scheduled date (${settings.scheduledDate}) passed — scheduler paused.`,
    };
  }

  if (settings.scheduleTimingMode === 'spread_times') {
    const activeSlots = (settings.runTimesPkt ?? ['11:00', '16:00', '21:00', '13:30', '18:30'])
      .slice(0, settings.pinsPerDay)
      .map((timeStr, idx) => {
        const [hStr, mStr] = timeStr.split(':');
        const h = Number(hStr);
        const m = Number(mStr);
        return {
          idx,
          timeStr,
          minutes: Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : -1,
        };
      })
      .filter((s) => s.minutes >= 0)
      .sort((a, b) => a.minutes - b.minutes || a.idx - b.idx);

    const completedSet = new Set(settings.todayCompletedSlots ?? []);
    if (completedSet.size >= settings.pinsPerDay || settings.lastRunDate === zoneNow.dateStr) {
      return { due: false, reason: 'All scheduled time slots for today have already run.' };
    }

    const dueSlot = activeSlots.find((s) => !completedSet.has(s.idx) && s.minutes <= zoneNow.totalMinutes);
    if (!dueSlot) {
      const nextSlot = activeSlots.find((s) => !completedSet.has(s.idx) && s.minutes > zoneNow.totalMinutes);
      return {
        due: false,
        reason: nextSlot
          ? `Waiting until ${nextSlot.timeStr} ${tzShort} (Pin ${nextSlot.idx + 1}/${settings.pinsPerDay}).`
          : 'All scheduled time slots for today have completed.',
      };
    }

    return {
      due: true,
      tzShort,
      slotInfo: {
        slotIndex: dueSlot.idx,
        slotTimePkt: dueSlot.timeStr,
        totalSlots: settings.pinsPerDay,
      },
    };
  }

  if (settings.lastRunDate === zoneNow.dateStr) {
    return { due: false, reason: 'Today’s scheduled batch has already run.' };
  }

  const [targetHourStr, targetMinStr] = settings.runTimeUtc.split(':');
  const targetHour = Number(targetHourStr);
  const targetMin = Number(targetMinStr);
  if (!Number.isFinite(targetHour) || !Number.isFinite(targetMin)) {
    return { due: false, reason: 'Invalid scheduled time.' };
  }

  if (zoneNow.totalMinutes < targetHour * 60 + targetMin) {
    return { due: false, reason: `Waiting until ${settings.runTimeUtc} ${tzShort}.` };
  }

  return { due: true, tzShort };
}

let photoPinSweepRunning = false;

export async function publishScheduledPhotoPinById(
  id: number,
  overrideBoardId?: string | null,
  overrideBoardName?: string | null
): Promise<PublishPinResult> {
  const photoPin = getScheduledPhotoPinById(id);
  if (!photoPin) {
    return { success: false, error: 'Scheduled photo pin not found.' };
  }
  return publishScheduledPhotoPinToPinterest(photoPin, overrideBoardId, overrideBoardName);
}

export async function checkAndRunDuePhotoPins(): Promise<{
  checked: number;
  published: number;
  failed: number;
  summaries: string[];
}> {
  if (photoPinSweepRunning) {
    return { checked: 0, published: 0, failed: 0, summaries: [] };
  }
  const dueList = listDueScheduledPhotoPins(new Date().toISOString());
  if (dueList.length === 0) {
    return { checked: 0, published: 0, failed: 0, summaries: [] };
  }

  photoPinSweepRunning = true;
  let published = 0;
  let failed = 0;
  const summaries: string[] = [];

  try {
    for (const item of dueList) {
      if (!claimScheduledPhotoPinForPublishing(item.id)) {
        continue;
      }
      const res = await publishScheduledPhotoPinToPinterest(item);
      if (res.success) {
        published += 1;
        summaries.push(`Published scheduled photo pin "${item.seoTitle}" (${item.scheduledDate} ${item.scheduledTime})`);
      } else {
        failed += 1;
        summaries.push(`Failed photo pin "${item.seoTitle}": ${res.error || 'Unknown error'}`);
      }
    }
    return { checked: dueList.length, published, failed, summaries };
  } finally {
    photoPinSweepRunning = false;
  }
}

let photoRotationSweepRunning = false;

export async function runPhotoRotationCampaignById(
  campaignId: number,
  triggerSource: 'manual' | 'scheduler'
): Promise<{
  success: boolean;
  summary: string;
  pinId?: number;
  published?: boolean;
  error?: string;
}> {
  const campaign = getPhotoRotationCampaignById(campaignId);
  if (!campaign) {
    return { success: false, summary: 'Photo rotation campaign not found.', error: 'Photo rotation campaign not found.' };
  }
  if (campaign.images.length === 0) {
    const err = 'This rotation campaign has no uploaded product photos.';
    return { success: false, summary: err, error: err };
  }

  try {
    const pick = pickNextPhotoIndexForRotation(campaign);
    const chosenPhotoRaw = campaign.images[pick.chosenIndex];
    const cleanChosenUrl = chosenPhotoRaw.startsWith('/media/')
      ? chosenPhotoRaw.split('?')[0]
      : chosenPhotoRaw;
    const cleanAllUrls = campaign.images.map((u) => (u.startsWith('/media/') ? u.split('?')[0] : u));

    const resolvedTz = resolveIanaTimeZone(campaign.timezoneLabel);
    const todayInTz = getNowPartsInZone(resolvedTz).dateStr;

    const pinterestStatus = await getPinterestStatus(campaign.boardMatchingMode === 'auto_match');
    const aiResult = await analyzeProductPhotosAndDraftPins({
      images: [cleanChosenUrl],
      productName: campaign.productName || undefined,
      etsyUrl: campaign.etsyUrl || undefined,
      notes: campaign.notes || undefined,
      campaignMode: 'single_pin',
      photoOrderMode: 'ordered',
      primaryImageIndex: 0,
      availableBoards: pinterestStatus.boards,
      boardMatchingMode: campaign.boardMatchingMode,
      existingTitles: listAllExistingPinTitles(400),
    });

    const draft = aiResult.drafts[0];
    const pinBoardId =
      campaign.boardMatchingMode === 'auto_match'
        ? draft.recommendedBoardId || campaign.boardId || pinterestStatus.selectedBoardId || null
        : campaign.boardId || pinterestStatus.selectedBoardId || null;
    const pinBoardName =
      campaign.boardMatchingMode === 'auto_match'
        ? draft.recommendedBoardName || campaign.boardName || pinterestStatus.selectedBoardName || null
        : campaign.boardName ||
          pinterestStatus.boards.find((b) => b.id === pinBoardId)?.name ||
          (pinBoardId === pinterestStatus.selectedBoardId ? pinterestStatus.selectedBoardName : null);

    const pinImagePath = await preparePhotoPinAsset1000x1500({
      sourceImageUrl: cleanChosenUrl,
      framingMode: campaign.framingMode,
      headlineOverlay: draft.headlineOverlay,
      productName: aiResult.analysis.detectedProductName || campaign.productName,
    });

    const savedPin = createScheduledPhotoPin({
      campaignId: `rotation_${campaign.id}_cycle_${pick.nextCycleNumber}`,
      linkedProductId: campaign.linkedProductId ?? null,
      productName: aiResult.analysis.detectedProductName || campaign.productName || 'Featured Product',
      productSummary: aiResult.analysis.productSummary,
      targetAudience: aiResult.analysis.targetAudience,
      etsyUrl: campaign.etsyUrl,
      sourceImages: cleanAllUrls,
      primaryImageUrl: cleanChosenUrl,
      pinImagePath,
      framingMode: campaign.framingMode,
      headlineOverlay: draft.headlineOverlay,
      seoTitle: draft.seoTitle,
      seoDescription: draft.seoDescription,
      keywords: draft.keywords,
      hashtags: draft.hashtags,
      boardId: pinBoardId,
      boardName: pinBoardName,
      scheduledDate: todayInTz,
      scheduledTime: campaign.dailyTime,
      timezoneLabel: resolvedTz,
      status: 'draft',
    });

    let published = false;
    let publishNote = 'saved as draft';

    if (campaign.autoPublish) {
      if (pinterestStatus.connected && pinBoardId) {
        const pubRes = await publishScheduledPhotoPinToPinterest(savedPin, pinBoardId, pinBoardName);
        if (pubRes.success) {
          published = true;
          publishNote = `published to board "${pinBoardName || 'Pinterest'}"${
            pubRes.titleWarning ? ` (title note: ${pubRes.titleWarning})` : ''
          }`;
        } else {
          publishNote = `auto-publish failed: ${pubRes.error || 'Unknown error'}`;
        }
      } else {
        publishNote = 'saved as draft (connect Pinterest & select a board for auto-publish)';
      }
    }

    const cycleNote = pick.cycleReset
      ? `Cycle #${pick.nextCycleNumber} restarted`
      : `Cycle #${pick.nextCycleNumber}`;
    const summary = `${cycleNote} · Photo ${pick.chosenIndex + 1}/${campaign.images.length} ("${draft.seoTitle}") — ${publishNote}.`;

    recordPhotoRotationRun({
      id: campaign.id,
      chosenIndex: pick.chosenIndex,
      nextUsedIndices: pick.nextUsedIndices,
      nextCycleNumber: pick.nextCycleNumber,
      runDate: triggerSource === 'scheduler' ? todayInTz : null,
      summary,
    });

    addHistoryEntry({
      productId: campaign.linkedProductId,
      productName: aiResult.analysis.detectedProductName || campaign.productName || 'Photo Rotation',
      designConcept: `Daily Photo Rotation (${pick.chosenIndex + 1}/${campaign.images.length})`,
      seoTitle: draft.seoTitle,
      eventType: 'scheduler_run',
      details: `${triggerSource === 'scheduler' ? 'Automatic daily photo rotation' : 'Manual photo rotation run'}: ${summary}`,
    });

    return { success: true, summary, pinId: savedPin.id, published };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Photo rotation failed.';
    const resolvedTz = resolveIanaTimeZone(campaign.timezoneLabel);
    const todayInTz = getNowPartsInZone(resolvedTz).dateStr;
    if (triggerSource === 'scheduler') {
      db.prepare(
        `UPDATE photo_rotation_campaigns
         SET last_run_at = datetime('now'),
             last_run_date = ?,
             last_run_summary = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(todayInTz, `Error: ${errMsg}`, campaign.id);
    } else {
      db.prepare(
        `UPDATE photo_rotation_campaigns
         SET last_run_at = datetime('now'),
             last_run_summary = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(`Error: ${errMsg}`, campaign.id);
    }
    return { success: false, summary: errMsg, error: errMsg };
  }
}

export async function checkAndRunDuePhotoRotations(): Promise<{
  checked: number;
  ranCount: number;
  summaries: string[];
}> {
  if (photoRotationSweepRunning) {
    return { checked: 0, ranCount: 0, summaries: [] };
  }
  const dueCampaigns = listDuePhotoRotationCampaigns(new Date());
  if (dueCampaigns.length === 0) {
    return { checked: 0, ranCount: 0, summaries: [] };
  }

  photoRotationSweepRunning = true;
  let ranCount = 0;
  const summaries: string[] = [];

  try {
    for (const campaign of dueCampaigns) {
      const outcome = await runPhotoRotationCampaignById(campaign.id, 'scheduler');
      if (outcome.success) {
        ranCount += 1;
      }
      summaries.push(`Rotation "${campaign.productName || `#${campaign.id}`}": ${outcome.summary}`);
    }
    return { checked: dueCampaigns.length, ranCount, summaries };
  } finally {
    photoRotationSweepRunning = false;
  }
}

export async function checkAndRunDueSchedule(): Promise<{
  ran: boolean;
  reason: string;
  summary?: string;
}> {
  const photoOutcome = await checkAndRunDuePhotoPins().catch((err) => {
    console.error('Due photo pins scheduler error:', err);
    return { checked: 0, published: 0, failed: 0, summaries: [] as string[] };
  });

  const rotationOutcome = await checkAndRunDuePhotoRotations().catch((err) => {
    console.error('Due photo rotations scheduler error:', err);
    return { checked: 0, ranCount: 0, summaries: [] as string[] };
  });

  const backgroundSummaries = [...photoOutcome.summaries, ...rotationOutcome.summaries];
  const anyBackgroundRan = photoOutcome.published > 0 || rotationOutcome.ranCount > 0;

  if (isSchedulerLocked()) {
    return {
      ran: anyBackgroundRan,
      reason: anyBackgroundRan ? backgroundSummaries.join('; ') : 'Scheduled batch is already running.',
      summary: backgroundSummaries.join('; ') || undefined,
    };
  }
  const check = evaluateScheduleDue();
  if (!check.due) {
    if (backgroundSummaries.length > 0) {
      return {
        ran: anyBackgroundRan,
        reason: backgroundSummaries.join('; '),
        summary: backgroundSummaries.join('; '),
      };
    }
    return { ran: false, reason: check.reason };
  }

  const outcome = await runDailyAutomationCycle('scheduler', check.slotInfo);
  const combinedSummaries = [...backgroundSummaries, outcome.summary].filter(Boolean);
  return {
    ran: outcome.ran || anyBackgroundRan,
    reason: outcome.ran
      ? check.slotInfo
        ? `Executed scheduled slot ${check.slotInfo.slotIndex + 1}/${check.slotInfo.totalSlots} (${check.slotInfo.slotTimePkt} ${check.tzShort}).`
        : 'Executed scheduled daily batch.'
      : combinedSummaries.join(' · ') || outcome.summary,
    summary: combinedSummaries.join(' · ') || outcome.summary,
  };
}

export function triggerDueScheduleTick(): {
  triggered: boolean;
  running: boolean;
  reason: string;
} {
  const duePhotos = listDueScheduledPhotoPins(new Date().toISOString());
  const hasDuePhotos = duePhotos.length > 0 && !photoPinSweepRunning;
  const dueRotations = listDuePhotoRotationCampaigns(new Date());
  const hasDueRotations = dueRotations.length > 0 && !photoRotationSweepRunning;

  if (isSchedulerLocked() && !hasDuePhotos && !hasDueRotations) {
    return { triggered: false, running: true, reason: 'Scheduled batch is already running.' };
  }

  const check = evaluateScheduleDue();
  if (!check.due && !hasDuePhotos && !hasDueRotations) {
    return { triggered: false, running: false, reason: check.reason };
  }

  void checkAndRunDueSchedule().catch((err) => {
    console.error('Background cron tick scheduler error:', err);
  });

  const parts: string[] = [];
  if (hasDuePhotos) {
    parts.push(`Publishing ${duePhotos.length} due scheduled photo ${duePhotos.length === 1 ? 'pin' : 'pins'} in background`);
  }
  if (hasDueRotations) {
    parts.push(
      `Running ${dueRotations.length} daily photo rotation ${dueRotations.length === 1 ? 'campaign' : 'campaigns'} in background`
    );
  }
  if (check.due) {
    parts.push(
      check.slotInfo
        ? `Started scheduled slot ${check.slotInfo.slotIndex + 1}/${check.slotInfo.totalSlots} (${check.slotInfo.slotTimePkt} ${check.tzShort}) in background`
        : 'Started scheduled daily batch in background'
    );
  }

  return {
    triggered: true,
    running: true,
    reason: `${parts.join('; ')}.`,
  };
}

let schedulerInterval: ReturnType<typeof setInterval> | null = null;

export function startDailyScheduler(): void {
  if (schedulerInterval) return;

  // Check shortly after server startup / wake-up from sleep
  setTimeout(() => {
    checkAndRunDueSchedule().catch((err) => console.error('Startup scheduler check error:', err));
  }, 2000);

  schedulerInterval = setInterval(() => {
    checkAndRunDueSchedule().catch((err) => console.error('Scheduler check error:', err));
  }, 25_000);
}
