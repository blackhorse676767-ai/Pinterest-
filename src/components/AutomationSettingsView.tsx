import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, ArrowDown, ArrowUp, CalendarClock, Check, Copy, ExternalLink, Globe, ListOrdered, Play, RefreshCw, RotateCcw, Save, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import { api } from '../api';
import { CLOUDFLARE_MODEL_OPTIONS, POLLINATIONS_MODEL_OPTIONS } from '../modelCatalog';
import {
  clampCustomImagePrompt,
  countPromptWords,
  enforceWordLimitWhileTyping,
  MAX_CUSTOM_IMAGE_PROMPT_WORDS,
  UNIVERSAL_PLANNER_IMAGE_PROMPT,
} from '../promptLimits';
import {
  DEFAULT_TIMEZONE,
  formatCurrentWallTimeInZone,
  getNowPartsInZone,
  getTimeZoneFullDisplay,
  getTimeZoneShortLabel,
  getWorldTimeZoneOptions,
  resolveIanaTimeZone,
} from '../timezones';
import type {
  AutomationSettings,
  BoardSelectionMode,
  EtsyProduct,
  GeneratedPin,
  ImageSourceMode,
  PinCountMode,
  PinterestBoard,
  PublishingMode,
  ScheduleDateMode,
  ScheduleTimingMode,
} from '../types';

interface AutomationSettingsViewProps {
  settings: AutomationSettings | null;
  products?: EtsyProduct[];
  rotationQueue: EtsyProduct[];
  pinterestConnected: boolean;
  boards?: PinterestBoard[];
  selectedBoardId?: string | null;
  selectedBoardName?: string | null;
  onRefresh: () => Promise<void>;
  onRefreshPinterest?: () => Promise<void>;
  onOpenProducts?: () => void;
}

function formatDateTimeInZone(iso: string | null | undefined, fallback: string, timeZone: string): string {
  if (!iso) return fallback;
  const d = new Date(iso.endsWith('Z') || iso.includes('+') ? iso : `${iso}Z`);
  if (Number.isNaN(d.getTime())) return iso;
  const resolved = resolveIanaTimeZone(timeZone);
  const shortLabel = getTimeZoneShortLabel(resolved, d);
  return `${d.toLocaleString(undefined, {
    timeZone: resolved,
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })} ${shortLabel}`;
}

export function AutomationSettingsView({
  settings,
  products = [],
  rotationQueue,
  pinterestConnected,
  boards = [],
  selectedBoardId = null,
  selectedBoardName = null,
  onRefresh,
  onRefreshPinterest,
  onOpenProducts,
}: AutomationSettingsViewProps) {
  const DEFAULT_SPREAD_TIMES = ['11:00', '16:00', '21:00', '13:30', '18:30'];
  const padSpreadTimes = (raw?: string[]) =>
    DEFAULT_SPREAD_TIMES.map((fallback, idx) =>
      raw && typeof raw[idx] === 'string' && /^\d{2}:\d{2}$/.test(raw[idx].trim())
        ? raw[idx].trim()
        : fallback
    );

  const [enabled, setEnabled] = useState(settings?.enabled ?? false);
  const [pinsPerDay, setPinsPerDay] = useState<1 | 2 | 3 | 4 | 5>(settings?.pinsPerDay ?? 2);
  const [pinCountMode, setPinCountMode] = useState<PinCountMode>(settings?.pinCountMode ?? 'uniform');
  const [productPinCounts, setProductPinCounts] = useState<Record<string, 1 | 2 | 3 | 4 | 5>>(
    settings?.productPinCounts ?? {}
  );
  const [scheduleTimingMode, setScheduleTimingMode] = useState<ScheduleTimingMode>(
    settings?.scheduleTimingMode ?? 'single_batch'
  );
  const [scheduledDate, setScheduledDate] = useState<string>(settings?.scheduledDate ?? '');
  const [scheduleDateMode, setScheduleDateMode] = useState<ScheduleDateMode>(
    settings?.scheduleDateMode ?? 'daily_from_date'
  );
  const [runTimeUtc, setRunTimeUtc] = useState(settings?.runTimeUtc ?? '19:00');
  const [runTimesPkt, setRunTimesPkt] = useState<string[]>(() => padSpreadTimes(settings?.runTimesPkt));
  const [timeZone, setTimeZone] = useState<string>(() => resolveIanaTimeZone(settings?.timezoneLabel));
  const [tzSearch, setTzSearch] = useState('');
  const [publishingMode, setPublishingMode] = useState<PublishingMode>(settings?.publishingMode ?? 'manual');
  const [autoPublishConfirmed, setAutoPublishConfirmed] = useState(settings?.autoPublishConfirmed ?? false);
  const [preferredImageMode, setPreferredImageMode] = useState<ImageSourceMode>(
    settings?.preferredImageMode ?? 'editorial_composite'
  );
  const [cloudflareModel, setCloudflareModel] = useState<string>(settings?.cloudflareModel ?? '');
  const [pollinationsModel, setPollinationsModel] = useState<string>(settings?.pollinationsModel ?? '');
  const [customImagePrompt, setCustomImagePrompt] = useState<string>(settings?.customImagePrompt ?? '');
  const [scheduledProductId, setScheduledProductId] = useState<number | null>(settings?.scheduledProductId ?? null);
  const [boardSelectionMode, setBoardSelectionMode] = useState<BoardSelectionMode>(
    settings?.boardSelectionMode ?? 'smart'
  );
  const [autoQualityCheck, setAutoQualityCheck] = useState<boolean>(settings?.autoQualityCheck ?? true);
  const [defaultBoardId, setDefaultBoardId] = useState<string>(selectedBoardId ?? '');
  const [refreshingBoards, setRefreshingBoards] = useState(false);
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [resettingRotation, setResettingRotation] = useState(false);
  const [draftOrderIds, setDraftOrderIds] = useState<number[]>([]);
  const [startPostId, setStartPostId] = useState<string>('');
  const [sequenceInput, setSequenceInput] = useState<string>('');
  const [savingRotationPlan, setSavingRotationPlan] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingPrompt, setSavingPrompt] = useState(false);
  const [promptFeedback, setPromptFeedback] = useState<string | null>(null);
  const [runningNow, setRunningNow] = useState(false);
  const [copiedTick, setCopiedTick] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; message: string } | null>(null);
  const [latestBatch, setLatestBatch] = useState<{
    productName: string;
    boardName?: string | null;
    pins: GeneratedPin[];
  } | null>(null);

  const cronTickPath = settings?.cronKey
    ? `/api/automation/tick?key=${encodeURIComponent(settings.cronKey)}`
    : '/api/automation/tick';
  const cronTickUrl = typeof window !== 'undefined' ? `${window.location.origin}${cronTickPath}` : cronTickPath;

  const handleCopyTick = async () => {
    await navigator.clipboard.writeText(cronTickUrl);
    setCopiedTick(true);
    setTimeout(() => setCopiedTick(false), 2000);
  };

  const settingsConfigKey = useMemo(() => {
    if (!settings) return '';
    return JSON.stringify({
      enabled: settings.enabled,
      pinsPerDay: settings.pinsPerDay,
      pinCountMode: settings.pinCountMode ?? 'uniform',
      productPinCounts: settings.productPinCounts ?? {},
      scheduleTimingMode: settings.scheduleTimingMode ?? 'single_batch',
      scheduledDate: settings.scheduledDate ?? '',
      scheduleDateMode: settings.scheduleDateMode ?? 'daily_from_date',
      runTimeUtc: settings.runTimeUtc,
      runTimesPkt: settings.runTimesPkt ?? [],
      timezoneLabel: settings.timezoneLabel,
      publishingMode: settings.publishingMode,
      autoPublishConfirmed: settings.autoPublishConfirmed,
      preferredImageMode: settings.preferredImageMode,
      cloudflareModel: settings.cloudflareModel ?? '',
      pollinationsModel: settings.pollinationsModel ?? '',
      customImagePrompt: settings.customImagePrompt ?? '',
      scheduledProductId: settings.scheduledProductId ?? null,
      boardSelectionMode: settings.boardSelectionMode,
      autoQualityCheck: settings.autoQualityCheck ?? true,
    });
  }, [settings]);

  useEffect(() => {
    if (settings) {
      setEnabled(settings.enabled);
      setPinsPerDay(settings.pinsPerDay);
      setPinCountMode(settings.pinCountMode ?? 'uniform');
      setProductPinCounts(settings.productPinCounts ?? {});
      setScheduleTimingMode(settings.scheduleTimingMode ?? 'single_batch');
      setScheduledDate(settings.scheduledDate ?? '');
      setScheduleDateMode(settings.scheduleDateMode ?? 'daily_from_date');
      setRunTimeUtc(settings.runTimeUtc);
      if (settings.runTimesPkt && settings.runTimesPkt.length > 0) {
        setRunTimesPkt(padSpreadTimes(settings.runTimesPkt));
      }
      setTimeZone(resolveIanaTimeZone(settings.timezoneLabel));
      setPublishingMode(settings.publishingMode);
      setAutoPublishConfirmed(settings.autoPublishConfirmed);
      setPreferredImageMode(settings.preferredImageMode);
      setCloudflareModel(settings.cloudflareModel ?? '');
      setPollinationsModel(settings.pollinationsModel ?? '');
      setCustomImagePrompt(settings.customImagePrompt ?? '');
      setScheduledProductId(settings.scheduledProductId ?? null);
      setBoardSelectionMode(settings.boardSelectionMode);
      setAutoQualityCheck(settings.autoQualityCheck ?? true);
    }
    // Intentionally depend only on editable config signature so background status polls
    // never overwrite the user's unsaved form edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsConfigKey]);

  const worldTimeZones = useMemo(() => getWorldTimeZoneOptions(), []);
  const filteredTimeZones = useMemo(() => {
    const q = tzSearch.trim().toLowerCase();
    if (!q) return worldTimeZones;
    const matches = worldTimeZones.filter(
      (z) =>
        z.label.toLowerCase().includes(q) ||
        z.iana.toLowerCase().includes(q) ||
        z.shortLabel.toLowerCase().includes(q) ||
        z.offsetLabel.toLowerCase().includes(q)
    );
    const resolvedCurrent = resolveIanaTimeZone(timeZone);
    if (!matches.some((z) => z.iana === resolvedCurrent)) {
      const selected = worldTimeZones.find((z) => z.iana === resolvedCurrent);
      if (selected) return [selected, ...matches];
    }
    return matches;
  }, [worldTimeZones, tzSearch, timeZone]);

  const resolvedTimeZone = resolveIanaTimeZone(timeZone);
  const tzShort = getTimeZoneShortLabel(resolvedTimeZone);
  const tzFullDisplay = getTimeZoneFullDisplay(resolvedTimeZone);
  const currentWallTime = formatCurrentWallTimeInZone(resolvedTimeZone);
  const savedTimeZone = resolveIanaTimeZone(settings?.timezoneLabel ?? resolvedTimeZone);
  const savedTzShort = getTimeZoneShortLabel(savedTimeZone);

  useEffect(() => {
    if (selectedBoardId !== undefined) {
      setDefaultBoardId(selectedBoardId ?? '');
    }
  }, [selectedBoardId]);

  useEffect(() => {
    if (!settings?.enabled) return;
    const timer = window.setInterval(() => {
      onRefresh().catch(() => {
        // Ignore transient polling errors
      });
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [settings?.enabled, onRefresh]);

  const handleRefreshStatus = async () => {
    setRefreshingStatus(true);
    try {
      await onRefresh();
    } finally {
      setRefreshingStatus(false);
    }
  };

  const handleRefreshBoards = async () => {
    if (!onRefreshPinterest) return;
    setRefreshingBoards(true);
    try {
      await onRefreshPinterest();
    } finally {
      setRefreshingBoards(false);
    }
  };

  const handleSave = async () => {
    if (publishingMode === 'auto' && !autoPublishConfirmed) {
      setFeedback({
        type: 'error',
        message: 'Tick the confirmation checkbox inside Auto-Publish Automatically before saving.',
      });
      return;
    }

    setSaving(true);
    setFeedback(null);
    try {
      const normalizedDate = scheduledDate.trim() || null;
      const validIds = new Set(allProducts.map((p) => String(p.id)));
      const cleanedProductPinCounts: Record<string, 1 | 2 | 3 | 4 | 5> = {};
      for (const [k, v] of Object.entries(productPinCounts)) {
        if (allProducts.length === 0 || validIds.has(k)) {
          cleanedProductPinCounts[k] = v;
        }
      }
      await api.updateAutomation({
        enabled,
        pinsPerDay,
        pinCountMode,
        productPinCounts: cleanedProductPinCounts,
        scheduleTimingMode,
        scheduledDate: normalizedDate,
        scheduleDateMode,
        runTimeUtc,
        runTimesPkt,
        timezoneLabel: resolvedTimeZone,
        publishingMode,
        autoPublishConfirmed,
        preferredImageMode,
        boardSelectionMode,
        autoQualityCheck,
        cloudflareModel,
        pollinationsModel,
        customImagePrompt: clampCustomImagePrompt(customImagePrompt),
        scheduledProductId,
      });

      if (scheduledProductId) {
        const chosenProd = products.find((p) => p.id === scheduledProductId);
        if (chosenProd && !chosenProd.isActive) {
          await api.updateProduct(chosenProd.id, { isActive: true });
        }
      }

      if (pinterestConnected && defaultBoardId && defaultBoardId !== (selectedBoardId ?? '')) {
        const chosenBoard = boards.find((b) => b.id === defaultBoardId);
        if (chosenBoard) {
          await api.selectPinterestBoard(chosenBoard.id, chosenBoard.name);
        }
      }

      await onRefresh();
      if (onRefreshPinterest && pinterestConnected) {
        await onRefreshPinterest();
      }
      const activeTimingSummary =
        scheduleTimingMode === 'spread_times'
          ? `${pinsPerDay} separate times (${runTimesPkt.slice(0, pinsPerDay).join(', ')} ${tzShort})`
          : `${runTimeUtc} ${tzShort}`;
      const dateNote = scheduledDate.trim()
        ? scheduleDateMode === 'single_date'
          ? ` on ${scheduledDate.trim()} (one-time)`
          : ` starting ${scheduledDate.trim()}`
        : '';
      setFeedback({
        type: 'success',
        message:
          publishingMode === 'auto' && !enabled
            ? 'Auto-Publish saved. Turn on "Server-Side Daily Scheduler" above so it runs automatically on schedule.'
            : publishingMode === 'auto'
            ? `Auto-Publish active! Pins will generate and publish automatically at ${activeTimingSummary}${dateNote}.`
            : `Daily schedule${dateNote ? ` (${dateNote.trim()})` : ''} and board settings saved.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Unable to save settings.' });
    } finally {
      setSaving(false);
    }
  };

  const handleSavePromptOnly = async () => {
    const clamped = clampCustomImagePrompt(customImagePrompt);
    setSavingPrompt(true);
    setPromptFeedback(null);
    setFeedback(null);
    try {
      await api.updateAutomation({ customImagePrompt: clamped });
      setCustomImagePrompt(clamped);
      await onRefresh();
      setPromptFeedback(clamped ? 'Saved.' : 'Cleared.');
      setTimeout(() => setPromptFeedback(null), 2500);
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Unable to save prompt.' });
    } finally {
      setSavingPrompt(false);
    }
  };

  const handleDeletePromptOnly = async () => {
    setSavingPrompt(true);
    setPromptFeedback(null);
    setFeedback(null);
    try {
      await api.updateAutomation({ customImagePrompt: '' });
      setCustomImagePrompt('');
      await onRefresh();
      setPromptFeedback('Removed.');
      setTimeout(() => setPromptFeedback(null), 2500);
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Unable to remove prompt.' });
    } finally {
      setSavingPrompt(false);
    }
  };

  const handleLoadUniversalPrompt = () => {
    setCustomImagePrompt(UNIVERSAL_PLANNER_IMAGE_PROMPT);
    setPromptFeedback('Universal prompt loaded — click Save to keep.');
    setTimeout(() => setPromptFeedback(null), 3500);
  };

  const handleRunNow = async () => {
    setRunningNow(true);
    setFeedback(null);
    try {
      const res = await api.runAutomationNow();
      await onRefresh();
      if (res.result?.pins?.length) {
        setLatestBatch({
          productName: res.result.product.name,
          boardName: res.result.boardName,
          pins: res.result.pins,
        });
      }
      const batchWarnings = res.result?.warnings ?? [];
      setFeedback({
        type: batchWarnings.length > 0 ? 'error' : 'success',
        message: batchWarnings.length > 0 && !res.summary.includes(batchWarnings[0])
          ? `${res.summary} ${batchWarnings[0]}`
          : res.summary,
      });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Scheduled run failed.' });
    } finally {
      setRunningNow(false);
    }
  };

  const catalogActiveProducts = useMemo(() => {
    const base = (products.length > 0 ? products : rotationQueue).filter((p) => p.isActive);
    return [...base].sort((a, b) => a.id - b.id);
  }, [products, rotationQueue]);

  const catalogNumberById = useMemo(() => {
    const map = new Map<number, number>();
    catalogActiveProducts.forEach((p, idx) => map.set(p.id, idx + 1));
    return map;
  }, [catalogActiveProducts]);

  const savedOrderIds = useMemo(() => {
    const validSet = new Set(catalogActiveProducts.map((p) => p.id));
    const seen = new Set<number>();
    const ordered: number[] = [];
    for (const rawId of settings?.rotationOrderIds ?? []) {
      const id = Number(rawId);
      if (validSet.has(id) && !seen.has(id)) {
        ordered.push(id);
        seen.add(id);
      }
    }
    for (const p of catalogActiveProducts) {
      if (!seen.has(p.id)) {
        ordered.push(p.id);
      }
    }
    return ordered;
  }, [catalogActiveProducts, settings?.rotationOrderIds]);

  const savedOrderKey = savedOrderIds.join(',');
  const activeCatalogKey = catalogActiveProducts.map((p) => p.id).join(',');

  useEffect(() => {
    setDraftOrderIds(savedOrderIds);
    const numMap = new Map<number, number>();
    catalogActiveProducts.forEach((p, idx) => numMap.set(p.id, idx + 1));
    setSequenceInput(
      savedOrderIds
        .map((id) => numMap.get(id))
        .filter((n): n is number => n !== undefined)
        .join(', ')
    );
  }, [savedOrderKey, activeCatalogKey]);

  const currentNextQueueId = rotationQueue[0]?.id ?? null;
  useEffect(() => {
    if (currentNextQueueId !== null) {
      setStartPostId(String(currentNextQueueId));
    } else if (catalogActiveProducts[0]) {
      setStartPostId(String(catalogActiveProducts[0].id));
    } else {
      setStartPostId('');
    }
  }, [currentNextQueueId, activeCatalogKey]);

  const hasCustomSavedOrder = (settings?.rotationOrderIds?.length ?? 0) > 0;
  const hasUnsavedOrder = draftOrderIds.join(',') !== savedOrderKey;

  const formatOrderNumbers = (ids: number[]) =>
    ids
      .map((id) => catalogNumberById.get(id))
      .filter((n): n is number => n !== undefined)
      .join(', ');

  const handleResetRotation = async () => {
    setResettingRotation(true);
    setFeedback(null);
    try {
      await api.resetRotationCycle();
      await onRefresh();
      setFeedback({
        type: 'success',
        message: hasCustomSavedOrder
          ? 'Rotation cycle reset. Next scheduled run will start cleanly from the first post in your saved sequence.'
          : 'PDF rotation cycle reset. Next scheduled run will start cleanly from PDF #1.',
      });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Failed to reset rotation cycle.' });
    } finally {
      setResettingRotation(false);
    }
  };

  const handleSetStartPost = async (targetProductId?: number) => {
    const chosenId = targetProductId ?? (startPostId ? Number(startPostId) : NaN);
    if (!Number.isFinite(chosenId)) return;
    const chosenProd = catalogActiveProducts.find((p) => p.id === chosenId);
    if (!chosenProd) return;
    setSavingRotationPlan(true);
    setFeedback(null);
    try {
      await api.setRotationPlan({
        orderIds: draftOrderIds.length > 0 ? draftOrderIds : undefined,
        startProductId: chosenId,
      });
      await onRefresh();
      const num = catalogNumberById.get(chosenId);
      setFeedback({
        type: 'success',
        message: `Cycle will start from ${num ? `#${num} ` : ''}"${chosenProd.name}", continue in order (${formatOrderNumbers(draftOrderIds)}), and repeat automatically.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Failed to set start post.' });
    } finally {
      setSavingRotationPlan(false);
    }
  };

  const handleMoveOrderItem = (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= draftOrderIds.length) return;
    const next = [...draftOrderIds];
    const [moved] = next.splice(index, 1);
    next.splice(targetIdx, 0, moved);
    setDraftOrderIds(next);
    setSequenceInput(formatOrderNumbers(next));
  };

  const handleSaveCustomOrder = async () => {
    if (draftOrderIds.length === 0) return;
    setSavingRotationPlan(true);
    setFeedback(null);
    try {
      await api.setRotationPlan({ orderIds: draftOrderIds });
      await onRefresh();
      setFeedback({
        type: 'success',
        message: `Rotation order saved (${formatOrderNumbers(draftOrderIds)}). It will continue in this order and repeat automatically.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Failed to save rotation order.' });
    } finally {
      setSavingRotationPlan(false);
    }
  };

  const handleApplySequenceNumbers = async () => {
    const tokens = sequenceInput
      .split(/[\s,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    const chosenIds: number[] = [];
    const seen = new Set<number>();
    const invalidTokens: string[] = [];

    for (const token of tokens) {
      const cleaned = token.replace(/^#/, '');
      const num = Number(cleaned);
      if (!Number.isInteger(num) || num < 1 || num > catalogActiveProducts.length) {
        invalidTokens.push(token);
        continue;
      }
      const prod = catalogActiveProducts[num - 1];
      if (prod && !seen.has(prod.id)) {
        chosenIds.push(prod.id);
        seen.add(prod.id);
      }
    }

    if (invalidTokens.length > 0) {
      setFeedback({
        type: 'error',
        message: `Invalid post number(s): ${invalidTokens.join(', ')}. Use numbers from 1 to ${catalogActiveProducts.length}.`,
      });
      return;
    }

    if (chosenIds.length === 0) {
      setFeedback({
        type: 'error',
        message: `Enter post numbers separated by commas (for example: ${catalogActiveProducts.length >= 3 ? '3, 1, 2' : '1, 2'}).`,
      });
      return;
    }

    // Append any active products left out of the typed list so every post stays in the repeating cycle
    for (const prod of catalogActiveProducts) {
      if (!seen.has(prod.id)) {
        chosenIds.push(prod.id);
        seen.add(prod.id);
      }
    }

    setSavingRotationPlan(true);
    setFeedback(null);
    try {
      setDraftOrderIds(chosenIds);
      setSequenceInput(formatOrderNumbers(chosenIds));
      setStartPostId(String(chosenIds[0]));
      await api.setRotationPlan({
        orderIds: chosenIds,
        startProductId: chosenIds[0],
      });
      await onRefresh();
      const firstProd = catalogActiveProducts.find((p) => p.id === chosenIds[0]);
      setFeedback({
        type: 'success',
        message: `Rotation updated! Starting at #${catalogNumberById.get(chosenIds[0])} "${firstProd?.name ?? ''}" and continuing in order ${formatOrderNumbers(chosenIds)} (auto-repeats).`,
      });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Failed to apply rotation sequence.' });
    } finally {
      setSavingRotationPlan(false);
    }
  };

  const handleResetDefaultOrder = async () => {
    setSavingRotationPlan(true);
    setFeedback(null);
    try {
      await api.setRotationPlan({
        orderIds: [],
        startProductId: catalogActiveProducts[0]?.id ?? null,
      });
      await onRefresh();
      setFeedback({
        type: 'success',
        message: `Rotation order reset to default (${formatOrderNumbers(catalogActiveProducts.map((p) => p.id))}) starting from #1.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Failed to reset rotation order.' });
    } finally {
      setSavingRotationPlan(false);
    }
  };

  const todayInZone = getNowPartsInZone(resolvedTimeZone).dateStr;
  const allProducts = products.length > 0 ? products : rotationQueue;
  const activeDefaultBoardName =
    boards.find((b) => b.id === defaultBoardId)?.name || selectedBoardName || null;
  const nextProduct =
    (scheduledProductId ? allProducts.find((p) => p.id === scheduledProductId) : null) ??
    rotationQueue[0] ??
    null;
  const nextBoardPreview = (() => {
    if (!pinterestConnected) return 'Connect Pinterest first';
    if (boardSelectionMode === 'default_only') {
      return activeDefaultBoardName || 'No default board selected';
    }
    if (nextProduct?.boardName) {
      return `${nextProduct.boardName} (Product board)`;
    }
    if (boardSelectionMode === 'smart') {
      const publicCount = boards.filter((b) => (b.privacy || 'PUBLIC').toUpperCase() !== 'SECRET').length;
      if (publicCount > 0) {
        return `Smart match (${publicCount} public ${publicCount === 1 ? 'board' : 'boards'}${
          activeDefaultBoardName ? ` · fallback: ${activeDefaultBoardName}` : ''
        })`;
      }
      return activeDefaultBoardName || 'No board selected';
    }
    return activeDefaultBoardName || 'No default board selected';
  })();

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        <section className="lg:col-span-7 rounded-xl border border-[#EAE0D8] bg-white p-6 space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#EFE6DF] pb-4">
            <div>
              <h2 className="font-display text-xl font-semibold text-[#22181C]">Daily Schedule & Publishing</h2>
              <p className="mt-1 text-sm text-[#6B5860]">
                Configure how many pin concepts are prepared daily on the server and whether pins wait for approval or publish on your schedule.
              </p>
            </div>
            <button
              type="button"
              onClick={handleRunNow}
              disabled={runningNow || !nextProduct}
              className="inline-flex items-center gap-2 rounded-lg border border-[#C83E6B] bg-[#FDF2F6] px-3.5 py-2 text-xs font-semibold text-[#9D174D] hover:bg-[#FCE4ED] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Play className="h-3.5 w-3.5" />
              {runningNow ? 'Running Daily Batch...' : 'Run Daily Batch Now'}
            </button>
          </div>

          {feedback && (
            <div
              className={`rounded-xl border px-4 py-3 text-xs font-medium ${
                feedback.type === 'error'
                  ? 'border-[#F5C2D1] bg-[#FDF2F5] text-[#9D174D]'
                  : 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]'
              }`}
            >
              {feedback.message}
            </div>
          )}

          {latestBatch && latestBatch.pins.length > 0 && (
            <div className="rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-[#22181C]">
                    Latest Automatic Batch ({latestBatch.pins.length} {latestBatch.pins.length === 1 ? 'Pin' : 'Pins'})
                  </div>
                  <div className="text-[11px] text-[#6B5860]">
                    Product: {latestBatch.productName}
                    {latestBatch.boardName ? ` · Board: ${latestBatch.boardName}` : ''}
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {latestBatch.pins.map((pin) => (
                  <div key={pin.id} className="overflow-hidden rounded-lg border border-[#EAE0D8] bg-white">
                    <div className="aspect-[2/3] w-full bg-[#F5EDE6] overflow-hidden">
                      <img
                        src={pin.imagePath}
                        alt={pin.seoTitle}
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <div className="p-3 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wide text-[#8C7A80]">
                        <span className="truncate">{pin.styleName || pin.conceptName}</span>
                        <span className={pin.status === 'published' ? 'text-[#15803D]' : 'text-[#B45309]'}>
                          {pin.status === 'published' ? 'Published' : 'Awaiting Approval'}
                        </span>
                      </div>
                      <div className="text-xs font-semibold text-[#22181C] leading-snug">
                        {pin.seoTitle}
                      </div>
                      {pin.headlineOverlay && (
                        <div className="text-[11px] text-[#6B5860] truncate">
                          On-image title: {pin.headlineOverlay}
                        </div>
                      )}
                      {pin.publishError && (
                        <div className="text-[11px] text-[#B45309] leading-snug">
                          {pin.publishError}
                        </div>
                      )}
                      {pin.pinterestUrl && (
                        <a
                          href={pin.pinterestUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 pt-0.5 text-[11px] font-semibold text-[#C83E6B] hover:underline"
                        >
                          View on Pinterest <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {!nextProduct && (
            <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[#F5C2D1] bg-[#FDF2F5] px-4 py-3 text-xs text-[#9D174D]">
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">No active product in rotation queue</div>
                  <p className="mt-0.5">
                    Daily automation cannot generate or publish pins while <strong>Next Product in Queue</strong> is{' '}
                    <strong>None</strong>. Add at least 1 active product in <strong>Product Library</strong> (if you
                    redeployed on Railway without a mounted Volume, your database resets on deploy).
                  </p>
                </div>
              </div>
              {onOpenProducts && (
                <button
                  type="button"
                  onClick={onOpenProducts}
                  className="rounded-lg bg-[#C83E6B] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#B0305B] shrink-0"
                >
                  Open Product Library
                </button>
              )}
            </div>
          )}

          {/* AI Image Quality Guard Switch */}
          <div className="flex items-center justify-between gap-4 rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-4">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="h-4 w-4 text-[#15803D] shrink-0 mt-0.5" />
              <div>
                <div className="text-sm font-semibold text-[#22181C]">AI Image & PDF Rotation Guard (Pre-Publish Check)</div>
                <p className="text-xs text-[#6B5860]">
                  Verifies PDF rotation order (Day 1 → PDF 1, Day 2 → PDF 2, repeating automatically with no duplicates) and inspects every pin image with Gemini Vision—auto-regenerating flawed images before publishing.
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoQualityCheck}
              onClick={() => setAutoQualityCheck(!autoQualityCheck)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                autoQualityCheck ? 'bg-[#15803D]' : 'bg-[#D6C7BF]'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                  autoQualityCheck ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          {/* Scheduler Active Switch */}
          <div className="flex items-center justify-between gap-4 rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-4">
            <div>
              <div className="text-sm font-semibold text-[#22181C]">Server-Side Daily Scheduler</div>
              <p className="text-xs text-[#6B5860]">
                Selects the next product daily, picks fresh random pages from uploaded PDFs, and renders realistic AI lifestyle tablet photography with your exact PDF screen and strict quality checks.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              onClick={() => setEnabled(!enabled)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                enabled ? 'bg-[#C83E6B]' : 'bg-[#D6C7BF]'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                  enabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          {enabled && (publishingMode !== 'auto' || !autoPublishConfirmed) && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F3D0DC] bg-[#FDF6F8] px-4 py-3 text-xs text-[#9D174D]">
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  Scheduler is set to <strong>Manual Approval</strong>, so pins will generate into Awaiting Approval instead of publishing automatically at your scheduled time.
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPublishingMode('auto');
                  setAutoPublishConfirmed(true);
                }}
                className="rounded-lg bg-[#C83E6B] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#B0305B] shrink-0"
              >
                Enable Auto-Publish Now
              </button>
            </div>
          )}

          {/* Pins per day & Timing Mode */}
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold text-[#22181C]">Daily Pin Volume</label>
                <div className="mt-2 grid grid-cols-5 gap-1 rounded-lg bg-[#F5EDE6] p-1">
                  {([1, 2, 3, 4, 5] as const).map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setPinsPerDay(n)}
                      className={`rounded-md px-1.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                        pinsPerDay === n ? 'bg-white text-[#22181C] shadow-xs' : 'text-[#6B5860] hover:text-[#22181C]'
                      }`}
                    >
                      {n} / Day
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#22181C]">Daily Timing Pattern</label>
                <div className="mt-2 flex items-center gap-1 rounded-lg bg-[#F5EDE6] p-1">
                  <button
                    type="button"
                    onClick={() => setScheduleTimingMode('single_batch')}
                    className={`flex-1 rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                      scheduleTimingMode === 'single_batch'
                        ? 'bg-white text-[#22181C] shadow-xs'
                        : 'text-[#6B5860]'
                    }`}
                  >
                    Same Time (Batch)
                  </button>
                  <button
                    type="button"
                    onClick={() => setScheduleTimingMode('spread_times')}
                    className={`flex-1 rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                      scheduleTimingMode === 'spread_times'
                        ? 'bg-white text-[#22181C] shadow-xs'
                        : 'text-[#6B5860]'
                    }`}
                  >
                    {pinsPerDay === 1 ? '1 Custom Time' : `${pinsPerDay} Different Times`}
                  </button>
                </div>
              </div>
            </div>

            {/* Pin Count Rule: Same for All vs Custom per Product */}
            <div className="rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <label className="block text-xs font-semibold text-[#22181C]">Pins per Product Rule</label>
                  <p className="text-[11px] text-[#6B5860]">
                    Use the same pin count for every product in the cycle, or set a custom pin count for specific products.
                  </p>
                </div>
                {pinCountMode === 'custom_per_product' && (() => {
                  const visibleIds = new Set(allProducts.map((p) => String(p.id)));
                  const visibleCount = Object.keys(productPinCounts).filter((id) => visibleIds.has(id)).length;
                  return visibleCount > 0 ? (
                    <button
                      type="button"
                      onClick={() => setProductPinCounts({})}
                      className="text-[11px] font-semibold text-[#C83E6B] hover:underline shrink-0"
                    >
                      Clear Custom ({visibleCount})
                    </button>
                  ) : null;
                })()}
              </div>

              <div className="flex items-center gap-1 rounded-lg bg-[#EFE6DE] p-1">
                <button
                  type="button"
                  onClick={() => setPinCountMode('uniform')}
                  className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                    pinCountMode === 'uniform'
                      ? 'bg-white text-[#22181C] shadow-xs'
                      : 'text-[#6B5860] hover:text-[#22181C]'
                  }`}
                >
                  Same for All Products ({pinsPerDay} {pinsPerDay === 1 ? 'Pin' : 'Pins'})
                </button>
                <button
                  type="button"
                  onClick={() => setPinCountMode('custom_per_product')}
                  className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                    pinCountMode === 'custom_per_product'
                      ? 'bg-white text-[#22181C] shadow-xs'
                      : 'text-[#6B5860] hover:text-[#22181C]'
                  }`}
                >
                  Custom per Product
                </button>
              </div>

              {pinCountMode === 'custom_per_product' && (
                <div className="space-y-2.5">
                  {scheduleTimingMode === 'spread_times' && (
                    <div className="rounded-lg border border-[#F3D0DC] bg-[#FDF6F8] px-3 py-2 text-[11px] text-[#9D174D]">
                      Per-product custom pin counts apply in <strong>Same Time (Batch)</strong> mode (and when clicking Run Now). In Spread Times mode, each scheduled time slot posts 1 pin.
                    </div>
                  )}
                  {allProducts.length === 0 ? (
                    <div className="rounded-lg border border-[#E5D7CE] bg-white px-3 py-2.5 text-xs text-[#6B5860]">
                      Add products in your Product Library to assign custom pin counts.
                    </div>
                  ) : (
                    <div className="max-h-64 overflow-y-auto rounded-lg border border-[#E5D7CE] bg-white divide-y divide-[#F2E9E2]">
                      {allProducts.map((p) => {
                        const override = productPinCounts[String(p.id)];
                        return (
                          <div
                            key={p.id}
                            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-xs font-semibold text-[#22181C]">{p.name}</div>
                              <div className="text-[10px] text-[#6B5860]">
                                {p.isActive ? 'Active' : 'Paused'} · {override ? `Custom: ${override} ${override === 1 ? 'pin' : 'pins'}` : `Uses default (${pinsPerDay} ${pinsPerDay === 1 ? 'pin' : 'pins'})`}
                              </div>
                            </div>
                            <select
                              aria-label={`Pin count for ${p.name}`}
                              value={override ? String(override) : ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setProductPinCounts((prev) => {
                                  const next = { ...prev };
                                  if (!val) {
                                    delete next[String(p.id)];
                                  } else {
                                    const num = Number(val);
                                    if (num === 1 || num === 2 || num === 3 || num === 4 || num === 5) {
                                      next[String(p.id)] = num;
                                    }
                                  }
                                  return next;
                                });
                              }}
                              className="w-36 rounded-md border border-[#DFD2C8] bg-[#FCF9F6] px-2.5 py-1.5 text-xs font-medium text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                            >
                              <option value="">Default ({pinsPerDay} {pinsPerDay === 1 ? 'pin' : 'pins'})</option>
                              <option value="1">1 pin</option>
                              <option value="2">2 pins</option>
                              <option value="3">3 pins</option>
                              <option value="4">4 pins</option>
                              <option value="5">5 pins</option>
                            </select>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <p className="text-[11px] text-[#6B5860]">
                    Products left on <strong>Default</strong> automatically use your global <strong>{pinsPerDay} {pinsPerDay === 1 ? 'pin' : 'pins'}</strong> setting. Click <strong>Save Schedule Settings</strong> below to apply changes.
                  </p>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="schedule-timezone-select" className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#22181C]">
                  <Globe className="h-3.5 w-3.5 text-[#C83E6B]" />
                  Schedule Time Zone (Country / Region)
                </label>
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="font-mono text-[11px] tabular-nums text-[#6B5860]">
                    Current time: {currentWallTime}
                  </span>
                  {resolvedTimeZone !== DEFAULT_TIMEZONE && (
                    <button
                      type="button"
                      onClick={() => {
                        setTimeZone(DEFAULT_TIMEZONE);
                        setTzSearch('');
                      }}
                      className="text-[11px] font-semibold text-[#C83E6B] hover:underline"
                    >
                      Reset to Pakistan (PKT)
                    </button>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <input
                  type="search"
                  value={tzSearch}
                  onChange={(e) => setTzSearch(e.target.value)}
                  placeholder="Search country, city, or UTC (e.g. Pakistan, USA, UK, Dubai, India)..."
                  className="sm:col-span-5 rounded-lg border border-[#DFD2C8] bg-white px-3 py-2 text-xs text-[#22181C] placeholder:text-[#9A8890] focus:border-[#C83E6B] focus:outline-none"
                />
                <select
                  id="schedule-timezone-select"
                  value={resolvedTimeZone}
                  onChange={(e) => setTimeZone(e.target.value)}
                  className="sm:col-span-7 rounded-lg border border-[#DFD2C8] bg-white px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                >
                  {filteredTimeZones.map((tz) => (
                    <option key={tz.iana} value={tz.iana}>
                      {tz.label}
                    </option>
                  ))}
                </select>
              </div>
              <p className="text-[11px] text-[#6B5860]">
                Default saved zone is <strong>Pakistan Time (PKT, UTC+5)</strong>. Pick any world time zone above and click Save Schedule Settings to switch.
              </p>
            </div>

            {scheduleTimingMode === 'single_batch' ? (
              <div className="rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-3.5">
                <label className="block text-xs font-semibold text-[#22181C]">
                  Daily Run Time ({tzShort})
                </label>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <input
                    type="time"
                    value={runTimeUtc}
                    onChange={(e) => setRunTimeUtc(e.target.value)}
                    className="w-44 rounded-lg border border-[#DFD2C8] bg-white px-3.5 py-2 font-mono text-sm text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                  />
                  <span className="text-xs text-[#6B5860]">
                    Posts {pinsPerDay === 1 ? '1 pin' : `all ${pinsPerDay} pins together`} at {runTimeUtc} {tzShort} ({tzFullDisplay}).
                  </span>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#22181C]">
                    {pinsPerDay === 1 ? 'Daily Posting Time' : `${pinsPerDay} Daily Posting Times`} ({tzShort})
                  </span>
                  <span className="text-[11px] text-[#6B5860]">
                    Posts 1 pin automatically at {pinsPerDay === 1 ? 'the scheduled' : 'each scheduled'} {tzShort} time
                  </span>
                </div>
                <div
                  className={`grid grid-cols-1 gap-3 ${
                    pinsPerDay >= 4
                      ? 'sm:grid-cols-2 lg:grid-cols-3'
                      : pinsPerDay === 3
                      ? 'sm:grid-cols-3'
                      : pinsPerDay === 2
                      ? 'sm:grid-cols-2'
                      : 'sm:grid-cols-1'
                  }`}
                >
                  {Array.from({ length: pinsPerDay }, (_, idx) => {
                    const slotDoneToday = (settings?.todayCompletedSlots ?? []).includes(idx);
                    return (
                      <div key={idx} className="rounded-lg border border-[#E5D7CE] bg-white p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-[11px] font-semibold text-[#22181C]">
                            Pin #{idx + 1} Time
                          </label>
                          {slotDoneToday && (
                            <span className="text-[10px] font-semibold text-[#15803D]">Done today</span>
                          )}
                        </div>
                        <input
                          type="time"
                          value={runTimesPkt[idx] ?? '12:00'}
                          onChange={(e) => {
                            const next = [...runTimesPkt];
                            next[idx] = e.target.value;
                            setRunTimesPkt(next);
                          }}
                          className="mt-1.5 w-full rounded-md border border-[#DFD2C8] bg-[#FCF9F6] px-2.5 py-1.5 font-mono text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="schedule-date-input" className="text-xs font-semibold text-[#22181C]">
                  Schedule Date (Optional · {tzShort})
                </label>
                {scheduledDate && (
                  <button
                    type="button"
                    onClick={() => setScheduledDate('')}
                    className="text-[11px] font-semibold text-[#C83E6B] hover:underline"
                  >
                    Use Every Day (Clear)
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  id="schedule-date-input"
                  type="date"
                  min={todayInZone}
                  value={scheduledDate}
                  onChange={(e) => setScheduledDate(e.target.value)}
                  className="w-44 rounded-lg border border-[#DFD2C8] bg-white px-3.5 py-2 font-mono text-sm text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                />
                <span className="text-xs text-[#6B5860]">
                  {scheduledDate
                    ? scheduleDateMode === 'single_date'
                      ? `One-time run only on ${scheduledDate} ${tzShort} (pauses after posting).`
                      : `Starts on ${scheduledDate} ${tzShort}, then repeats every day.`
                    : 'No date locked — runs daily automatically.'}
                </span>
              </div>
              {scheduledDate && (
                <div className="flex items-center gap-1 rounded-lg bg-[#EFE6DE] p-1">
                  <button
                    type="button"
                    onClick={() => setScheduleDateMode('daily_from_date')}
                    className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                      scheduleDateMode === 'daily_from_date'
                        ? 'bg-white text-[#22181C] shadow-xs'
                        : 'text-[#6B5860]'
                    }`}
                  >
                    Start Daily From Date
                  </button>
                  <button
                    type="button"
                    onClick={() => setScheduleDateMode('single_date')}
                    className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                      scheduleDateMode === 'single_date'
                        ? 'bg-white text-[#22181C] shadow-xs'
                        : 'text-[#6B5860]'
                    }`}
                  >
                    Run Only On This Date
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Product Queue Selection */}
          <div className="rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-[#22181C]">Next Product in Queue</label>
              {onOpenProducts && (
                <button
                  type="button"
                  onClick={onOpenProducts}
                  className="text-[11px] font-semibold text-[#C83E6B] hover:underline"
                >
                  Manage Products
                </button>
              )}
            </div>
            {allProducts.length > 0 ? (
              <>
                <select
                  value={scheduledProductId ? String(scheduledProductId) : ''}
                  onChange={(e) => setScheduledProductId(e.target.value ? Number(e.target.value) : null)}
                  className="w-full rounded-lg border border-[#DFD2C8] bg-white px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                >
                  <option value="">Auto Fair Rotation (cycles all active products equally)</option>
                  {allProducts.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.name} ({p.isActive ? 'Active' : 'Paused'} · {p.promotionCount} promotions)
                    </option>
                  ))}
                </select>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6B5860]">
                  <span>
                    {scheduledProductId ? (
                      'Automation is pinned to the selected product on every scheduled run.'
                    ) : rotationQueue.length > 0 ? (
                      <>
                        Round-robin cycle:{' '}
                        <strong>
                          {Math.min(
                            (settings?.rotationCycleUsedIds ?? []).filter((id) =>
                              rotationQueue.some((p) => p.id === id)
                            ).length,
                            rotationQueue.length
                          )}
                          /{rotationQueue.length}
                        </strong>{' '}
                        PDFs done this cycle · Next: <strong>&quot;{rotationQueue[0].name}&quot;</strong> (auto-repeats cleanly when finished).
                      </>
                    ) : (
                      'All products are currently paused — select one above and save to activate it.'
                    )}
                  </span>
                  {!scheduledProductId && rotationQueue.length > 1 && (settings?.rotationCycleUsedIds?.length ?? 0) > 0 && (
                    <button
                      type="button"
                      disabled={resettingRotation}
                      onClick={handleResetRotation}
                      className="text-[11px] font-semibold text-[#C83E6B] hover:underline disabled:opacity-50 shrink-0"
                    >
                      {resettingRotation ? 'Resetting...' : 'Restart Cycle'}
                    </button>
                  )}
                </div>

                {!scheduledProductId && catalogActiveProducts.length > 0 && (
                  <div className="mt-3 rounded-lg border border-[#E5D7CE] bg-white p-3 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#22181C]">
                        <ListOrdered className="h-3.5 w-3.5 text-[#C83E6B]" />
                        Manual Cycle Start &amp; Continue Order
                      </div>
                      {hasCustomSavedOrder && (
                        <button
                          type="button"
                          disabled={savingRotationPlan}
                          onClick={handleResetDefaultOrder}
                          className="text-[11px] font-semibold text-[#8C7A80] hover:text-[#C83E6B] hover:underline disabled:opacity-50"
                        >
                          Default (1, 2, 3...)
                        </button>
                      )}
                    </div>

                    {/* Row 1: Choose Start Post */}
                    <div className="space-y-1">
                      <label htmlFor="rotation-start-post-select" className="block text-[11px] font-semibold text-[#5C4950]">
                        Start Cycle From (Next Post)
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          id="rotation-start-post-select"
                          value={startPostId}
                          onChange={(e) => setStartPostId(e.target.value)}
                          className="min-w-[180px] flex-1 rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-2.5 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                        >
                          {catalogActiveProducts.map((p, idx) => (
                            <option key={p.id} value={String(p.id)}>
                              #{idx + 1} · {p.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={savingRotationPlan || !startPostId}
                          onClick={() => handleSetStartPost()}
                          className="rounded-lg border border-[#C83E6B] bg-[#FDF2F6] px-3 py-1.5 text-[11px] font-semibold text-[#9D174D] hover:bg-[#FCE4ED] disabled:opacity-50 shrink-0"
                        >
                          {savingRotationPlan ? 'Saving...' : 'Set Start Post'}
                        </button>
                      </div>
                    </div>

                    {/* Row 2: Type Number Sequence */}
                    {catalogActiveProducts.length > 1 && (
                      <div className="space-y-1">
                        <label htmlFor="rotation-sequence-input" className="block text-[11px] font-semibold text-[#5C4950]">
                          Continue Order (Type Post Numbers)
                        </label>
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            id="rotation-sequence-input"
                            type="text"
                            value={sequenceInput}
                            onChange={(e) => setSequenceInput(e.target.value)}
                            placeholder={`e.g. ${catalogActiveProducts.length >= 3 ? '3, 1, 2' : '2, 1'}`}
                            className="min-w-[180px] flex-1 rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-2.5 py-1.5 font-mono text-xs text-[#22181C] placeholder:text-[#9A8890] focus:border-[#C83E6B] focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={savingRotationPlan}
                            onClick={handleApplySequenceNumbers}
                            className="rounded-lg bg-[#C83E6B] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#B0305B] disabled:opacity-50 shrink-0"
                          >
                            Apply Order
                          </button>
                        </div>
                        <p className="text-[10px] text-[#7D6A71]">
                          Type numbers from 1 to {catalogActiveProducts.length} (e.g. 3, 1, 2). Starts at the first number, continues in that order, and repeats automatically.
                        </p>
                      </div>
                    )}

                    {/* Row 3: Interactive Numbered Step List */}
                    <div className="space-y-1.5">
                      {draftOrderIds.map((id, idx) => {
                        const prod = catalogActiveProducts.find((p) => p.id === id);
                        if (!prod) return null;
                        const catalogNum = catalogNumberById.get(id) ?? idx + 1;
                        const isNext = rotationQueue[0]?.id === prod.id;
                        return (
                          <div
                            key={prod.id}
                            className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                              isNext
                                ? 'border-[#C83E6B] bg-[#FDF2F6]'
                                : 'border-[#EDE2DA] bg-[#FCF9F6]'
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              <span className="font-mono text-[10px] font-semibold text-[#8C7A80] shrink-0">
                                Step {idx + 1}
                              </span>
                              <span className="font-mono text-[11px] font-semibold text-[#9D174D] shrink-0">
                                #{catalogNum}
                              </span>
                              <span className="truncate font-medium text-[#22181C]">{prod.name}</span>
                              {isNext && (
                                <span className="text-[10px] font-semibold text-[#C83E6B] shrink-0">
                                  · Next
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {!isNext && (
                                <button
                                  type="button"
                                  disabled={savingRotationPlan}
                                  onClick={() => handleSetStartPost(prod.id)}
                                  className="rounded border border-[#DEC8D0] bg-white px-2 py-0.5 text-[10px] font-semibold text-[#9D174D] hover:bg-[#FCE4ED] disabled:opacity-50"
                                >
                                  Start Here
                                </button>
                              )}
                              {draftOrderIds.length > 1 && (
                                <>
                                  <button
                                    type="button"
                                    disabled={idx === 0 || savingRotationPlan}
                                    onClick={() => handleMoveOrderItem(idx, -1)}
                                    aria-label={`Move ${prod.name} up`}
                                    className="rounded border border-[#DFD2C8] bg-white p-1 text-[#5C4950] hover:bg-[#F5EDE6] disabled:opacity-30"
                                  >
                                    <ArrowUp className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={idx === draftOrderIds.length - 1 || savingRotationPlan}
                                    onClick={() => handleMoveOrderItem(idx, 1)}
                                    aria-label={`Move ${prod.name} down`}
                                    className="rounded border border-[#DFD2C8] bg-white p-1 text-[#5C4950] hover:bg-[#F5EDE6] disabled:opacity-30"
                                  >
                                    <ArrowDown className="h-3 w-3" />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Row 4: Footer actions & repeat note */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <span className="text-[10px] text-[#7D6A71]">
                        Repeats automatically in this exact order after all active posts finish.
                      </span>
                      {hasUnsavedOrder && (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={savingRotationPlan}
                            onClick={() => {
                              setDraftOrderIds(savedOrderIds);
                              setSequenceInput(formatOrderNumbers(savedOrderIds));
                            }}
                            className="text-[11px] font-semibold text-[#7D6A71] hover:underline disabled:opacity-50"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={savingRotationPlan}
                            onClick={handleSaveCustomOrder}
                            className="rounded-lg bg-[#C83E6B] px-3 py-1 text-[11px] font-semibold text-white hover:bg-[#B0305B] disabled:opacity-50"
                          >
                            {savingRotationPlan ? 'Saving...' : 'Save Sequence'}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#6B5860]">
                <span>No PDF products saved yet. Add a product first to populate the daily queue.</span>
                {onOpenProducts && (
                  <button
                    type="button"
                    onClick={onOpenProducts}
                    className="rounded-lg border border-[#DEC8D0] bg-white px-3 py-1.5 text-[11px] font-semibold text-[#9D174D] hover:bg-[#FDF2F6]"
                  >
                    Add Product
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Preferred Image Mode */}
          <div>
            <label className="block text-xs font-semibold text-[#22181C]">Scheduled Pin Image Engine</label>
            <div className="mt-2 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
              <button
                type="button"
                onClick={() => setPreferredImageMode('original_photo')}
                className={`rounded-xl border p-3 text-left text-xs transition-colors ${
                  preferredImageMode === 'original_photo'
                    ? 'border-[#C83E6B] bg-[#FDF2F6]'
                    : 'border-[#EAE0D8] bg-[#FCF9F6]'
                }`}
              >
                <div className="font-semibold text-[#22181C]">Original Photo</div>
                <div className="mt-0.5 text-[#6B5860]">Same photo · AI titles only</div>
              </button>
              <button
                type="button"
                onClick={() => setPreferredImageMode('editorial_composite')}
                className={`rounded-xl border p-3 text-left text-xs transition-colors ${
                  preferredImageMode === 'editorial_composite'
                    ? 'border-[#C83E6B] bg-[#FDF2F6]'
                    : 'border-[#EAE0D8] bg-[#FCF9F6]'
                }`}
              >
                <div className="font-semibold text-[#22181C]">Editorial 1000×1500</div>
                <div className="mt-0.5 text-[#6B5860]">Your product image + AI copy</div>
              </button>
              <button
                type="button"
                onClick={() => setPreferredImageMode('pollinations_ai')}
                className={`rounded-xl border p-3 text-left text-xs transition-colors ${
                  preferredImageMode === 'pollinations_ai'
                    ? 'border-[#C83E6B] bg-[#FDF2F6]'
                    : 'border-[#EAE0D8] bg-[#FCF9F6]'
                }`}
              >
                <div className="font-semibold text-[#22181C]">Pollinations AI</div>
                <div className="mt-0.5 text-[#6B5860]">Flux / reference scene + screen</div>
              </button>
              <button
                type="button"
                onClick={() => setPreferredImageMode('cloudflare_ai')}
                className={`rounded-xl border p-3 text-left text-xs transition-colors ${
                  preferredImageMode === 'cloudflare_ai'
                    ? 'border-[#C83E6B] bg-[#FDF2F6]'
                    : 'border-[#EAE0D8] bg-[#FCF9F6]'
                }`}
              >
                <div className="font-semibold text-[#22181C]">Cloudflare AI</div>
                <div className="mt-0.5 text-[#6B5860]">Workers AI scene + your product</div>
              </button>
              <button
                type="button"
                onClick={() => setPreferredImageMode('gemini_ai')}
                className={`rounded-xl border p-3 text-left text-xs transition-colors ${
                  preferredImageMode === 'gemini_ai'
                    ? 'border-[#C83E6B] bg-[#FDF2F6]'
                    : 'border-[#EAE0D8] bg-[#FCF9F6]'
                }`}
              >
                <div className="font-semibold text-[#22181C]">Gemini AI</div>
                <div className="mt-0.5 text-[#6B5860]">Requires billed Gemini image key</div>
              </button>
            </div>

            {preferredImageMode === 'original_photo' && (
              <div className="mt-3 rounded-xl border border-[#DFC9D1] bg-[#FDF6F8] p-3 text-xs text-[#7F1D47]">
                <strong>Same Photo Schedule Active:</strong> Every scheduled run picks a product photo, uses AI only to analyze that photo and write a unique SEO title, description, keywords, and hashtags, and publishes the <strong>exact same photo</strong> to Pinterest without creating a new image.
              </div>
            )}

            {preferredImageMode === 'cloudflare_ai' && (
              <div className="mt-3 rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-3 space-y-1.5">
                <label className="block text-xs font-semibold text-[#22181C]">Scheduled Cloudflare AI Model</label>
                <select
                  value={cloudflareModel}
                  onChange={(e) => setCloudflareModel(e.target.value)}
                  className="w-full rounded-lg border border-[#DFD2C8] bg-white px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                >
                  {CLOUDFLARE_MODEL_OPTIONS.map((opt) => (
                    <option key={opt.id || 'auto'} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {preferredImageMode === 'pollinations_ai' && (
              <div className="mt-3 rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-3 space-y-1.5">
                <label className="block text-xs font-semibold text-[#22181C]">Scheduled Pollinations AI Model</label>
                <select
                  value={pollinationsModel}
                  onChange={(e) => setPollinationsModel(e.target.value)}
                  className="w-full rounded-lg border border-[#DFD2C8] bg-white px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                >
                  {POLLINATIONS_MODEL_OPTIONS.map((opt) => (
                    <option key={opt.id || 'auto'} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="mt-3 rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-3 space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label htmlFor="auto-custom-image-prompt" className="block text-xs font-semibold text-[#22181C]">
                      Automatic Custom AI Image Prompt (Optional)
                    </label>
                    <span className="text-[10px] font-medium text-[#7D6A72]">
                      {countPromptWords(customImagePrompt)} / {MAX_CUSTOM_IMAGE_PROMPT_WORDS.toLocaleString()} words
                    </span>
                  </div>
                  <p className="text-[11px] text-[#6B5860]">
                    Up to {MAX_CUSTOM_IMAGE_PROMPT_WORDS.toLocaleString()} words. Save or remove this prompt anytime without changing your other automation settings.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {promptFeedback && (
                    <span className="text-[11px] font-semibold text-[#15803D]">{promptFeedback}</span>
                  )}
                  {customImagePrompt.trim() !== UNIVERSAL_PLANNER_IMAGE_PROMPT.trim() && (
                    <button
                      type="button"
                      onClick={handleLoadUniversalPrompt}
                      disabled={savingPrompt || saving}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#22181C] hover:bg-[#FCF9F6] disabled:opacity-45"
                    >
                      <RotateCcw className="h-3 w-3 text-[#C83E6B]" />
                      Load Universal
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleSavePromptOnly}
                    disabled={savingPrompt || saving || !customImagePrompt.trim()}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#22181C] hover:bg-[#FCF9F6] disabled:opacity-45"
                  >
                    <Save className="h-3 w-3 text-[#C83E6B]" />
                    Save
                  </button>
                  {(customImagePrompt.trim() || (settings?.customImagePrompt ?? '').trim()) && (
                    <button
                      type="button"
                      onClick={handleDeletePromptOnly}
                      disabled={savingPrompt || saving}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#F3D0DC] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#B91C1C] hover:bg-[#FDF2F6] disabled:opacity-45"
                    >
                      <Trash2 className="h-3 w-3" />
                      Remove
                    </button>
                  )}
                </div>
              </div>
              <textarea
                id="auto-custom-image-prompt"
                rows={4}
                value={customImagePrompt}
                onChange={(e) => setCustomImagePrompt(enforceWordLimitWhileTyping(e.target.value))}
                disabled={savingPrompt}
                placeholder="Optional: describe how scheduled & Run Now AI images should look (e.g., cozy oak desk, warm sunlight, matcha mug). Leave blank for varied automatic styles."
                className="w-full rounded-lg border border-[#DFD2C8] bg-white px-3 py-2 text-xs leading-relaxed text-[#22181C] placeholder:text-[#9A8890] focus:border-[#C83E6B] focus:outline-none disabled:opacity-60"
              />
            </div>
          </div>

          {/* Board Selection Strategy */}
          <div className="space-y-3 border-t border-[#EFE6DF] pt-5">
            <div>
              <label className="block text-xs font-semibold text-[#22181C]">Pinterest Board Selection in Automation</label>
              <p className="mt-0.5 text-xs text-[#6B5860]">
                Choose how daily automation decides which Pinterest board receives each product&apos;s pins.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <button
                type="button"
                onClick={() => setBoardSelectionMode('smart')}
                className={`rounded-xl border p-3 text-left text-xs transition-colors ${
                  boardSelectionMode === 'smart'
                    ? 'border-[#C83E6B] bg-[#FDF2F6]'
                    : 'border-[#EAE0D8] bg-[#FCF9F6]'
                }`}
              >
                <div className="font-semibold text-[#22181C]">Smart Match + Default</div>
                <div className="mt-1 text-[#6B5860]">
                  Uses product board first, else matches best public board, else default board.
                </div>
              </button>

              <button
                type="button"
                onClick={() => setBoardSelectionMode('product_then_default')}
                className={`rounded-xl border p-3 text-left text-xs transition-colors ${
                  boardSelectionMode === 'product_then_default'
                    ? 'border-[#C83E6B] bg-[#FDF2F6]'
                    : 'border-[#EAE0D8] bg-[#FCF9F6]'
                }`}
              >
                <div className="font-semibold text-[#22181C]">Product → Default</div>
                <div className="mt-1 text-[#6B5860]">
                  Uses product&apos;s assigned board if set, otherwise always uses Default Board.
                </div>
              </button>

              <button
                type="button"
                onClick={() => setBoardSelectionMode('default_only')}
                className={`rounded-xl border p-3 text-left text-xs transition-colors ${
                  boardSelectionMode === 'default_only'
                    ? 'border-[#C83E6B] bg-[#FDF2F6]'
                    : 'border-[#EAE0D8] bg-[#FCF9F6]'
                }`}
              >
                <div className="font-semibold text-[#22181C]">Single Default Board</div>
                <div className="mt-1 text-[#6B5860]">
                  Sends every automated batch directly to the Default Board below.
                </div>
              </button>
            </div>

            <div className="rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-semibold text-[#22181C]">
                  {boardSelectionMode === 'default_only' ? 'Default Automation Board' : 'Fallback / Default Board'}
                </label>
                {pinterestConnected && onRefreshPinterest && (
                  <button
                    type="button"
                    onClick={handleRefreshBoards}
                    disabled={refreshingBoards}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#C83E6B] hover:underline"
                  >
                    <RefreshCw className={`h-3 w-3 ${refreshingBoards ? 'animate-spin' : ''}`} />
                    Refresh Boards
                  </button>
                )}
              </div>

              {pinterestConnected ? (
                boards.length > 0 ? (
                  <select
                    value={defaultBoardId}
                    onChange={(e) => setDefaultBoardId(e.target.value)}
                    className="w-full rounded-lg border border-[#DFD2C8] bg-white px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                  >
                    <option value="">Select a default Pinterest board...</option>
                    {boards.map((board) => (
                      <option key={board.id} value={board.id}>
                        {board.name} ({board.privacy} · {board.pinCount} pins)
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="text-xs text-[#6B5860]">
                    {selectedBoardName
                      ? `Current default board: ${selectedBoardName}. Click Refresh Boards to view all boards.`
                      : 'No boards loaded yet. Click Refresh Boards or create one in Pinterest Connection.'}
                  </div>
                )
              ) : (
                <div className="text-xs text-[#6B5860]">
                  Connect your Pinterest account in the Pinterest Connection tab to pick your boards.
                </div>
              )}
            </div>
          </div>

          {/* Publishing Modes */}
          <div className="space-y-3 border-t border-[#EFE6DF] pt-5">
            <label className="block text-xs font-semibold text-[#22181C]">Publishing Mode (Manual vs. Auto-Publish)</label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setPublishingMode('manual')}
                className={`rounded-xl border p-4 text-left transition-colors ${
                  publishingMode === 'manual'
                    ? 'border-[#C83E6B] bg-[#FDF2F6]'
                    : 'border-[#EAE0D8] bg-[#FCF9F6]'
                }`}
              >
                <div className="text-xs font-semibold text-[#22181C]">Manual Approval Mode</div>
                <p className="mt-1 text-xs text-[#6B5860]">
                  Daily pins wait in the Design Gallery until you preview and approve them.
                </p>
              </button>

              <button
                type="button"
                onClick={() => setPublishingMode('auto')}
                className={`rounded-xl border p-4 text-left transition-colors ${
                  publishingMode === 'auto'
                    ? 'border-[#C83E6B] bg-[#FDF2F6]'
                    : 'border-[#EAE0D8] bg-[#FCF9F6]'
                }`}
              >
                <div className="text-xs font-semibold text-[#22181C]">Auto-Publish Automatically</div>
                <p className="mt-1 text-xs text-[#6B5860]">
                  Automatically generates and publishes pins straight to Pinterest on schedule—no manual approval needed.
                </p>
              </button>
            </div>

            {publishingMode === 'auto' && (
              <div className="rounded-xl border border-[#F3D0DC] bg-[#FDF6F8] p-4 space-y-3">
                <div className="flex items-start gap-2 text-xs text-[#9D174D]">
                  <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>
                    {pinterestConnected
                      ? 'Confirm below to publish pins automatically to your Pinterest board without waiting in Awaiting Approval.'
                      : 'Connect your Pinterest account and select a board first; otherwise pins will safely wait in Awaiting Approval.'}
                  </span>
                </div>
                <label className="flex items-start gap-2.5 text-xs font-medium text-[#22181C] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoPublishConfirmed}
                    onChange={(e) => setAutoPublishConfirmed(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-[#DFD2C8] text-[#C83E6B] focus:ring-[#C83E6B]"
                  />
                  Yes, automatically publish daily pins to Pinterest without manual review.
                </label>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#EFE0E6] bg-white px-3 py-2 text-xs">
                  <span className="text-[#57454C]">
                    Daily Scheduler:{' '}
                    <strong className={enabled ? 'text-[#15803D]' : 'text-[#B45309]'}>
                      {enabled
                        ? `${
                            scheduleTimingMode === 'spread_times'
                              ? `${runTimesPkt.slice(0, pinsPerDay).join(', ')} ${tzShort}`
                              : `${runTimeUtc} ${tzShort}`
                          }${
                            scheduledDate
                              ? ` · ${
                                  scheduleDateMode === 'single_date'
                                    ? `Once on ${scheduledDate}`
                                    : `From ${scheduledDate}`
                                }`
                              : ''
                          }`
                        : 'Paused'}
                    </strong>
                  </span>
                  {!enabled && (
                    <button
                      type="button"
                      onClick={() => setEnabled(true)}
                      className="rounded-md bg-[#C83E6B] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#B0305B]"
                    >
                      Turn Scheduler On
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="flex justify-end border-t border-[#EFE6DF] pt-4">
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="rounded-lg bg-[#C83E6B] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#B0305B] disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Schedule Settings'}
            </button>
          </div>
        </section>

        {/* Right Summary Panel */}
        <aside className="lg:col-span-5 space-y-5">
          <div className="rounded-xl border border-[#EAE0D8] bg-white p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#22181C]">
                <CalendarClock className="h-4 w-4 text-[#C83E6B]" />
                Schedule Status
              </div>
              <button
                type="button"
                onClick={handleRefreshStatus}
                disabled={refreshingStatus}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#C83E6B] hover:underline disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${refreshingStatus ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>
            <dl className="divide-y divide-[#F2EAE4] text-xs">
              <div className="flex justify-between gap-2 py-2">
                <dt className="text-[#6B5860] shrink-0">Active Time Zone</dt>
                <dd className="text-right font-medium text-[#22181C] truncate max-w-[230px]">
                  {getTimeZoneFullDisplay(savedTimeZone)}
                </dd>
              </div>
              <div className="flex justify-between py-2">
                <dt className="text-[#6B5860]">Next Scheduled Run</dt>
                <dd className="font-mono tabular-nums text-[#22181C]">
                  {formatDateTimeInZone(settings?.nextScheduledAt, 'Paused', savedTimeZone)}
                </dd>
              </div>
              {settings?.scheduledDate && (
                <div className="flex justify-between gap-2 py-2">
                  <dt className="text-[#6B5860] shrink-0">Schedule Date</dt>
                  <dd className="font-mono text-[11px] tabular-nums text-[#22181C] text-right">
                    {settings.scheduledDate} (
                    {settings.scheduleDateMode === 'single_date' ? 'One-time' : 'Daily start'})
                  </dd>
                </div>
              )}
              {scheduleTimingMode === 'spread_times' && (
                <div className="flex justify-between gap-2 py-2">
                  <dt className="text-[#6B5860] shrink-0">Daily Time Slots</dt>
                  <dd className="font-mono text-[11px] tabular-nums text-[#22181C] text-right">
                    {(settings?.todayCompletedSlots ?? []).length}/{pinsPerDay} today ·{' '}
                    {runTimesPkt.slice(0, pinsPerDay).join(', ')} {tzShort}
                  </dd>
                </div>
              )}
              <div className="flex justify-between py-2">
                <dt className="text-[#6B5860]">Last Run</dt>
                <dd className="font-mono tabular-nums text-[#22181C]">
                  {formatDateTimeInZone(settings?.lastRunAt, 'Never', savedTimeZone)}
                </dd>
              </div>
              <div className="flex justify-between gap-2 py-2">
                <dt className="text-[#6B5860] shrink-0">Next Product in Queue</dt>
                <dd
                  className={`font-medium truncate max-w-[200px] ${
                    !nextProduct ? 'text-[#B91C1C]' : 'text-[#22181C]'
                  }`}
                >
                  {nextProduct?.name || 'None (Add active product)'}
                </dd>
              </div>
              <div className="flex justify-between gap-2 py-2">
                <dt className="text-[#6B5860] shrink-0">Next Board Target</dt>
                <dd className="font-medium text-[#22181C] truncate max-w-[220px] text-right">
                  {nextBoardPreview}
                </dd>
              </div>
            </dl>
            {settings?.lastRunSummary && (
              <p
                className={`rounded-lg p-3 text-xs ${
                  settings.lastRunSummary.startsWith('Error:')
                    ? 'border border-[#F5C2D1] bg-[#FDF2F5] text-[#9D174D]'
                    : 'bg-[#FAF6F2] text-[#57454C]'
                }`}
              >
                {settings.lastRunSummary}
              </p>
            )}
          </div>

          <div className="rounded-xl border border-[#EAE0D8] bg-white p-5 space-y-3">
            <h3 className="font-display text-base font-semibold text-[#22181C]">Free Plan Wake-Up Cron</h3>
            <p className="text-xs leading-relaxed text-[#6B5860]">
              If Railway puts your app to sleep on the Free tier, add this URL to a free scheduler like{' '}
              <a
                href="https://cron-job.org"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-[#C83E6B] hover:underline"
              >
                cron-job.org <ExternalLink className="h-3 w-3" />
              </a>{' '}
              and set it to run <strong>every 5 minutes</strong> so Railway wakes up promptly and publishes on time without timing out:
            </p>
            <div className="flex items-center gap-2 rounded-lg border border-[#EAE0D8] bg-[#FAF6F2] p-2">
              <code className="flex-1 truncate font-mono text-[11px] text-[#22181C]">{cronTickUrl}</code>
              <button
                type="button"
                onClick={handleCopyTick}
                className="inline-flex items-center gap-1 rounded border border-[#DFD2C8] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#22181C] hover:bg-[#F2EAE2] shrink-0"
              >
                {copiedTick ? <Check className="h-3 w-3 text-[#15803D]" /> : <Copy className="h-3 w-3" />}
                {copiedTick ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

