import crypto from 'node:crypto';
import type { EtsyProduct, GeneratedPin, ImageSourceMode } from '../src/types.ts';
import {
  addHistoryEntry,
  computeNextScheduledAt,
  db,
  getAutomationSettings,
  getExistingPinsForProduct,
  getPinById,
  getPktNowParts,
  getProductById,
  markProductPromoted,
  normalizeContentHash,
  selectNextFairProduct,
  selectRandomActiveProduct,
} from './db.ts';
import {
  analyzeProductAndCreateConcepts,
  generatePinImage1000x1500,
  type ConceptGenerationPlan,
} from './gemini.ts';
import { pickRandomPagesForProduct, pickVariedStyles } from './pinStyles.ts';
import { getPinterestStatus, publishPinToPinterest } from './pinterest.ts';
import { resolveBoardForAutomation } from './boardSelector.ts';

export interface GenerationBatchResult {
  product: EtsyProduct;
  sellingPoints: string[];
  pins: GeneratedPin[];
  publishedCount: number;
  warnings: string[];
  boardName?: string | null;
  boardReason?: string;
}

export async function runPinGenerationForProduct(options: {
  productId?: number | null;
  selectionMode?: 'fair_rotation' | 'specific' | 'random';
  count?: 2 | 3;
  imageMode?: ImageSourceMode;
  referenceImageUrl?: string | null;
  cloudflareModel?: string;
  pollinationsModel?: string;
  autoPublishIfEnabled?: boolean;
  forceAutoPublish?: boolean;
  triggerSource: 'manual' | 'scheduler';
}): Promise<GenerationBatchResult> {
  const settings = getAutomationSettings();
  const count = options.count ?? settings.pinsPerDay;
  const imageMode = options.imageMode ?? settings.preferredImageMode;
  const resolvedCloudflareModel = options.cloudflareModel ?? settings.cloudflareModel ?? '';
  const resolvedPollinationsModel = options.pollinationsModel ?? settings.pollinationsModel ?? '';

  const product =
    options.selectionMode === 'random'
      ? selectRandomActiveProduct()
      : options.productId
      ? getProductById(options.productId)
      : selectNextFairProduct();

  if (!product) {
    throw new Error('No active digital PDF products available in the library. Add a product first.');
  }

  const existingSignatures = getExistingPinsForProduct(product.id);
  const existingHashSet = new Set(existingSignatures.map((s) => s.contentHash));

  const pickedPages = pickRandomPagesForProduct(
    product,
    count,
    existingSignatures.map((s) => s.sourcePageLabel)
  );
  const pickedStyles = pickVariedStyles(count);

  const customRefUrl = options.referenceImageUrl?.trim() || null;
  const conceptPlans: ConceptGenerationPlan[] = Array.from({ length: count }, (_, idx) => ({
    pageLabel: customRefUrl ? 'Custom Reference Image' : pickedPages[idx]?.pageLabel ?? null,
    sourceUrl: customRefUrl || (pickedPages[idx]?.sourceUrl ?? null),
    style: pickedStyles[idx % pickedStyles.length],
  }));

  const analysis = await analyzeProductAndCreateConcepts(product, count, existingSignatures, conceptPlans);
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

  for (let i = 0; i < analysis.concepts.length; i++) {
    const concept = analysis.concepts[i];
    const plan = conceptPlans[i] ?? conceptPlans[0];
    let candidateTitle = concept.seoTitle;
    let contentHash = normalizeContentHash(product.id, candidateTitle, concept.conceptName);

    // Duplicate prevention safeguard
    if (existingHashSet.has(contentHash)) {
      candidateTitle = `${candidateTitle.slice(0, 82)} (${concept.conceptName.slice(0, 12)})`.slice(0, 100);
      contentHash = normalizeContentHash(product.id, candidateTitle, `${concept.conceptName}-${Date.now()}`);
    }
    existingHashSet.add(contentHash);

    const imagePath = await generatePinImage1000x1500({
      product,
      concept: { ...concept, seoTitle: candidateTitle },
      sellingPoints: analysis.sellingPoints,
      mode: imageMode,
      conceptIndex: i + 1,
      sourceImageUrl: plan?.sourceUrl ?? null,
      visualStyle: plan?.style ?? null,
      cloudflareModel: resolvedCloudflareModel,
      pollinationsModel: resolvedPollinationsModel,
    });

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
        imagePath,
        imageMode,
        plan?.pageLabel ?? null,
        plan?.style.name ?? null,
        'pending_approval',
        resolvedBoard.boardId,
        resolvedBoard.boardName,
        batchId,
        JSON.stringify(analysis.sellingPoints)
      );

    const newPinId = Number(insertResult.lastInsertRowid);
    const savedPin = getPinById(newPinId);
    if (savedPin) {
      const modeLabel =
        imageMode === 'gemini_ai'
          ? 'Gemini AI'
          : imageMode === 'cloudflare_ai'
          ? 'Cloudflare AI + Product'
          : imageMode === 'pollinations_ai'
          ? 'Pollinations AI + Product'
          : 'Editorial Composite';
      const metaParts = [modeLabel, plan?.pageLabel, plan?.style.name, resolvedBoard.boardName ? `Board: ${resolvedBoard.boardName}` : null]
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
          const pubResult = await publishPinToPinterest(
            savedPin,
            savedPin.boardId ?? pinterestStatus.selectedBoardId,
            savedPin.boardName ?? pinterestStatus.selectedBoardName
          );
          if (pubResult.success) {
            publishedCount += 1;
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
  }

  return {
    product: getProductById(product.id) ?? product,
    sellingPoints: analysis.sellingPoints,
    pins: createdPins,
    publishedCount,
    warnings,
    boardName: resolvedBoard.boardName,
    boardReason: resolvedBoard.reason,
  };
}

let schedulerRunning = false;

export async function runDailyAutomationCycle(triggerSource: 'manual' | 'scheduler'): Promise<{
  ran: boolean;
  summary: string;
  result?: GenerationBatchResult;
}> {
  if (schedulerRunning) {
    return { ran: false, summary: 'Scheduled batch is already running.' };
  }

  schedulerRunning = true;
  try {
    const settings = getAutomationSettings();
    const todayStr = getPktNowParts().dateStr;

    const result = await runPinGenerationForProduct({
      productId: null, // Strictly fair rotation
      count: settings.pinsPerDay,
      imageMode: settings.preferredImageMode,
      cloudflareModel: settings.cloudflareModel,
      pollinationsModel: settings.pollinationsModel,
      autoPublishIfEnabled: true,
      triggerSource,
    });

    const boardSuffix = result.boardName ? ` → Board: "${result.boardName}"` : '';
    const summary = `Generated ${result.pins.length} pins for "${result.product.name}" (${
      result.publishedCount > 0
        ? `${result.publishedCount} published via schedule`
        : 'awaiting approval'
    }${boardSuffix}).`;

    const nextAt = computeNextScheduledAt(settings.runTimeUtc, todayStr, settings.enabled);

    db.prepare(
      `UPDATE automation_settings
       SET last_run_at = datetime('now'),
           last_run_date = ?,
           last_run_summary = ?,
           next_scheduled_at = ?
       WHERE id = 1`
    ).run(todayStr, summary, nextAt);

    addHistoryEntry({
      productId: result.product.id,
      productName: result.product.name,
      designConcept: `${result.pins.length} Daily Pins`,
      seoTitle: summary,
      eventType: 'scheduler_run',
      details: `${triggerSource === 'scheduler' ? 'Scheduled daily run' : 'Manual batch run'}: ${summary}`,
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
    schedulerRunning = false;
  }
}

export async function checkAndRunDueSchedule(): Promise<{
  ran: boolean;
  reason: string;
  summary?: string;
}> {
  const settings = getAutomationSettings();
  if (!settings.enabled) {
    return { ran: false, reason: 'Daily schedule is paused.' };
  }

  const now = new Date();
  const pktNow = getPktNowParts(now);
  if (settings.lastRunDate === pktNow.dateStr) {
    return { ran: false, reason: 'Today’s scheduled batch has already run.' };
  }

  const [targetHourStr, targetMinStr] = settings.runTimeUtc.split(':');
  const targetHour = Number(targetHourStr);
  const targetMin = Number(targetMinStr);
  if (!Number.isFinite(targetHour) || !Number.isFinite(targetMin)) {
    return { ran: false, reason: 'Invalid scheduled time.' };
  }

  const currentMinutes = pktNow.totalMinutes;
  const targetMinutes = targetHour * 60 + targetMin;

  if (currentMinutes < targetMinutes) {
    return { ran: false, reason: `Waiting until ${settings.runTimeUtc} PKT.` };
  }

  const outcome = await runDailyAutomationCycle('scheduler');
  return {
    ran: outcome.ran,
    reason: outcome.ran ? 'Executed scheduled daily batch.' : outcome.summary,
    summary: outcome.summary,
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
  }, 60_000);
}
