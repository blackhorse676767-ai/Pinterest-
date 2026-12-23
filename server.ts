import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { createServer as createViteServer } from 'vite';
import {
  addHistoryEntry,
  createPhotoRotationCampaign,
  createScheduledPhotoPin,
  db,
  deletePhotoRotationCampaign,
  deleteScheduledPhotoPin,
  getAutomationSettings,
  getDashboardSummary,
  getPhotoRotationCampaignById,
  getPinById,
  getProductById,
  getRotationQueue,
  getScheduledPhotoPinById,
  listAllExistingPinTitles,
  listHistory,
  listPhotoRotationCampaigns,
  listPins,
  listProducts,
  listScheduledPhotoPins,
  PINS_DIR,
  resetPdfRotationCycle,
  resetPhotoRotationCampaignCycle,
  setPdfRotationPlan,
  updateAutomationSettings,
  updatePhotoRotationCampaign,
  updateScheduledPhotoPin,
  UPLOADS_DIR,
} from './server/db.ts';
import { getNowPartsInZone, resolveIanaTimeZone } from './src/timezones.ts';
import {
  analyzeProductPhotosAndDraftPins,
  MAX_PHOTO_PIN_UPLOADS,
  preparePhotoPinAsset1000x1500,
} from './server/photoPinAnalyzer.ts';
import { generatePinImageWithQuality, recommendStylesForPdfPages, tryGetGeminiClient } from './server/gemini.ts';
import {
  extractAllowedStyleModes,
  inferStyleModeFromStyleName,
  pickRandomPagesForProduct,
  pickVariedStyles,
  promptAllowsHumanHands,
} from './server/pinStyles.ts';
import { clampCustomImagePrompt, UNIVERSAL_PLANNER_IMAGE_PROMPT } from './src/promptLimits.ts';
import { formatReadableAiError } from './server/geminiRetry.ts';
import { inspectPinImageQuality, readPinFileBuffer } from './server/pinQualityCheck.ts';
import {
  createPinterestAuthUrl,
  createPinterestBoard,
  disconnectPinterest,
  exchangePinterestCode,
  fetchPinterestBoards,
  getPinterestStatus,
  publishPinToPinterest,
  selectDefaultPinterestBoard,
  verifyAndRepairPublishedPinTitle,
} from './server/pinterest.ts';
import {
  checkAndRunDuePhotoPins,
  checkAndRunDuePhotoRotations,
  checkAndRunDueSchedule,
  ensurePinPassesQualityCheck,
  publishScheduledPhotoPinById,
  runDailyAutomationCycle,
  runPhotoRotationCampaignById,
  runPinGenerationForProduct,
  startDailyScheduler,
  triggerDueScheduleTick,
} from './server/automation.ts';
import {
  claimInitialOwnerPassword,
  getAuthBootstrapStatus,
  isValidCronRequest,
  requireOwnerAuth,
  signMediaUrl,
  verifyMediaAccess,
  verifyOwnerLogin,
  verifyOwnerSessionToken,
} from './server/auth.ts';
import type {
  BoardSelectionMode,
  ImageSourceMode,
  PdfPresentationFormat,
  PhotoBoardMatchingMode,
  PhotoOrderMode,
  PhotoPinCampaignMode,
  PhotoPinFramingMode,
  PhotoPinStatus,
  PhotoRotationOrder,
  PinStatus,
  ScheduleDateMode,
  ScheduleTimingMode,
} from './src/types.ts';

function isValidHttpUrl(input: string): boolean {
  try {
    const parsed = new URL(input);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT || 3000);

  app.set('trust proxy', true);
  app.use(express.json({ limit: '15mb' }));

  // Owner Authentication Endpoints (public)
  app.get('/api/auth/status', (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const authenticated = Boolean(token && verifyOwnerSessionToken(token));
    const status = getAuthBootstrapStatus();
    res.json({ authenticated, ...status });
  });

  app.post('/api/auth/claim', (req, res) => {
    try {
      const { password } = req.body as { password?: string };
      const token = claimInitialOwnerPassword(password || '');
      res.json({ token, authenticated: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to set owner password.' });
    }
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const { password } = req.body as { password?: string };
      const token = verifyOwnerLogin(password || '');
      res.json({ token, authenticated: true });
    } catch (err) {
      res.status(401).json({ error: err instanceof Error ? err.message : 'Invalid credentials.' });
    }
  });

  app.post('/api/auth/logout', (_req, res) => {
    res.json({ ok: true });
  });

  // Securely serve generated 1000x1500 pin images & uploaded product previews
  app.get('/media/pins/:filename', (req, res) => {
    if (!verifyMediaAccess(req, req.path)) {
      res.status(401).json({ error: 'Authentication required to view pin media.' });
      return;
    }
    const safeName = path.basename(req.params.filename);
    const resolved = path.resolve(PINS_DIR, safeName);
    if (!resolved.startsWith(PINS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Pin image not found' });
      return;
    }
    res.sendFile(resolved);
  });

  app.get('/media/uploads/:filename', (req, res) => {
    if (!verifyMediaAccess(req, req.path)) {
      res.status(401).json({ error: 'Authentication required to view uploaded media.' });
      return;
    }
    const safeName = path.basename(req.params.filename);
    const resolved = path.resolve(UPLOADS_DIR, safeName);
    if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Uploaded image not found' });
      return;
    }
    res.sendFile(resolved);
  });

  // Upload a product image cleanly via base64 JSON payload
  app.post('/api/uploads', requireOwnerAuth, async (req, res) => {
    try {
      const { dataUrl } = req.body as { dataUrl?: string };
      if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
        res.status(400).json({ error: 'Invalid image payload.' });
        return;
      }
      const commaIdx = dataUrl.indexOf(',');
      if (commaIdx === -1) {
        res.status(400).json({ error: 'Malformed base64 image.' });
        return;
      }
      const rawBuf = Buffer.from(dataUrl.slice(commaIdx + 1), 'base64');
      if (rawBuf.byteLength > 10 * 1024 * 1024) {
        res.status(400).json({ error: 'Image must be smaller than 10MB.' });
        return;
      }

      const filename = `prod_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.png`;
      const outputPath = path.resolve(UPLOADS_DIR, filename);
      if (!outputPath.startsWith(UPLOADS_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid file path.' });
        return;
      }

      await sharp(rawBuf).resize(2400, 2400, { fit: 'inside', withoutEnlargement: true }).png().toFile(outputPath);
      res.json({ url: signMediaUrl(`/media/uploads/${filename}`) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to process uploaded image.' });
    }
  });

  // Dashboard Summary
  app.get('/api/dashboard', requireOwnerAuth, (_req, res) => {
    res.json(getDashboardSummary());
  });

  // Product Library CRUD
  app.get('/api/products', requireOwnerAuth, (_req, res) => {
    res.json({ products: listProducts(), rotationQueue: getRotationQueue() });
  });

  app.post('/api/products', requireOwnerAuth, (req, res) => {
    const { name, etsyUrl, description, images, pdfPages, pdfFileName, pdfFormat, targetAudience, keywords, boardId, boardName, isActive } =
      req.body as {
        name?: string;
        etsyUrl?: string;
        description?: string;
        images?: string[];
        pdfPages?: string[];
        pdfFileName?: string | null;
        pdfFormat?: PdfPresentationFormat;
        targetAudience?: string;
        keywords?: string[];
        boardId?: string | null;
        boardName?: string | null;
        isActive?: boolean;
      };

    if (!name?.trim() || !etsyUrl?.trim() || !description?.trim()) {
      res.status(400).json({ error: 'Product name, destination URL, and description are required.' });
      return;
    }

    if (!isValidHttpUrl(etsyUrl.trim())) {
      res.status(400).json({ error: 'Product URL must start with https:// or http://' });
      return;
    }

    const cleanImages = Array.isArray(images)
      ? images
          .filter((img) => typeof img === 'string' && (img.startsWith('/media/uploads/') || isValidHttpUrl(img)))
          .map((img) => (img.startsWith('/media/uploads/') ? img.split('?')[0] : img))
      : [];
    const cleanPdfPages = Array.isArray(pdfPages)
      ? pdfPages
          .filter((img) => typeof img === 'string' && (img.startsWith('/media/uploads/') || isValidHttpUrl(img)))
          .map((img) => (img.startsWith('/media/uploads/') ? img.split('?')[0] : img))
          .slice(0, 60)
      : [];
    const cleanPdfFileName = typeof pdfFileName === 'string' && pdfFileName.trim() ? pdfFileName.trim().slice(0, 140) : null;
    const cleanPdfFormat: PdfPresentationFormat =
      pdfFormat === 'hyperlinked_tablet' || pdfFormat === 'printable_paper' ? pdfFormat : 'auto';
    const cleanKeywords = Array.isArray(keywords)
      ? keywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 20)
      : [];
    const cleanBoardId = typeof boardId === 'string' && boardId.trim() ? boardId.trim().slice(0, 120) : null;
    const cleanBoardName = cleanBoardId && typeof boardName === 'string' && boardName.trim()
      ? boardName.trim().slice(0, 120)
      : null;

    const info = db
      .prepare(
        `INSERT INTO products (name, etsy_url, description, images_json, pdf_pages_json, pdf_file_name, pdf_format, target_audience, keywords_json, board_id, board_name, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        name.trim(),
        etsyUrl.trim(),
        description.trim(),
        JSON.stringify(cleanImages),
        JSON.stringify(cleanPdfPages),
        cleanPdfFileName,
        cleanPdfFormat,
        (targetAudience || 'Digital planners & printable buyers').trim(),
        JSON.stringify(cleanKeywords),
        cleanBoardId,
        cleanBoardName,
        isActive === false ? 0 : 1
      );

    const product = getProductById(Number(info.lastInsertRowid));
    res.status(201).json({ product });
  });

  app.put('/api/products/:id', requireOwnerAuth, (req, res) => {
    const id = Number(req.params.id);
    const existing = getProductById(id);
    if (!existing) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }

    const { name, etsyUrl, description, images, pdfPages, pdfFileName, pdfFormat, targetAudience, keywords, boardId, boardName, isActive } =
      req.body as {
        name?: string;
        etsyUrl?: string;
        description?: string;
        images?: string[];
        pdfPages?: string[];
        pdfFileName?: string | null;
        pdfFormat?: PdfPresentationFormat;
        targetAudience?: string;
        keywords?: string[];
        boardId?: string | null;
        boardName?: string | null;
        isActive?: boolean;
      };

    const nextUrl = etsyUrl !== undefined ? etsyUrl.trim() : existing.etsyUrl;
    if (!isValidHttpUrl(nextUrl)) {
      res.status(400).json({ error: 'Product URL must start with https:// or http://' });
      return;
    }

    const cleanImages =
      images !== undefined
        ? images
            .filter((img) => typeof img === 'string' && (img.startsWith('/media/uploads/') || isValidHttpUrl(img)))
            .map((img) => (img.startsWith('/media/uploads/') ? img.split('?')[0] : img))
        : existing.images.map((img) => (img.startsWith('/media/uploads/') ? img.split('?')[0] : img));
    const cleanPdfPages =
      pdfPages !== undefined
        ? pdfPages
            .filter((img) => typeof img === 'string' && (img.startsWith('/media/uploads/') || isValidHttpUrl(img)))
            .map((img) => (img.startsWith('/media/uploads/') ? img.split('?')[0] : img))
            .slice(0, 60)
        : existing.pdfPages.map((img) => (img.startsWith('/media/uploads/') ? img.split('?')[0] : img));
    const cleanPdfFileName =
      pdfFileName !== undefined
        ? typeof pdfFileName === 'string' && pdfFileName.trim()
          ? pdfFileName.trim().slice(0, 140)
          : null
        : existing.pdfFileName;
    const cleanPdfFormat: PdfPresentationFormat =
      pdfFormat !== undefined
        ? pdfFormat === 'hyperlinked_tablet' || pdfFormat === 'printable_paper'
          ? pdfFormat
          : 'auto'
        : existing.pdfFormat ?? 'auto';
    const cleanKeywords =
      keywords !== undefined ? keywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 20) : existing.keywords;
    const cleanBoardId =
      boardId !== undefined
        ? typeof boardId === 'string' && boardId.trim()
          ? boardId.trim().slice(0, 120)
          : null
        : existing.boardId;
    const cleanBoardName =
      boardId !== undefined
        ? cleanBoardId && typeof boardName === 'string' && boardName.trim()
          ? boardName.trim().slice(0, 120)
          : null
        : existing.boardName;

    db.prepare(
      `UPDATE products
       SET name = ?,
           etsy_url = ?,
           description = ?,
           images_json = ?,
           pdf_pages_json = ?,
           pdf_file_name = ?,
           pdf_format = ?,
           target_audience = ?,
           keywords_json = ?,
           board_id = ?,
           board_name = ?,
           is_active = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      (name ?? existing.name).trim(),
      nextUrl,
      (description ?? existing.description).trim(),
      JSON.stringify(cleanImages),
      JSON.stringify(cleanPdfPages),
      cleanPdfFileName,
      cleanPdfFormat,
      (targetAudience ?? existing.targetAudience).trim(),
      JSON.stringify(cleanKeywords),
      cleanBoardId,
      cleanBoardName,
      isActive === undefined ? (existing.isActive ? 1 : 0) : isActive ? 1 : 0,
      id
    );

    res.json({ product: getProductById(id) });
  });

  app.delete('/api/products/:id', requireOwnerAuth, (req, res) => {
    const id = Number(req.params.id);
    const existing = getProductById(id);
    if (!existing) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    db.prepare(`DELETE FROM products WHERE id = ?`).run(id);
    res.json({ deleted: true });
  });

  // AI Pin Generator
  app.post('/api/pins/generate', requireOwnerAuth, async (req, res) => {
    try {
      const { productId, count, imageMode, useFairRotation, selectionMode, referenceImageUrl, cloudflareModel, pollinationsModel, customImagePrompt, autoPublish } = req.body as {
        productId?: number;
        count?: 1 | 2 | 3 | 4 | 5;
        imageMode?: ImageSourceMode;
        useFairRotation?: boolean;
        selectionMode?: 'fair_rotation' | 'specific' | 'random';
        referenceImageUrl?: string | null;
        cloudflareModel?: string;
        pollinationsModel?: string;
        customImagePrompt?: string | null;
        autoPublish?: boolean;
      };

      const resolvedMode: ImageSourceMode =
        imageMode === 'original_photo'
          ? 'original_photo'
          : imageMode === 'editorial_composite'
          ? 'editorial_composite'
          : imageMode === 'cloudflare_ai'
          ? 'cloudflare_ai'
          : imageMode === 'pollinations_ai'
          ? 'pollinations_ai'
          : 'gemini_ai';

      const resolvedSelectionMode: 'fair_rotation' | 'specific' | 'random' =
        selectionMode === 'random'
          ? 'random'
          : selectionMode === 'specific'
          ? 'specific'
          : useFairRotation
          ? 'fair_rotation'
          : productId
          ? 'specific'
          : 'fair_rotation';

      const cleanReferenceUrl =
        typeof referenceImageUrl === 'string' &&
        (referenceImageUrl.startsWith('/media/uploads/') || isValidHttpUrl(referenceImageUrl.trim()))
          ? referenceImageUrl.startsWith('/media/uploads/')
            ? referenceImageUrl.split('?')[0]
            : referenceImageUrl.trim()
          : null;

      const settings = getAutomationSettings();
      const resolvedCustomPrompt =
        customImagePrompt === undefined
          ? settings.generatorCustomImagePrompt ||
            settings.customImagePrompt ||
            clampCustomImagePrompt(UNIVERSAL_PLANNER_IMAGE_PROMPT)
          : typeof customImagePrompt === 'string'
          ? clampCustomImagePrompt(customImagePrompt) || null
          : null;

      const targetProductId = resolvedSelectionMode === 'specific' ? productId ?? null : null;
      const result = await runPinGenerationForProduct({
        productId: targetProductId,
        selectionMode: resolvedSelectionMode,
        count: ([1, 2, 3, 4, 5].includes(Number(count)) ? Number(count) : 2) as 1 | 2 | 3 | 4 | 5,
        imageMode: resolvedMode,
        referenceImageUrl: cleanReferenceUrl,
        cloudflareModel: typeof cloudflareModel === 'string' ? cloudflareModel.trim().slice(0, 120) : undefined,
        pollinationsModel: typeof pollinationsModel === 'string' ? pollinationsModel.trim().slice(0, 120) : undefined,
        customImagePrompt: resolvedCustomPrompt,
        autoPublishIfEnabled: false,
        forceAutoPublish: autoPublish === true,
        triggerSource: 'manual',
      });

      res.json(result);
    } catch (err) {
      res.status(500).json({ error: formatReadableAiError(err, 'Failed to generate pins.') });
    }
  });

  // Photo Pin Studio: Upload product photos -> AI vision analysis -> write & schedule pins
  const addCalendarDays = (dateStr: string, daysToAdd: number): string => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
    if (!match) return dateStr;
    const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + daysToAdd));
    return d.toISOString().slice(0, 10);
  };

  app.get('/api/photo-pins', requireOwnerAuth, (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : 'all';
    res.json({ pins: listScheduledPhotoPins(status) });
  });

  app.post('/api/photo-pins/analyze', requireOwnerAuth, async (req, res) => {
    try {
      const {
        images,
        productName,
        etsyUrl,
        notes,
        linkedProductId,
        boardId,
        boardName,
        boardMatchingMode,
        framingMode,
        campaignMode,
        photoOrderMode,
        requestedPinCount,
        primaryImageIndex,
        startDate,
        scheduleTime,
        cadence,
        timezoneLabel,
        autoSchedule,
      } = req.body as {
        images?: string[];
        linkedProductId?: number | null;
        productName?: string;
        etsyUrl?: string;
        notes?: string;
        boardId?: string | null;
        boardName?: string | null;
        boardMatchingMode?: PhotoBoardMatchingMode;
        framingMode?: PhotoPinFramingMode;
        campaignMode?: PhotoPinCampaignMode;
        photoOrderMode?: PhotoOrderMode;
        requestedPinCount?: number;
        primaryImageIndex?: number;
        startDate?: string;
        scheduleTime?: string;
        cadence?: 'daily' | 'same_date';
        timezoneLabel?: string;
        autoSchedule?: boolean;
      };

      const cleanImages = Array.isArray(images)
        ? images
            .filter((img) => typeof img === 'string' && (img.startsWith('/media/uploads/') || isValidHttpUrl(img)))
            .map((img) => (img.startsWith('/media/uploads/') ? img.split('?')[0] : img.trim()))
            .slice(0, MAX_PHOTO_PIN_UPLOADS)
        : [];

      if (cleanImages.length === 0) {
        res.status(400).json({ error: 'Upload at least 1 product photo to analyze.' });
        return;
      }

      const linkedProduct =
        typeof linkedProductId === 'number' && Number.isFinite(linkedProductId) && linkedProductId > 0
          ? getProductById(linkedProductId)
          : null;

      const trimmedUrl =
        typeof etsyUrl === 'string' && etsyUrl.trim()
          ? etsyUrl.trim()
          : linkedProduct?.etsyUrl || '';
      if (trimmedUrl && !isValidHttpUrl(trimmedUrl)) {
        res.status(400).json({ error: 'Product destination URL must start with https:// or http://' });
        return;
      }

      const settings = getAutomationSettings();
      const resolvedTz = resolveIanaTimeZone(timezoneLabel ?? settings.timezoneLabel);
      const todayInTz = getNowPartsInZone(resolvedTz).dateStr;
      const baseDate =
        typeof startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(startDate.trim())
          ? startDate.trim()
          : todayInTz;
      const baseTime =
        typeof scheduleTime === 'string' && /^\d{2}:\d{2}$/.test(scheduleTime.trim())
          ? scheduleTime.trim()
          : settings.runTimeUtc || '19:00';
      const resolvedFraming: PhotoPinFramingMode =
        framingMode === 'cover_crop' || framingMode === 'headline_card' ? framingMode : 'contain_blur';
      const resolvedCampaignMode: PhotoPinCampaignMode =
        campaignMode === 'single_pin'
          ? 'single_pin'
          : campaignMode === 'random_subset'
          ? 'random_subset'
          : 'one_per_photo';
      const resolvedOrderMode: PhotoOrderMode = photoOrderMode === 'ordered' ? 'ordered' : 'random';
      const resolvedBoardMatchingMode: PhotoBoardMatchingMode =
        boardMatchingMode === 'auto_match' ? 'auto_match' : 'selected';
      const resolvedCadence: 'daily' | 'same_date' = cadence === 'same_date' ? 'same_date' : 'daily';

      const pinterestStatus = await getPinterestStatus(resolvedBoardMatchingMode === 'auto_match');
      const fallbackProductBoardId = linkedProduct?.boardId || null;
      const fallbackProductBoardName = linkedProduct?.boardName || null;

      const resolvedBoardId =
        typeof boardId === 'string' && boardId.trim()
          ? boardId.trim()
          : fallbackProductBoardId || pinterestStatus.selectedBoardId || null;
      const resolvedBoardName =
        resolvedBoardId && typeof boardName === 'string' && boardName.trim()
          ? boardName.trim()
          : resolvedBoardId === fallbackProductBoardId && fallbackProductBoardName
          ? fallbackProductBoardName
          : resolvedBoardId === pinterestStatus.selectedBoardId
          ? pinterestStatus.selectedBoardName
          : pinterestStatus.boards.find((b) => b.id === resolvedBoardId)?.name || null;

      const aiResult = await analyzeProductPhotosAndDraftPins({
        images: cleanImages,
        productName: productName?.trim() || linkedProduct?.name || undefined,
        etsyUrl: trimmedUrl,
        notes,
        campaignMode: resolvedCampaignMode,
        photoOrderMode: resolvedOrderMode,
        requestedPinCount,
        primaryImageIndex,
        availableBoards: pinterestStatus.boards,
        boardMatchingMode: resolvedBoardMatchingMode,
        existingTitles: listAllExistingPinTitles(400),
      });

      const campaignId = `photo_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const createdPins = [];

      for (let i = 0; i < aiResult.drafts.length; i++) {
        const draft = aiResult.drafts[i];
        const pinDate = resolvedCadence === 'daily' ? addCalendarDays(baseDate, i) : baseDate;
        const pinBoardId =
          resolvedBoardMatchingMode === 'auto_match'
            ? draft.recommendedBoardId || resolvedBoardId
            : resolvedBoardId;
        const pinBoardName =
          resolvedBoardMatchingMode === 'auto_match'
            ? draft.recommendedBoardName || resolvedBoardName
            : resolvedBoardName;
        const initialStatus: PhotoPinStatus =
          autoSchedule && pinterestStatus.connected && pinBoardId ? 'scheduled' : 'draft';

        const pinImagePath = await preparePhotoPinAsset1000x1500({
          sourceImageUrl: draft.primaryImageUrl,
          framingMode: resolvedFraming,
          headlineOverlay: draft.headlineOverlay,
          productName: aiResult.analysis.detectedProductName,
        });

        const saved = createScheduledPhotoPin({
          campaignId,
          linkedProductId: linkedProduct ? linkedProduct.id : null,
          productName: aiResult.analysis.detectedProductName,
          productSummary: aiResult.analysis.productSummary,
          targetAudience: aiResult.analysis.targetAudience,
          etsyUrl: trimmedUrl,
          sourceImages: cleanImages,
          primaryImageUrl: draft.primaryImageUrl,
          pinImagePath,
          framingMode: resolvedFraming,
          headlineOverlay: draft.headlineOverlay,
          seoTitle: draft.seoTitle,
          seoDescription: draft.seoDescription,
          keywords: draft.keywords,
          hashtags: draft.hashtags,
          boardId: pinBoardId,
          boardName: pinBoardName,
          scheduledDate: pinDate,
          scheduledTime: baseTime,
          timezoneLabel: resolvedTz,
          status: initialStatus,
        });
        createdPins.push(saved);
      }

      addHistoryEntry({
        productName: aiResult.analysis.detectedProductName,
        designConcept: `Photo Pin Studio (${createdPins.length} ${createdPins.length === 1 ? 'pin' : 'pins'})`,
        seoTitle: createdPins[0]?.seoTitle || aiResult.analysis.detectedProductName,
        eventType: 'generated',
        details: `AI analyzed ${cleanImages.length} product ${
          cleanImages.length === 1 ? 'photo' : 'photos'
        } and drafted ${createdPins.length} Pinterest ${createdPins.length === 1 ? 'pin' : 'pins'} starting ${baseDate} (${resolvedTz}).`,
      });

      if (createdPins.some((p) => p.status === 'scheduled')) {
        void checkAndRunDuePhotoPins().catch(() => {});
      }

      res.status(201).json({
        analysis: aiResult.analysis,
        pins: createdPins,
      });
    } catch (err) {
      res.status(500).json({ error: formatReadableAiError(err, 'Failed to analyze product photos.') });
    }
  });

  app.patch('/api/photo-pins/:id', requireOwnerAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const existing = getScheduledPhotoPinById(id);
      if (!existing) {
        res.status(404).json({ error: 'Photo pin not found.' });
        return;
      }

      const body = req.body as Partial<{
        linkedProductId: number | null;
        productName: string;
        etsyUrl: string;
        framingMode: PhotoPinFramingMode;
        headlineOverlay: string;
        seoTitle: string;
        seoDescription: string;
        keywords: string[];
        hashtags: string[];
        boardId: string | null;
        boardName: string | null;
        scheduledDate: string;
        scheduledTime: string;
        timezoneLabel: string;
        status: 'draft' | 'scheduled';
      }>;

      const nextUrl = body.etsyUrl !== undefined ? String(body.etsyUrl).trim() : existing.etsyUrl;
      if (nextUrl && !isValidHttpUrl(nextUrl)) {
        res.status(400).json({ error: 'Destination URL must start with https:// or http://' });
        return;
      }

      if (body.scheduledDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(body.scheduledDate).trim())) {
        res.status(400).json({ error: 'Schedule date must be YYYY-MM-DD.' });
        return;
      }
      if (body.scheduledTime !== undefined && !/^\d{2}:\d{2}$/.test(String(body.scheduledTime).trim())) {
        res.status(400).json({ error: 'Schedule time must be HH:mm.' });
        return;
      }

      const nextFraming: PhotoPinFramingMode =
        body.framingMode === 'contain_blur' ||
        body.framingMode === 'cover_crop' ||
        body.framingMode === 'headline_card'
          ? body.framingMode
          : existing.framingMode;
      const nextHeadline =
        body.headlineOverlay !== undefined ? String(body.headlineOverlay).trim() : existing.headlineOverlay;
      const nextProductName =
        body.productName !== undefined ? String(body.productName).trim() || existing.productName : existing.productName;

      let nextPinImagePath: string | undefined;
      if (
        nextFraming !== existing.framingMode ||
        (nextFraming === 'headline_card' && nextHeadline !== existing.headlineOverlay)
      ) {
        nextPinImagePath = await preparePhotoPinAsset1000x1500({
          sourceImageUrl: existing.primaryImageUrl,
          framingMode: nextFraming,
          headlineOverlay: nextHeadline,
          productName: nextProductName,
        });
      }

      const allowedStatus: PhotoPinStatus =
        body.status === 'scheduled'
          ? 'scheduled'
          : body.status === 'draft'
          ? 'draft'
          : existing.status;

      const nextLinkedProductId =
        body.linkedProductId === undefined
          ? existing.linkedProductId ?? null
          : body.linkedProductId && Number.isFinite(Number(body.linkedProductId))
          ? getProductById(Number(body.linkedProductId))?.id ?? null
          : null;

      const updated = updateScheduledPhotoPin(id, {
        linkedProductId: nextLinkedProductId,
        productName: nextProductName,
        etsyUrl: nextUrl,
        ...(nextPinImagePath ? { pinImagePath: nextPinImagePath } : {}),
        framingMode: nextFraming,
        headlineOverlay: nextHeadline,
        seoTitle: body.seoTitle !== undefined ? String(body.seoTitle).trim().slice(0, 100) : existing.seoTitle,
        seoDescription:
          body.seoDescription !== undefined ? String(body.seoDescription).trim() : existing.seoDescription,
        keywords: Array.isArray(body.keywords) ? body.keywords : existing.keywords,
        hashtags: Array.isArray(body.hashtags) ? body.hashtags : existing.hashtags,
        boardId: body.boardId !== undefined ? body.boardId : existing.boardId,
        boardName: body.boardName !== undefined ? body.boardName : existing.boardName,
        scheduledDate: body.scheduledDate !== undefined ? body.scheduledDate.trim() : existing.scheduledDate,
        scheduledTime: body.scheduledTime !== undefined ? body.scheduledTime.trim() : existing.scheduledTime,
        timezoneLabel: body.timezoneLabel !== undefined ? body.timezoneLabel : existing.timezoneLabel,
        status: allowedStatus,
        publishError: allowedStatus === 'scheduled' || allowedStatus === 'draft' ? null : existing.publishError,
      });

      if (updated?.status === 'scheduled') {
        void checkAndRunDuePhotoPins().catch(() => {});
      }

      res.json({ pin: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to update photo pin.' });
    }
  });

  app.post('/api/photo-pins/schedule-all', requireOwnerAuth, async (req, res) => {
    try {
      const { ids, boardId, boardName, overrideBoard } = (req.body || {}) as {
        ids?: number[];
        boardId?: string | null;
        boardName?: string | null;
        overrideBoard?: boolean;
      };
      const pinterestStatus = await getPinterestStatus(false);
      if (!pinterestStatus.connected) {
        res.status(400).json({ error: 'Connect your Pinterest account first before scheduling auto-publish.' });
        return;
      }

      const targetIds = Array.isArray(ids)
        ? ids.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0)
        : listScheduledPhotoPins()
            .filter((p) => p.status === 'draft' || p.status === 'failed')
            .map((p) => p.id);

      let scheduledCount = 0;
      const updatedPins = [];
      for (const id of targetIds) {
        const current = getScheduledPhotoPinById(id);
        if (!current || current.status === 'published' || current.status === 'publishing') continue;
        // Preserve each pin's own assigned board unless overrideBoard is explicitly requested
        const resolvedBoardId = overrideBoard
          ? boardId || current.boardId || pinterestStatus.selectedBoardId
          : current.boardId || boardId || pinterestStatus.selectedBoardId;
        const resolvedBoardName = overrideBoard
          ? boardName || current.boardName || pinterestStatus.selectedBoardName
          : current.boardId
          ? current.boardName || boardName || pinterestStatus.selectedBoardName
          : boardName || pinterestStatus.selectedBoardName;
        if (!resolvedBoardId) continue;

        const updated = updateScheduledPhotoPin(id, {
          boardId: resolvedBoardId,
          boardName: resolvedBoardName,
          status: 'scheduled',
          publishError: null,
        });
        if (updated) {
          scheduledCount += 1;
          updatedPins.push(updated);
        }
      }

      if (scheduledCount === 0) {
        res.status(400).json({
          error: 'No pins could be scheduled. Make sure a Pinterest board is selected and pins are not already published.',
        });
        return;
      }

      void checkAndRunDuePhotoPins().catch(() => {});
      res.json({ scheduledCount, pins: updatedPins });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to schedule photo pins.' });
    }
  });

  app.post('/api/photo-pins/:id/publish', requireOwnerAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const existing = getScheduledPhotoPinById(id);
      if (!existing) {
        res.status(404).json({ error: 'Photo pin not found.' });
        return;
      }
      const { boardId, boardName } = (req.body || {}) as { boardId?: string | null; boardName?: string | null };
      const result = await publishScheduledPhotoPinById(id, boardId, boardName);
      const updated = getScheduledPhotoPinById(id);
      if (!result.success) {
        res.status(400).json({ error: result.error, pin: updated });
        return;
      }
      res.json({
        success: true,
        pinterestPinId: result.pinterestPinId,
        pinterestUrl: result.pinterestUrl,
        publishedTitle: result.publishedTitle,
        titleConfirmed: result.titleConfirmed,
        titleWarning: result.titleWarning,
        pin: updated,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to publish photo pin.' });
    }
  });

  app.delete('/api/photo-pins/:id', requireOwnerAuth, (req, res) => {
    const id = Number(req.params.id);
    const deleted = deleteScheduledPhotoPin(id);
    res.json({ deleted });
  });

  // Daily Automatic Photo Rotation Campaigns
  app.get('/api/photo-rotations', requireOwnerAuth, (_req, res) => {
    res.json({ campaigns: listPhotoRotationCampaigns() });
  });

  app.post('/api/photo-rotations', requireOwnerAuth, async (req, res) => {
    try {
      const {
        linkedProductId,
        productName,
        etsyUrl,
        notes,
        images,
        framingMode,
        boardId,
        boardName,
        boardMatchingMode,
        rotationOrder,
        dailyTime,
        timezoneLabel,
        startDate,
        enabled,
        autoPublish,
      } = req.body as {
        linkedProductId?: number | null;
        productName?: string;
        etsyUrl?: string;
        notes?: string;
        images?: string[];
        framingMode?: PhotoPinFramingMode;
        boardId?: string | null;
        boardName?: string | null;
        boardMatchingMode?: PhotoBoardMatchingMode;
        rotationOrder?: PhotoRotationOrder;
        dailyTime?: string;
        timezoneLabel?: string;
        startDate?: string;
        enabled?: boolean;
        autoPublish?: boolean;
      };

      const cleanImages = Array.isArray(images)
        ? images
            .filter((img) => typeof img === 'string' && (img.startsWith('/media/uploads/') || isValidHttpUrl(img)))
            .map((img) => (img.startsWith('/media/uploads/') ? img.split('?')[0] : img.trim()))
            .slice(0, MAX_PHOTO_PIN_UPLOADS)
        : [];

      if (cleanImages.length === 0) {
        res.status(400).json({ error: 'Upload at least 1 product photo to start an automatic rotation campaign.' });
        return;
      }

      const linkedProduct =
        typeof linkedProductId === 'number' && Number.isFinite(linkedProductId) && linkedProductId > 0
          ? getProductById(linkedProductId)
          : null;
      const trimmedUrl =
        typeof etsyUrl === 'string' && etsyUrl.trim() ? etsyUrl.trim() : linkedProduct?.etsyUrl || '';
      if (trimmedUrl && !isValidHttpUrl(trimmedUrl)) {
        res.status(400).json({ error: 'Product destination URL must start with https:// or http://' });
        return;
      }

      const settings = getAutomationSettings();
      const resolvedTz = resolveIanaTimeZone(timezoneLabel ?? settings.timezoneLabel);
      const todayInTz = getNowPartsInZone(resolvedTz).dateStr;
      const resolvedStartDate =
        typeof startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(startDate.trim())
          ? startDate.trim()
          : todayInTz;
      const resolvedDailyTime =
        typeof dailyTime === 'string' && /^\d{2}:\d{2}$/.test(dailyTime.trim())
          ? dailyTime.trim()
          : settings.runTimeUtc || '19:00';
      const resolvedFraming: PhotoPinFramingMode =
        framingMode === 'cover_crop' || framingMode === 'headline_card' ? framingMode : 'contain_blur';
      const resolvedBoardMatching: PhotoBoardMatchingMode =
        boardMatchingMode === 'auto_match' ? 'auto_match' : 'selected';
      const resolvedOrder: PhotoRotationOrder =
        rotationOrder === 'random' ? 'random' : 'sequential';

      const pinterestStatus = await getPinterestStatus(resolvedBoardMatching === 'auto_match');
      const fallbackBoardId = linkedProduct?.boardId || null;
      const fallbackBoardName = linkedProduct?.boardName || null;
      const resolvedBoardId =
        typeof boardId === 'string' && boardId.trim()
          ? boardId.trim()
          : fallbackBoardId || pinterestStatus.selectedBoardId || null;
      const resolvedBoardName =
        resolvedBoardId && typeof boardName === 'string' && boardName.trim()
          ? boardName.trim()
          : resolvedBoardId === fallbackBoardId && fallbackBoardName
          ? fallbackBoardName
          : resolvedBoardId === pinterestStatus.selectedBoardId
          ? pinterestStatus.selectedBoardName
          : pinterestStatus.boards.find((b) => b.id === resolvedBoardId)?.name || null;

      const campaign = createPhotoRotationCampaign({
        linkedProductId: linkedProduct ? linkedProduct.id : null,
        productName: productName?.trim() || linkedProduct?.name || 'Rotating Product Campaign',
        etsyUrl: trimmedUrl,
        notes: typeof notes === 'string' ? notes.trim() : '',
        images: cleanImages,
        framingMode: resolvedFraming,
        boardId: resolvedBoardId,
        boardName: resolvedBoardName,
        boardMatchingMode: resolvedBoardMatching,
        rotationOrder: resolvedOrder,
        dailyTime: resolvedDailyTime,
        timezoneLabel: resolvedTz,
        startDate: resolvedStartDate,
        enabled: enabled !== false,
        autoPublish: autoPublish !== false,
      });

      addHistoryEntry({
        productId: campaign.linkedProductId,
        productName: campaign.productName,
        designConcept: `Daily Photo Rotation (${campaign.images.length} photos)`,
        seoTitle: `Repeats daily at ${campaign.dailyTime} ${campaign.timezoneLabel}`,
        eventType: 'generated',
        details: `Created automatic daily photo rotation campaign with ${campaign.images.length} photos (${campaign.rotationOrder} cycle).`,
      });

      if (campaign.enabled) {
        void checkAndRunDuePhotoRotations().catch(() => {});
      }

      res.status(201).json({ campaign });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to create rotation campaign.' });
    }
  });

  app.patch('/api/photo-rotations/:id', requireOwnerAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const existing = getPhotoRotationCampaignById(id);
      if (!existing) {
        res.status(404).json({ error: 'Photo rotation campaign not found.' });
        return;
      }

      const body = req.body as Partial<{
        linkedProductId: number | null;
        productName: string;
        etsyUrl: string;
        notes: string;
        images: string[];
        framingMode: PhotoPinFramingMode;
        boardId: string | null;
        boardName: string | null;
        boardMatchingMode: PhotoBoardMatchingMode;
        rotationOrder: PhotoRotationOrder;
        dailyTime: string;
        timezoneLabel: string;
        startDate: string;
        enabled: boolean;
        autoPublish: boolean;
      }>;

      if (body.etsyUrl !== undefined && String(body.etsyUrl).trim() && !isValidHttpUrl(String(body.etsyUrl).trim())) {
        res.status(400).json({ error: 'Destination URL must start with https:// or http://' });
        return;
      }
      if (body.dailyTime !== undefined && !/^\d{2}:\d{2}$/.test(String(body.dailyTime).trim())) {
        res.status(400).json({ error: 'Daily time must be HH:mm.' });
        return;
      }
      if (body.startDate !== undefined && body.startDate && !/^\d{4}-\d{2}-\d{2}$/.test(String(body.startDate).trim())) {
        res.status(400).json({ error: 'Start date must be YYYY-MM-DD.' });
        return;
      }

      const nextLinkedProductId =
        body.linkedProductId === undefined
          ? undefined
          : body.linkedProductId && Number.isFinite(Number(body.linkedProductId))
          ? getProductById(Number(body.linkedProductId))?.id ?? null
          : null;

      const updated = updatePhotoRotationCampaign(id, {
        ...(nextLinkedProductId !== undefined ? { linkedProductId: nextLinkedProductId } : {}),
        ...(body.productName !== undefined ? { productName: String(body.productName).trim() } : {}),
        ...(body.etsyUrl !== undefined ? { etsyUrl: String(body.etsyUrl).trim() } : {}),
        ...(body.notes !== undefined ? { notes: String(body.notes).trim() } : {}),
        ...(Array.isArray(body.images)
          ? {
              images: body.images
                .filter((img) => typeof img === 'string' && (img.startsWith('/media/uploads/') || isValidHttpUrl(img)))
                .slice(0, MAX_PHOTO_PIN_UPLOADS),
            }
          : {}),
        ...(body.framingMode ? { framingMode: body.framingMode } : {}),
        ...(body.boardId !== undefined ? { boardId: body.boardId } : {}),
        ...(body.boardName !== undefined ? { boardName: body.boardName } : {}),
        ...(body.boardMatchingMode ? { boardMatchingMode: body.boardMatchingMode } : {}),
        ...(body.rotationOrder ? { rotationOrder: body.rotationOrder } : {}),
        ...(body.dailyTime !== undefined ? { dailyTime: String(body.dailyTime).trim() } : {}),
        ...(body.timezoneLabel !== undefined ? { timezoneLabel: body.timezoneLabel } : {}),
        ...(body.startDate !== undefined ? { startDate: String(body.startDate).trim() } : {}),
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
        ...(typeof body.autoPublish === 'boolean' ? { autoPublish: body.autoPublish } : {}),
      });

      if (updated?.enabled) {
        void checkAndRunDuePhotoRotations().catch(() => {});
      }

      res.json({ campaign: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to update rotation campaign.' });
    }
  });

  app.post('/api/photo-rotations/:id/run', requireOwnerAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const outcome = await runPhotoRotationCampaignById(id, 'manual');
      const campaign = getPhotoRotationCampaignById(id);
      if (!outcome.success) {
        res.status(400).json({ error: outcome.error || outcome.summary, campaign });
        return;
      }
      const createdPin = outcome.pinId ? getScheduledPhotoPinById(outcome.pinId) : null;
      res.json({ success: true, summary: outcome.summary, published: outcome.published, campaign, pin: createdPin });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to run photo rotation.' });
    }
  });

  app.post('/api/photo-rotations/:id/reset-cycle', requireOwnerAuth, (req, res) => {
    const id = Number(req.params.id);
    const campaign = resetPhotoRotationCampaignCycle(id);
    if (!campaign) {
      res.status(404).json({ error: 'Photo rotation campaign not found.' });
      return;
    }
    res.json({ campaign });
  });

  app.delete('/api/photo-rotations/:id', requireOwnerAuth, (req, res) => {
    const id = Number(req.params.id);
    const deleted = deletePhotoRotationCampaign(id);
    res.json({ deleted });
  });

  app.post('/api/photo-compartments/join-library', requireOwnerAuth, (req, res) => {
    try {
      const {
        existingProductId,
        productName,
        etsyUrl,
        description,
        targetAudience,
        keywords,
        boardId,
        boardName,
        images,
        rotationIds,
        pinIds,
      } = (req.body || {}) as {
        existingProductId?: number | null;
        productName?: string;
        etsyUrl?: string;
        description?: string;
        targetAudience?: string;
        keywords?: string[];
        boardId?: string | null;
        boardName?: string | null;
        images?: string[];
        rotationIds?: number[];
        pinIds?: number[];
      };

      const cleanRotationIds = Array.isArray(rotationIds)
        ? Array.from(new Set(rotationIds.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0)))
        : [];
      const cleanPinIds = Array.isArray(pinIds)
        ? Array.from(new Set(pinIds.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0)))
        : [];

      let targetProduct = null;
      let createdNew = false;

      if (typeof existingProductId === 'number' && Number.isFinite(existingProductId) && existingProductId > 0) {
        targetProduct = getProductById(existingProductId);
        if (!targetProduct) {
          res.status(404).json({ error: 'Selected Product Library item was not found.' });
          return;
        }
        // If library product has no assigned board yet and compartment has one, fill it in
        const cleanBoardId = typeof boardId === 'string' && boardId.trim() ? boardId.trim().slice(0, 120) : null;
        const cleanBoardName =
          cleanBoardId && typeof boardName === 'string' && boardName.trim()
            ? boardName.trim().slice(0, 120)
            : null;
        if (!targetProduct.boardId && cleanBoardId) {
          db.prepare(`UPDATE products SET board_id = ?, board_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(
            cleanBoardId,
            cleanBoardName,
            targetProduct.id
          );
          targetProduct = getProductById(targetProduct.id);
        }
      } else {
        const trimmedName = String(productName || '').trim();
        const trimmedUrl = String(etsyUrl || '').trim();
        const trimmedDescription = String(description || '').trim();

        if (!trimmedName) {
          res.status(400).json({ error: 'Product name is required to add to Product Library.' });
          return;
        }
        if (!trimmedUrl || !isValidHttpUrl(trimmedUrl)) {
          res.status(400).json({ error: 'A valid destination URL starting with https:// or http:// is required.' });
          return;
        }
        if (!trimmedDescription) {
          res.status(400).json({ error: 'A short product description is required.' });
          return;
        }

        const cleanImages = Array.isArray(images)
          ? Array.from(
              new Set(
                images
                  .filter((img) => typeof img === 'string' && (img.startsWith('/media/uploads/') || isValidHttpUrl(img)))
                  .map((img) => (img.startsWith('/media/uploads/') ? img.split('?')[0] : img.trim()))
              )
            )
          : [];
        const cleanKeywords = Array.isArray(keywords)
          ? Array.from(new Set(keywords.map((k) => String(k).trim()).filter(Boolean))).slice(0, 20)
          : [];
        const cleanBoardId = typeof boardId === 'string' && boardId.trim() ? boardId.trim().slice(0, 120) : null;
        const cleanBoardName =
          cleanBoardId && typeof boardName === 'string' && boardName.trim()
            ? boardName.trim().slice(0, 120)
            : null;

        const info = db
          .prepare(
            `INSERT INTO products (name, etsy_url, description, images_json, pdf_pages_json, pdf_file_name, pdf_format, target_audience, keywords_json, board_id, board_name, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            trimmedName.slice(0, 160),
            trimmedUrl,
            trimmedDescription,
            JSON.stringify(cleanImages),
            JSON.stringify([]),
            null,
            'auto',
            String(targetAudience || 'Digital planners & printable buyers').trim().slice(0, 240),
            JSON.stringify(cleanKeywords),
            cleanBoardId,
            cleanBoardName,
            1
          );
        targetProduct = getProductById(Number(info.lastInsertRowid));
        createdNew = true;
      }

      if (!targetProduct) {
        res.status(500).json({ error: 'Unable to load Product Library entry.' });
        return;
      }

      let linkedRotations = 0;
      for (const rotId of cleanRotationIds) {
        const updated = updatePhotoRotationCampaign(rotId, { linkedProductId: targetProduct.id });
        if (updated) linkedRotations += 1;
      }

      let linkedPins = 0;
      for (const pinId of cleanPinIds) {
        const updated = updateScheduledPhotoPin(pinId, { linkedProductId: targetProduct.id });
        if (updated) linkedPins += 1;
      }

      addHistoryEntry({
        productId: targetProduct.id,
        productName: targetProduct.name,
        designConcept: createdNew ? 'Joined New Library Product' : 'Linked Existing Library Product',
        seoTitle: targetProduct.name,
        eventType: 'generated',
        details: `${
          createdNew ? 'Added product from Photo Pin Studio to Product Library' : 'Linked Photo Pin Studio compartment to Product Library'
        } (${linkedRotations} auto-rotation ${linkedRotations === 1 ? 'campaign' : 'campaigns'}, ${linkedPins} photo ${
          linkedPins === 1 ? 'pin' : 'pins'
        }).`,
      });

      res.status(createdNew ? 201 : 200).json({
        product: targetProduct,
        createdNew,
        linkedRotations,
        linkedPins,
        linkedCount: linkedRotations + linkedPins,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to join product with library.' });
    }
  });

  // Design Gallery & Pin Actions
  app.get('/api/pins', requireOwnerAuth, (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : 'all';
    const productId = req.query.productId ? Number(req.query.productId) : undefined;
    res.json({ pins: listPins(status, productId) });
  });

  app.patch('/api/pins/:id', requireOwnerAuth, (req, res) => {
    const id = Number(req.params.id);
    const pin = getPinById(id);
    if (!pin) {
      res.status(404).json({ error: 'Pin not found.' });
      return;
    }

    const { seoTitle, seoDescription, hashtags, keywords, etsyUrl, boardId, boardName, status } = req.body as {
      seoTitle?: string;
      seoDescription?: string;
      hashtags?: string[];
      keywords?: string[];
      etsyUrl?: string;
      boardId?: string | null;
      boardName?: string | null;
      status?: PinStatus;
    };

    const nextUrl = etsyUrl !== undefined ? etsyUrl.trim() : pin.etsyUrl;
    if (!isValidHttpUrl(nextUrl)) {
      res.status(400).json({ error: 'Destination URL must be valid http/https.' });
      return;
    }

    const allowedStatuses: PinStatus[] = ['pending_approval', 'approved', 'rejected'];
    const nextStatus = status && allowedStatuses.includes(status) ? status : pin.status;

    const cleanedEditTitle = typeof seoTitle === 'string' ? seoTitle.replace(/\s+/g, ' ').trim() : '';
    const nextSeoTitle = (cleanedEditTitle || pin.seoTitle || pin.headlineOverlay || pin.productName || 'Instant Digital PDF Printable').slice(0, 100);

    db.prepare(
      `UPDATE pins
       SET seo_title = ?,
           seo_description = ?,
           hashtags_json = ?,
           keywords_json = ?,
           etsy_url = ?,
           board_id = ?,
           board_name = ?,
           status = ?
       WHERE id = ?`
    ).run(
      nextSeoTitle,
      (seoDescription ?? pin.seoDescription).trim(),
      JSON.stringify(hashtags ?? pin.hashtags),
      JSON.stringify(keywords ?? pin.keywords),
      nextUrl,
      boardId !== undefined ? boardId : pin.boardId,
      boardName !== undefined ? boardName : pin.boardName,
      nextStatus,
      id
    );

    const updated = getPinById(id)!;
    if (status && status !== pin.status && (status === 'approved' || status === 'rejected')) {
      addHistoryEntry({
        pinId: updated.id,
        productId: updated.productId,
        productName: updated.productName,
        designConcept: updated.conceptName,
        seoTitle: updated.seoTitle,
        eventType: status,
        details: status === 'approved' ? 'Pin approved for publishing' : 'Pin rejected in gallery review',
      });
    }

    res.json({ pin: updated });
  });

  app.post('/api/pins/:id/regenerate-image', requireOwnerAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const pin = getPinById(id);
      if (!pin) {
        res.status(404).json({ error: 'Pin not found.' });
        return;
      }
      const product = getProductById(pin.productId);
      if (!product) {
        res.status(404).json({ error: 'Associated product not found.' });
        return;
      }

      const { imageMode, cloudflareModel, pollinationsModel, customImagePrompt } = req.body as {
        imageMode?: ImageSourceMode;
        cloudflareModel?: string;
        pollinationsModel?: string;
        customImagePrompt?: string | null;
      };
      const mode: ImageSourceMode =
        imageMode === 'original_photo'
          ? 'original_photo'
          : imageMode === 'editorial_composite'
          ? 'editorial_composite'
          : imageMode === 'cloudflare_ai'
          ? 'cloudflare_ai'
          : imageMode === 'pollinations_ai'
          ? 'pollinations_ai'
          : 'gemini_ai';

      const settings = getAutomationSettings();
      const effectiveCustomPrompt =
        typeof customImagePrompt === 'string'
          ? clampCustomImagePrompt(customImagePrompt) || null
          : settings.generatorCustomImagePrompt || settings.customImagePrompt || null;
      const inferredStyleMode = inferStyleModeFromStyleName(pin.styleName);
      const freshStyle = pickVariedStyles(1)[0];
      const randomPagePick = pickRandomPagesForProduct(product, 1, [pin.sourcePageLabel])[0];
      const hasVisual = Boolean(randomPagePick?.sourceUrl || product.pdfPages.length > 0 || product.images.length > 0);
      const allowedModes = extractAllowedStyleModes(effectiveCustomPrompt, hasVisual);
      const regenFit =
        mode === 'original_photo'
          ? []
          : await recommendStylesForPdfPages({
              product,
              pages: [{ pageLabel: randomPagePick?.pageLabel ?? pin.sourcePageLabel, sourceUrl: randomPagePick?.sourceUrl ?? null }],
              allowedModes,
              rotationOffset: Math.floor(Math.random() * Math.max(1, allowedModes.length)),
              allowAiVision: settings.autoQualityCheck !== false,
              excludeMode: inferredStyleMode ?? null,
            });
      const resolvedStyleMode = regenFit[0]?.styleMode ?? inferredStyleMode;
      const imageOutcome = await generatePinImageWithQuality({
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
          accentHex: freshStyle.accentHex,
          bgTintHex: freshStyle.bgTintHex,
        },
        sellingPoints: pin.sellingPoints,
        mode,
        conceptIndex: pin.conceptIndex,
        sourceImageUrl: randomPagePick?.sourceUrl ?? null,
        visualStyle: freshStyle,
        cloudflareModel: typeof cloudflareModel === 'string' ? cloudflareModel.trim().slice(0, 120) : settings.cloudflareModel,
        pollinationsModel: typeof pollinationsModel === 'string' ? pollinationsModel.trim().slice(0, 120) : settings.pollinationsModel,
        customImagePrompt: effectiveCustomPrompt,
        styleMode: resolvedStyleMode,
        skipQualityCheck: settings.autoQualityCheck === false,
      });

      const resolvedStyleName = imageOutcome.fellBackToEditorial
        ? `${imageOutcome.styleNameUsed} (Editorial Fallback)`
        : imageOutcome.styleNameUsed;

      db.prepare(`UPDATE pins SET image_path = ?, image_mode = ?, source_page_label = ?, style_name = ? WHERE id = ?`).run(
        imageOutcome.imagePath,
        mode,
        randomPagePick?.pageLabel ?? pin.sourcePageLabel,
        resolvedStyleName,
        id
      );
      res.json({ pin: getPinById(id), qualityReport: imageOutcome.qualityReport });
    } catch (err) {
      res.status(500).json({ error: formatReadableAiError(err, 'Image regeneration failed.') });
    }
  });

  app.post('/api/pins/:id/quality-check', requireOwnerAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const pin = getPinById(id);
      if (!pin) {
        res.status(404).json({ error: 'Pin not found.' });
        return;
      }

      const { autoFix = true } = (req.body || {}) as { autoFix?: boolean };
      if (autoFix) {
        const qa = await ensurePinPassesQualityCheck(pin);
        res.json(qa);
        return;
      }

      const buf = readPinFileBuffer(pin.imagePath);
      const settings = getAutomationSettings();
      const effectivePrompt = settings.generatorCustomImagePrompt || settings.customImagePrompt || null;
      const inferredStyleMode = inferStyleModeFromStyleName(pin.styleName);
      const report = buf
        ? await inspectPinImageQuality(tryGetGeminiClient(), buf, pin.productName, pin.headlineOverlay, 'tablet', {
            styleMode: inferredStyleMode,
            allowHumanHands: promptAllowsHumanHands(effectivePrompt, inferredStyleMode),
            expectBottomHeadline: (inferredStyleMode ?? 'minimalist_ad') === 'minimalist_ad',
            customPromptHint: effectivePrompt,
          })
        : {
            approved: false,
            score: 1,
            issues: ['Pin image file is missing or unreadable.'],
            summary: 'Pin image file is missing or unreadable.',
            checkedWithAi: false,
          };
      res.json({ pin, report, regenerated: false });
    } catch (err) {
      res.status(500).json({ error: formatReadableAiError(err, 'AI quality inspection failed.') });
    }
  });

  app.post('/api/pins/:id/publish', requireOwnerAuth, async (req, res) => {
    const id = Number(req.params.id);
    const pin = getPinById(id);
    if (!pin) {
      res.status(404).json({ error: 'Pin not found.' });
      return;
    }

    if (pin.status !== 'approved' && pin.status !== 'failed') {
      res.status(400).json({ error: 'Pin must be approved before publishing to Pinterest.' });
      return;
    }

    const { boardId, boardName, skipQualityCheck } = (req.body || {}) as {
      boardId?: string;
      boardName?: string;
      skipQualityCheck?: boolean;
    };
    const settings = getAutomationSettings();
    let targetPin = pin;
    let autoFixed = false;
    let qualityReport = null;

    if (settings.autoQualityCheck !== false && !skipQualityCheck) {
      try {
        const qa = await ensurePinPassesQualityCheck(pin);
        targetPin = qa.pin;
        autoFixed = qa.regenerated;
        qualityReport = qa.report;
      } catch (err) {
        console.warn('[quality-check] Pre-publish inspection failed:', err instanceof Error ? err.message : err);
      }
    }

    const result = await publishPinToPinterest(targetPin, boardId, boardName);
    const updatedPin = getPinById(id);

    if (!result.success) {
      res.status(400).json({ error: result.error, pin: updatedPin, autoFixed, qualityReport });
      return;
    }

    res.json({
      success: true,
      pinterestPinId: result.pinterestPinId,
      pinterestUrl: result.pinterestUrl,
      publishedTitle: result.publishedTitle,
      titleConfirmed: result.titleConfirmed,
      titleWarning: result.titleWarning,
      pin: updatedPin,
      autoFixed,
      qualityReport,
    });
  });

  app.post('/api/pins/publish-all', requireOwnerAuth, async (req, res) => {
    const { includePending } = (req.body || {}) as { includePending?: boolean };
    const status = await getPinterestStatus(false);
    if (!status.connected) {
      res.status(400).json({ error: 'Connect your Pinterest account first before auto-publishing.' });
      return;
    }

    const targetStatuses = includePending ? ['approved', 'pending_approval'] : ['approved'];
    const placeholders = targetStatuses.map(() => '?').join(', ');
    const rows = db
      .prepare(`SELECT id FROM pins WHERE status IN (${placeholders}) ORDER BY id ASC`)
      .all(...targetStatuses) as { id: number }[];

    if (rows.length === 0) {
      res.status(400).json({ error: includePending ? 'No pending or approved pins to publish.' : 'No approved pins ready to publish.' });
      return;
    }

    const settings = getAutomationSettings();
    let publishedCount = 0;
    let failedCount = 0;
    let autoFixedCount = 0;
    const errors: string[] = [];
    const warnings: string[] = [];

    for (const row of rows) {
      let pin = getPinById(row.id);
      if (!pin) continue;
      const targetBoardId = pin.boardId || status.selectedBoardId;
      const targetBoardName = pin.boardName || status.selectedBoardName;
      if (!targetBoardId) {
        failedCount += 1;
        errors.push(`Pin #${pin.id} has no target Pinterest board.`);
        continue;
      }
      if (settings.autoQualityCheck !== false) {
        try {
          const qa = await ensurePinPassesQualityCheck(pin);
          pin = qa.pin;
          if (qa.regenerated) autoFixedCount += 1;
        } catch (err) {
          console.warn(`[quality-check] Batch pre-publish check error on pin #${pin.id}:`, err instanceof Error ? err.message : err);
        }
      }
      if (pin.status === 'pending_approval') {
        db.prepare(`UPDATE pins SET status = 'approved' WHERE id = ?`).run(pin.id);
      }
      const pubRes = await publishPinToPinterest(pin, targetBoardId, targetBoardName);
      if (pubRes.success) {
        publishedCount += 1;
        if (pubRes.titleWarning) {
          warnings.push(`Pin #${pin.id}: ${pubRes.titleWarning}`);
        }
      } else {
        failedCount += 1;
        if (pubRes.error) errors.push(`Pin #${pin.id}: ${pubRes.error}`);
      }
    }

    res.json({
      publishedCount,
      failedCount,
      autoFixedCount,
      errors,
      warnings,
    });
  });

  app.post('/api/pins/:id/verify-pinterest', requireOwnerAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const pin = getPinById(id);
      if (!pin) {
        res.status(404).json({ error: 'Pin not found.' });
        return;
      }
      const verification = await verifyAndRepairPublishedPinTitle(pin);
      res.json({
        ...verification,
        pin: getPinById(id),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to verify pin on Pinterest.' });
    }
  });

  app.delete('/api/pins/:id', requireOwnerAuth, (req, res) => {
    const id = Number(req.params.id);
    db.prepare(`DELETE FROM pins WHERE id = ?`).run(id);
    res.json({ deleted: true });
  });

  // Pinterest OAuth & Boards
  app.get('/api/pinterest/status', requireOwnerAuth, async (req, res) => {
    const includeBoards = req.query.boards === 'true';
    const status = await getPinterestStatus(includeBoards);
    res.json(status);
  });

  app.get('/api/pinterest/auth-url', requireOwnerAuth, (_req, res) => {
    try {
      const url = createPinterestAuthUrl();
      res.json({ url });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to construct Pinterest OAuth URL.' });
    }
  });

  const pinterestCallbackHandler = async (req: express.Request, res: express.Response) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';

    if (oauthError) {
      res.send(`<!doctype html><html><body style="font-family:sans-serif;padding:32px;background:#FAF6F2;color:#22181C;">
        <h2>Pinterest Authorization Cancelled</h2>
        <p>${escapeHtml(oauthError)}</p>
        <script>
          if (window.opener) {
            window.opener.postMessage({ type: 'PINTEREST_OAUTH_ERROR', error: ${JSON.stringify(oauthError)} }, '*');
            window.close();
          }
        </script>
      </body></html>`);
      return;
    }

    try {
      if (!code || !state) {
        throw new Error('Missing authorization code or state from Pinterest.');
      }
      const { username } = await exchangePinterestCode(code, state);
      res.send(`<!doctype html><html><body style="font-family:sans-serif;padding:32px;background:#FAF6F2;color:#22181C;">
        <h2>Pinterest Connected${username ? ` (@${escapeHtml(username)})` : ''}</h2>
        <p>Authorization successful. Redirecting back to BloomCraft Studio...</p>
        <p><a href="/?pinterest=connected" style="color:#C83E6B;font-weight:600;">Return to BloomCraft Studio</a></p>
        <script>
          if (window.opener) {
            window.opener.postMessage({ type: 'PINTEREST_OAUTH_SUCCESS' }, '*');
            window.close();
          } else {
            window.location.replace('/?pinterest=connected');
          }
        </script>
      </body></html>`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Pinterest authorization failed.';
      res.status(400).send(`<!doctype html><html><body style="font-family:sans-serif;padding:32px;background:#FAF6F2;color:#22181C;">
        <h2>Pinterest Connection Error</h2>
        <p>${escapeHtml(msg)}</p>
        <script>
          if (window.opener) {
            window.opener.postMessage({ type: 'PINTEREST_OAUTH_ERROR', error: ${JSON.stringify(msg)} }, '*');
          }
        </script>
      </body></html>`);
    }
  };

  app.get(['/api/pinterest/callback', '/api/pinterest/callback/'], pinterestCallbackHandler);

  app.get('/api/pinterest/boards', requireOwnerAuth, async (_req, res) => {
    try {
      const boards = await fetchPinterestBoards();
      res.json({ boards });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to fetch Pinterest boards.' });
    }
  });

  app.post('/api/pinterest/boards', requireOwnerAuth, async (req, res) => {
    try {
      const { name, description, privacy } = req.body as {
        name?: string;
        description?: string;
        privacy?: 'PUBLIC' | 'SECRET';
      };
      if (!name?.trim()) {
        res.status(400).json({ error: 'Board name is required.' });
        return;
      }
      const board = await createPinterestBoard(name, description || '', privacy === 'SECRET' ? 'SECRET' : 'PUBLIC');
      res.status(201).json({ board });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create Pinterest board.' });
    }
  });

  app.post('/api/pinterest/board', requireOwnerAuth, (req, res) => {
    const { boardId, boardName } = req.body as { boardId?: string; boardName?: string };
    if (!boardId || !boardName) {
      res.status(400).json({ error: 'Board ID and board name are required.' });
      return;
    }
    selectDefaultPinterestBoard(boardId, boardName);
    res.json({ selectedBoardId: boardId, selectedBoardName: boardName });
  });

  app.post('/api/pinterest/disconnect', requireOwnerAuth, (_req, res) => {
    disconnectPinterest();
    res.json({ disconnected: true });
  });

  // Daily Automation & Publishing Mode
  app.get('/api/automation', requireOwnerAuth, (_req, res) => {
    const settings = getAutomationSettings();
    if (settings.enabled) {
      checkAndRunDueSchedule().catch(() => {});
    }
    res.json({ settings, rotationQueue: getRotationQueue() });
  });

  app.put('/api/automation', requireOwnerAuth, (req, res) => {
    const body = req.body as Partial<{
      enabled: boolean;
      pinsPerDay: 1 | 2 | 3 | 4 | 5;
      scheduleTimingMode: ScheduleTimingMode;
      scheduledDate: string | null;
      scheduleDateMode: ScheduleDateMode;
      runTimeUtc: string;
      runTimesPkt: string[];
      timezoneLabel: string;
      publishingMode: 'manual' | 'auto';
      autoPublishConfirmed: boolean;
      preferredImageMode: ImageSourceMode;
      boardSelectionMode: BoardSelectionMode;
      autoQualityCheck: boolean;
      cloudflareModel: string;
      pollinationsModel: string;
      customImagePrompt: string | null;
      generatorCustomImagePrompt: string | null;
      scheduledProductId: number | null;
    }>;

    if (body.publishingMode === 'auto' && !body.autoPublishConfirmed && !getAutomationSettings().autoPublishConfirmed) {
      res.status(400).json({
        error: 'You must explicitly confirm Scheduled Publishing before enabling Scheduled Publishing Mode.',
      });
      return;
    }

    const updated = updateAutomationSettings(body);
    res.json({ settings: updated });
  });

  app.post('/api/automation/run-now', requireOwnerAuth, async (_req, res) => {
    const outcome = await runDailyAutomationCycle('manual');
    if (!outcome.ran && !outcome.result) {
      res.status(400).json({ error: outcome.summary });
      return;
    }
    res.json({ ...outcome, settings: getAutomationSettings() });
  });

  app.post('/api/automation/reset-rotation', requireOwnerAuth, (_req, res) => {
    resetPdfRotationCycle();
    res.json({ settings: getAutomationSettings(), rotationQueue: getRotationQueue() });
  });

  app.post('/api/automation/rotation-plan', requireOwnerAuth, (req, res) => {
    const body = (req.body || {}) as {
      orderIds?: number[];
      startProductId?: number | null;
    };
    const plan = setPdfRotationPlan({
      orderIds: Array.isArray(body.orderIds) ? body.orderIds : undefined,
      startProductId: body.startProductId,
    });
    res.json({
      plan,
      settings: getAutomationSettings(),
      rotationQueue: getRotationQueue(),
    });
  });

  app.all('/api/automation/tick', async (req, res) => {
    if (!isValidCronRequest(req)) {
      res.status(401).json({ error: 'Invalid or missing cron key.' });
      return;
    }
    try {
      const wait = req.query.wait === '1' || req.query.wait === 'true';
      if (wait) {
        const outcome = await checkAndRunDueSchedule();
        res.json({ ok: true, ...outcome, settings: getAutomationSettings() });
        return;
      }
      const tickOutcome = triggerDueScheduleTick();
      res.json({ ok: true, ...tickOutcome, settings: getAutomationSettings() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Scheduler tick failed.' });
    }
  });

  // History Log
  app.get('/api/history', requireOwnerAuth, (req, res) => {
    const limit = req.query.limit ? Math.min(250, Number(req.query.limit)) : 100;
    res.json({ history: listHistory(limit) });
  });

  // Public Privacy Policy & Terms of Service routes for Pinterest App Review
  app.get(['/privacy', '/privacy/'], (_req, res) => {
    res.type('html').send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Privacy Policy — BloomCraft Studio</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #FAF6F2; color: #22181C; margin: 0; padding: 40px 20px; line-height: 1.65; }
      main { max-width: 720px; margin: 0 auto; background: #FFFFFF; border: 1px solid #EAE0D8; border-radius: 16px; padding: 36px; }
      h1 { font-size: 28px; margin-top: 0; color: #22181C; }
      h2 { font-size: 18px; margin-top: 28px; color: #9D174D; }
      p, li { font-size: 15px; color: #47383D; }
      a { color: #C83E6B; }
      nav { margin-top: 28px; padding-top: 18px; border-top: 1px solid #EAE0D8; font-size: 14px; display: flex; gap: 18px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Privacy Policy — BloomCraft Studio</h1>
      <p><strong>Effective Date:</strong> December 10, 2026</p>
      <p>BloomCraft Studio ("the Application") is a creator-led workspace that helps digital printable and template creators prepare original vertical pin graphics, write descriptive titles and tags, review every pin creative before publication, and publish approved pins to boards they own using the official Pinterest API v5.</p>
      <h2>1. Information We Access</h2>
      <ul>
        <li><strong>Pinterest Account &amp; Boards:</strong> When you sign in and authorize the Application via Pinterest OAuth 2.0, we access your Pinterest username, profile image, and board list solely so you can choose which board receives your reviewed pins.</li>
        <li><strong>Pin Publishing:</strong> Only after your explicit action or opt-in creator schedule, the Application publishes 1000×1500 PNG pin graphics, titles, descriptions, and links to your own product listings onto the Pinterest board you select.</li>
        <li><strong>Shop Catalog Data:</strong> Product titles, descriptions, keywords, and mockup images you enter are stored in the Application's private database to help draft pin designs for your catalog.</li>
      </ul>
      <h2>2. Access Control, Token Storage &amp; Security</h2>
      <p>The workspace dashboard and API endpoints are protected by owner authentication. Pinterest OAuth access tokens and refresh tokens are stored strictly on the backend server and are never exposed to unauthenticated visitors, client scripts, or third parties. We never sell, rent, scrape, or share Pinterest user data.</p>
      <h2>3. Pinterest Policies &amp; Content Transparency</h2>
      <p>Creators remain responsible for reviewing all drafted titles, descriptions, AI-assisted artwork, and destination product URLs for accuracy, originality, and compliance with Pinterest Community Guidelines and AI content standards prior to publication.</p>
      <h2>4. Data Retention &amp; Revocation</h2>
      <p>You may disconnect your Pinterest account at any time inside the Application's Pinterest Connection page (which deletes stored tokens immediately) or revoke access directly from your Pinterest account security settings.</p>
      <h2>5. Contact</h2>
      <p>For questions or data deletion requests, contact: <a href="mailto:blackhorse676767@gmail.com">blackhorse676767@gmail.com</a></p>
      <nav>
        <a href="/">Back to BloomCraft Studio</a>
        <a href="/terms">Terms of Service</a>
      </nav>
    </main>
  </body>
</html>`);
  });

  app.get(['/terms', '/terms/'], (_req, res) => {
    res.type('html').send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Terms of Service — BloomCraft Studio</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #FAF6F2; color: #22181C; margin: 0; padding: 40px 20px; line-height: 1.65; }
      main { max-width: 720px; margin: 0 auto; background: #FFFFFF; border: 1px solid #EAE0D8; border-radius: 16px; padding: 36px; }
      h1 { font-size: 28px; margin-top: 0; color: #22181C; }
      h2 { font-size: 18px; margin-top: 28px; color: #9D174D; }
      p, li { font-size: 15px; color: #47383D; }
      a { color: #C83E6B; }
      nav { margin-top: 28px; padding-top: 18px; border-top: 1px solid #EAE0D8; font-size: 14px; display: flex; gap: 18px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Terms of Service — BloomCraft Studio</h1>
      <p><strong>Effective Date:</strong> December 10, 2026</p>
      <p>By accessing or using BloomCraft Studio ("the Application"), you agree to these Terms of Service.</p>
      <h2>1. Permitted Creator Use</h2>
      <p>BloomCraft Studio is intended for digital product creators and shop owners to design, organize, review, and publish pins linking to original listings and websites they own or are authorized to promote. You may not use the Application for spam, repetitive bulk posting, misleading affiliate redirects, or scraping third-party Pinterest content.</p>
      <h2>2. Account &amp; Pinterest Policy Compliance</h2>
      <ul>
        <li>You are solely responsible for securing your studio owner password and Pinterest account credentials.</li>
        <li>Every pin published through the Application must comply with the <a href="https://developers.pinterest.com/terms/" target="_blank" rel="noreferrer">Pinterest Developer Terms</a> and Pinterest Community Guidelines.</li>
        <li>You must review drafted headlines, descriptions, and graphics to ensure accurate representation of your digital products and proper disclosure when AI-generated imagery is used.</li>
      </ul>
      <h2>3. No Affiliation</h2>
      <p>BloomCraft Studio is an independent creator tool and is not endorsed by, sponsored by, or affiliated with Pinterest, Inc.</p>
      <h2>4. Termination &amp; Availability</h2>
      <p>The Application is provided "as is" without warranties of any kind. You may disconnect your Pinterest integration or cease using the Application at any time.</p>
      <h2>5. Contact</h2>
      <p>Questions regarding these Terms may be sent to <a href="mailto:blackhorse676767@gmail.com">blackhorse676767@gmail.com</a>.</p>
      <nav>
        <a href="/">Back to BloomCraft Studio</a>
        <a href="/privacy">Privacy Policy</a>
      </nav>
    </main>
  </body>
</html>`);
  });

  app.get('/logo.png', async (req, res) => {
    try {
      const candidates = [
        path.resolve(process.cwd(), 'src/assets/images/bloomcraft_app_logo_1796805695103.jpg'),
        path.resolve(process.cwd(), 'dist/src/assets/images/bloomcraft_app_logo_1796805695103.jpg'),
      ];
      const logoFile = candidates.find((p) => fs.existsSync(p));
      if (!logoFile) {
        res.status(404).json({ error: 'App logo not found.' });
        return;
      }
      const pngBuffer = await sharp(logoFile).resize(512, 512, { fit: 'cover' }).png().toBuffer();
      if (req.query.download === '1') {
        res.setHeader('Content-Disposition', 'attachment; filename="bloomcraft-app-logo.png"');
      }
      res.type('image/png').send(pngBuffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to serve app logo.' });
    }
  });

  // Mount Vite middleware in development or serve production build
  const isProduction =
    process.env.NODE_ENV === 'production' ||
    Boolean(process.env.RAILWAY_ENVIRONMENT) ||
    Boolean(process.env.RENDER);

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`BloomCraft Studio running on http://0.0.0.0:${PORT}`);
    startDailyScheduler();
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
