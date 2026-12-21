import { useEffect, useMemo, useState, type ChangeEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CalendarClock,
  Camera,
  CheckCircle2,
  Clock,
  ExternalLink,
  FolderOpen,
  ImagePlus,
  Link2,
  Loader2,
  PackagePlus,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  RotateCcw,
  Save,
  Search,
  Send,
  Shuffle,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import {
  DEFAULT_TIMEZONE,
  getNowPartsInZone,
  getTimeZoneFullDisplay,
  getTimeZoneShortLabel,
  getWorldTimeZoneOptions,
  resolveIanaTimeZone,
} from '../timezones';
import type {
  AutomationSettings,
  EtsyProduct,
  PhotoBoardMatchingMode,
  PhotoOrderMode,
  PhotoPinAnalysisSummary,
  PhotoPinCampaignMode,
  PhotoPinFramingMode,
  PhotoRotationCampaign,
  PhotoRotationOrder,
  PinterestBoard,
  ScheduledPhotoPin,
} from '../types';

const MAX_PRODUCT_PHOTOS = 30;

interface PhotoPinStudioViewProps {
  products: EtsyProduct[];
  boards: PinterestBoard[];
  pinterestConnected: boolean;
  selectedBoardId: string | null;
  selectedBoardName: string | null;
  automation: AutomationSettings | null;
  onRefreshAll: () => Promise<void>;
  onGoToPinterest: () => void;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Unable to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function formatScheduledMoment(
  isoUtc: string | null,
  timeZone: string,
  fallbackDate: string,
  fallbackTime: string
): string {
  const resolved = resolveIanaTimeZone(timeZone);
  const shortTz = getTimeZoneShortLabel(resolved);
  if (!isoUtc) return `${fallbackDate} ${fallbackTime} ${shortTz}`;
  const d = new Date(isoUtc);
  if (Number.isNaN(d.getTime())) return `${fallbackDate} ${fallbackTime} ${shortTz}`;
  return `${d.toLocaleString(undefined, {
    timeZone: resolved,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })} ${getTimeZoneShortLabel(resolved, d)}`;
}

interface PhotoPinCardProps {
  pin: ScheduledPhotoPin;
  boards: PinterestBoard[];
  pinterestConnected: boolean;
  defaultTimeZone: string;
  worldTimeZones: ReturnType<typeof getWorldTimeZoneOptions>;
  onUpdated: (updated: ScheduledPhotoPin) => void;
  onDeleted: (id: number) => void;
  onNotify: (msg: { type: 'success' | 'error'; text: string }) => void;
  onRefreshAll: () => Promise<void>;
}

function PhotoPinCard({
  pin,
  boards,
  pinterestConnected,
  defaultTimeZone,
  worldTimeZones,
  onUpdated,
  onDeleted,
  onNotify,
  onRefreshAll,
}: PhotoPinCardProps) {
  const [seoTitle, setSeoTitle] = useState(pin.seoTitle);
  const [seoDescription, setSeoDescription] = useState(pin.seoDescription);
  const [headlineOverlay, setHeadlineOverlay] = useState(pin.headlineOverlay);
  const [framingMode, setFramingMode] = useState<PhotoPinFramingMode>(pin.framingMode);
  const [etsyUrl, setEtsyUrl] = useState(pin.etsyUrl);
  const [boardId, setBoardId] = useState(pin.boardId ?? '');
  const [scheduledDate, setScheduledDate] = useState(pin.scheduledDate);
  const [scheduledTime, setScheduledTime] = useState(pin.scheduledTime);
  const [timezoneLabel, setTimezoneLabel] = useState(
    resolveIanaTimeZone(pin.timezoneLabel || defaultTimeZone)
  );
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setSeoTitle(pin.seoTitle);
    setSeoDescription(pin.seoDescription);
    setHeadlineOverlay(pin.headlineOverlay);
    setFramingMode(pin.framingMode);
    setEtsyUrl(pin.etsyUrl);
    setBoardId(pin.boardId ?? '');
    setScheduledDate(pin.scheduledDate);
    setScheduledTime(pin.scheduledTime);
    setTimezoneLabel(resolveIanaTimeZone(pin.timezoneLabel || defaultTimeZone));
  }, [pin, defaultTimeZone]);

  const pinTz = resolveIanaTimeZone(timezoneLabel || pin.timezoneLabel || defaultTimeZone);
  const pinTzShort = getTimeZoneShortLabel(pinTz);
  const isPublished = pin.status === 'published';
  const isScheduled = pin.status === 'scheduled';
  const isFailed = pin.status === 'failed';

  const hasUnsavedChanges =
    seoTitle !== pin.seoTitle ||
    seoDescription !== pin.seoDescription ||
    headlineOverlay !== pin.headlineOverlay ||
    framingMode !== pin.framingMode ||
    etsyUrl !== pin.etsyUrl ||
    boardId !== (pin.boardId ?? '') ||
    scheduledDate !== pin.scheduledDate ||
    scheduledTime !== pin.scheduledTime ||
    pinTz !== resolveIanaTimeZone(pin.timezoneLabel || defaultTimeZone);

  const chosenBoard = boards.find((b) => b.id === boardId);
  const activeBoardName = chosenBoard?.name || (boardId === pin.boardId ? pin.boardName : null) || null;

  const handleSave = async (nextStatus?: 'draft' | 'scheduled') => {
    setSaving(true);
    try {
      if (nextStatus === 'scheduled') {
        if (!pinterestConnected) {
          throw new Error('Connect your Pinterest account first before scheduling auto-publish.');
        }
        if (!boardId && !pin.boardId) {
          throw new Error('Choose a Pinterest board on this pin before scheduling it.');
        }
        if (!scheduledDate || !scheduledTime) {
          throw new Error('Set both schedule date and time for this pin.');
        }
      }
      const res = await api.updatePhotoPin(pin.id, {
        seoTitle,
        seoDescription,
        headlineOverlay,
        framingMode,
        etsyUrl,
        boardId: boardId || null,
        boardName: chosenBoard?.name ?? (boardId === pin.boardId ? pin.boardName : null),
        scheduledDate,
        scheduledTime,
        timezoneLabel: pinTz,
        ...(nextStatus ? { status: nextStatus } : {}),
      });
      onUpdated(res.pin);
      onNotify({
        type: 'success',
        text:
          nextStatus === 'scheduled'
            ? `Scheduled "${res.pin.seoTitle}" → ${res.pin.boardName || 'Selected Board'} on ${res.pin.scheduledDate} at ${res.pin.scheduledTime} ${pinTzShort}.`
            : nextStatus === 'draft'
            ? `Moved "${res.pin.seoTitle}" back to Draft.`
            : 'Separate pin schedule & details saved.',
      });
      await onRefreshAll();
    } catch (err) {
      onNotify({ type: 'error', text: err instanceof Error ? err.message : 'Unable to save pin changes.' });
    } finally {
      setSaving(false);
    }
  };

  const handlePublishNow = async () => {
    setPublishing(true);
    try {
      if (hasUnsavedChanges) {
        await api.updatePhotoPin(pin.id, {
          seoTitle,
          seoDescription,
          headlineOverlay,
          framingMode,
          etsyUrl,
          boardId: boardId || null,
          boardName: chosenBoard?.name ?? (boardId === pin.boardId ? pin.boardName : null),
          scheduledDate,
          scheduledTime,
          timezoneLabel: pinTz,
        });
      }
      const res = await api.publishPhotoPin(
        pin.id,
        boardId || undefined,
        activeBoardName || undefined
      );
      onUpdated(res.pin);
      onNotify({
        type: res.titleWarning ? 'error' : 'success',
        text: res.titleWarning
          ? res.titleWarning
          : `Published "${res.publishedTitle || res.pin.seoTitle}" to board "${res.pin.boardName || activeBoardName || 'Pinterest'}"!`,
      });
      await onRefreshAll();
    } catch (err) {
      onNotify({ type: 'error', text: err instanceof Error ? err.message : 'Failed to publish pin.' });
    } finally {
      setPublishing(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await api.deletePhotoPin(pin.id);
      onDeleted(pin.id);
      onNotify({ type: 'success', text: 'Photo pin deleted.' });
      await onRefreshAll();
    } catch (err) {
      onNotify({ type: 'error', text: err instanceof Error ? err.message : 'Unable to delete photo pin.' });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <article className="rounded-xl border border-[#EAE0D8] bg-white overflow-hidden grid grid-cols-1 md:grid-cols-12">
      <div className="md:col-span-4 lg:col-span-3 bg-[#FAF6F2] p-3 flex flex-col items-center justify-between border-b md:border-b-0 md:border-r border-[#EFE6DF]">
        <div className="w-full max-w-[220px] aspect-[2/3] rounded-lg overflow-hidden border border-[#EAE0D8] bg-white shadow-xs">
          <img
            src={pin.pinImagePath}
            alt={pin.seoTitle}
            className="h-full w-full object-cover"
          />
        </div>
        <div className="mt-2.5 w-full text-center space-y-1">
          <div className="text-[11px] font-medium text-[#6B5860] truncate">{pin.productName}</div>
          <div className="text-[11px] font-semibold text-[#9D174D] truncate">
            {activeBoardName ? `Board: ${activeBoardName}` : 'No board chosen'}
          </div>
          <span
            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
              isPublished
                ? 'bg-[#DCFCE7] text-[#15803D]'
                : isScheduled
                ? 'bg-[#FDF2F6] text-[#9D174D]'
                : isFailed
                ? 'bg-[#FEE2E2] text-[#B91C1C]'
                : 'bg-[#F3ECE6] text-[#57454C]'
            }`}
          >
            {isPublished
              ? 'Published'
              : isScheduled
              ? 'Scheduled'
              : isFailed
              ? 'Failed'
              : pin.status === 'publishing'
              ? 'Publishing...'
              : 'Draft'}
          </span>
        </div>
      </div>

      <div className="md:col-span-8 lg:col-span-9 p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F2EAE4] pb-2.5">
          <div className="flex items-center gap-2 text-xs text-[#57454C]">
            <CalendarClock className="h-3.5 w-3.5 text-[#C83E6B]" />
            <span>
              {isPublished
                ? `Published: ${formatScheduledMoment(pin.publishedAt, pinTz, pin.scheduledDate, pin.scheduledTime)}`
                : isScheduled
                ? `Scheduled: ${formatScheduledMoment(pin.scheduledAtUtc, pinTz, scheduledDate, scheduledTime)}`
                : `Draft schedule: ${scheduledDate} ${scheduledTime} ${pinTzShort}`}
            </span>
          </div>
          {pin.pinterestUrl && (
            <a
              href={pin.pinterestUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#C83E6B] hover:underline"
            >
              View on Pinterest <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>

        {pin.publishError && (
          <div className="rounded-lg border border-[#F5C2D1] bg-[#FDF2F5] px-3 py-2 text-xs text-[#9D174D]">
            {pin.publishError}
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <div className="sm:col-span-8">
            <label className="block text-[11px] font-semibold text-[#22181C]">
              Pinterest Pin Title (Unique SEO)
            </label>
            <input
              type="text"
              maxLength={100}
              disabled={isPublished}
              value={seoTitle}
              onChange={(e) => setSeoTitle(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-2 text-xs font-medium text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none disabled:opacity-65"
            />
          </div>

          <div className="sm:col-span-4">
            <label className="block text-[11px] font-semibold text-[#22181C]">Photo Framing</label>
            <select
              disabled={isPublished}
              value={framingMode}
              onChange={(e) => setFramingMode(e.target.value as PhotoPinFramingMode)}
              className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-2.5 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none disabled:opacity-65"
            >
              <option value="contain_blur">Full Photo Card</option>
              <option value="cover_crop">Edge-to-Edge 2:3</option>
              <option value="headline_card">Headline Overlay</option>
            </select>
          </div>
        </div>

        {framingMode === 'headline_card' && (
          <div>
            <label className="block text-[11px] font-semibold text-[#22181C]">On-Image Headline Overlay</label>
            <input
              type="text"
              maxLength={64}
              disabled={isPublished}
              value={headlineOverlay}
              onChange={(e) => setHeadlineOverlay(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none disabled:opacity-65"
            />
          </div>
        )}

        <div>
          <label className="block text-[11px] font-semibold text-[#22181C]">Pinterest Pin Description</label>
          <textarea
            rows={3}
            disabled={isPublished}
            value={seoDescription}
            onChange={(e) => setSeoDescription(e.target.value)}
            className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-2 text-xs leading-relaxed text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none disabled:opacity-65"
          />
        </div>

        <div>
          <label className="block text-[11px] font-semibold text-[#22181C]">Destination Link (Optional)</label>
          <input
            type="url"
            disabled={isPublished}
            value={etsyUrl}
            onChange={(e) => setEtsyUrl(e.target.value)}
            placeholder="https://..."
            className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none disabled:opacity-65"
          />
        </div>

        {/* Dedicated Per-Pin Schedule & Respective Board Box */}
        <div className="rounded-xl border border-[#DFC9D1] bg-[#FAF6F2] p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#9D174D]">
              <CalendarClock className="h-3.5 w-3.5 text-[#C83E6B]" />
              Separate Schedule &amp; Board for This Pin
            </span>
            <span className="text-[11px] font-medium text-[#6B5860]">{pinTzShort}</span>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
            <div className="sm:col-span-4">
              <label className="block text-[11px] font-semibold text-[#22181C]">Respective Pinterest Board</label>
              {boards.length > 0 ? (
                <select
                  disabled={isPublished}
                  value={boardId}
                  onChange={(e) => setBoardId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none disabled:opacity-65"
                >
                  <option value="">Select board for this pin...</option>
                  {boards.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="mt-1 rounded-lg border border-[#EAE0D8] bg-white px-2.5 py-1.5 text-xs text-[#6B5860] truncate">
                  {pin.boardName || 'Connect Pinterest to pick board'}
                </div>
              )}
            </div>

            <div className="sm:col-span-3">
              <label className="block text-[11px] font-semibold text-[#22181C]">Schedule Date</label>
              <input
                type="date"
                disabled={isPublished}
                value={scheduledDate}
                onChange={(e) => setScheduledDate(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1.5 font-mono text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none disabled:opacity-65"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[11px] font-semibold text-[#22181C]">Time</label>
              <input
                type="time"
                disabled={isPublished}
                value={scheduledTime}
                onChange={(e) => setScheduledTime(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-white px-2 py-1.5 font-mono text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none disabled:opacity-65"
              />
            </div>

            <div className="sm:col-span-3">
              <label className="block text-[11px] font-semibold text-[#22181C]">Time Zone</label>
              <select
                disabled={isPublished}
                value={pinTz}
                onChange={(e) => setTimezoneLabel(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-white px-2 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none disabled:opacity-65"
              >
                {worldTimeZones.map((tz) => (
                  <option key={tz.iana} value={tz.iana}>
                    {tz.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {pin.keywords.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {pin.keywords.slice(0, 6).map((kw) => (
              <span
                key={kw}
                className="rounded-md border border-[#EAE0D8] bg-[#FAF6F2] px-2 py-0.5 text-[10px] font-medium text-[#6B5860]"
              >
                {kw}
              </span>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F2EAE4] pt-3">
          <div className="flex flex-wrap items-center gap-2">
            {!isPublished && hasUnsavedChanges && (
              <button
                type="button"
                disabled={saving}
                onClick={() => handleSave()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFD2C8] bg-white px-3 py-1.5 text-xs font-semibold text-[#22181C] hover:bg-[#FAF6F2] disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5 text-[#C83E6B]" />
                {saving ? 'Saving...' : isScheduled ? 'Update Schedule' : 'Save Draft'}
              </button>
            )}

            {!isPublished && !isScheduled && (
              <button
                type="button"
                disabled={saving || publishing}
                onClick={() => handleSave('scheduled')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#C83E6B] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#B0305B] disabled:opacity-50"
              >
                <CalendarClock className="h-3.5 w-3.5" />
                {saving ? 'Scheduling...' : 'Schedule This Pin'}
              </button>
            )}

            {isScheduled && (
              <button
                type="button"
                disabled={saving || publishing}
                onClick={() => handleSave('draft')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFD2C8] bg-white px-3 py-1.5 text-xs font-semibold text-[#57454C] hover:bg-[#FAF6F2] disabled:opacity-50"
              >
                Pause to Draft
              </button>
            )}

            {!isPublished && (
              <button
                type="button"
                disabled={publishing || saving || !pinterestConnected}
                onClick={handlePublishNow}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#C83E6B] bg-[#FDF2F6] px-3 py-1.5 text-xs font-semibold text-[#9D174D] hover:bg-[#FCE4ED] disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {publishing ? 'Publishing...' : 'Publish Now'}
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={deleting}
            onClick={handleDelete}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#8C7A80] hover:bg-[#FDF2F5] hover:text-[#B91C1C] disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {deleting ? 'Removing...' : 'Delete'}
          </button>
        </div>
      </div>
    </article>
  );
}

interface PhotoRotationCardProps {
  campaign: PhotoRotationCampaign;
  boards: PinterestBoard[];
  pinterestConnected: boolean;
  worldTimeZones: ReturnType<typeof getWorldTimeZoneOptions>;
  onUpdated: (updated: PhotoRotationCampaign) => void;
  onDeleted: (id: number) => void;
  onPinCreated: (pin: ScheduledPhotoPin) => void;
  onNotify: (msg: { type: 'success' | 'error'; text: string }) => void;
  onRefreshAll: () => Promise<void>;
}

function PhotoRotationCard({
  campaign,
  boards,
  pinterestConnected,
  worldTimeZones,
  onUpdated,
  onDeleted,
  onPinCreated,
  onNotify,
  onRefreshAll,
}: PhotoRotationCardProps) {
  const [productName, setProductName] = useState(campaign.productName);
  const [etsyUrl, setEtsyUrl] = useState(campaign.etsyUrl);
  const [framingMode, setFramingMode] = useState<PhotoPinFramingMode>(campaign.framingMode);
  const [boardMatchingMode, setBoardMatchingMode] = useState<PhotoBoardMatchingMode>(campaign.boardMatchingMode);
  const [boardId, setBoardId] = useState(campaign.boardId ?? '');
  const [rotationOrder, setRotationOrder] = useState<PhotoRotationOrder>(campaign.rotationOrder);
  const [dailyTime, setDailyTime] = useState(campaign.dailyTime);
  const [timezoneLabel, setTimezoneLabel] = useState(resolveIanaTimeZone(campaign.timezoneLabel));
  const [startDate, setStartDate] = useState(campaign.startDate);
  const [autoPublish, setAutoPublish] = useState(campaign.autoPublish);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setProductName(campaign.productName);
    setEtsyUrl(campaign.etsyUrl);
    setFramingMode(campaign.framingMode);
    setBoardMatchingMode(campaign.boardMatchingMode);
    setBoardId(campaign.boardId ?? '');
    setRotationOrder(campaign.rotationOrder);
    setDailyTime(campaign.dailyTime);
    setTimezoneLabel(resolveIanaTimeZone(campaign.timezoneLabel));
    setStartDate(campaign.startDate);
    setAutoPublish(campaign.autoPublish);
  }, [campaign]);

  const tzResolved = resolveIanaTimeZone(timezoneLabel);
  const tzShort = getTimeZoneShortLabel(tzResolved);
  const chosenBoard = boards.find((b) => b.id === boardId);
  const usedSet = useMemo(() => new Set(campaign.usedPhotoIndices), [campaign.usedPhotoIndices]);
  const usedCount = usedSet.size;
  const totalCount = campaign.images.length;
  const hasUnsaved =
    productName !== campaign.productName ||
    etsyUrl !== campaign.etsyUrl ||
    framingMode !== campaign.framingMode ||
    boardMatchingMode !== campaign.boardMatchingMode ||
    boardId !== (campaign.boardId ?? '') ||
    rotationOrder !== campaign.rotationOrder ||
    dailyTime !== campaign.dailyTime ||
    tzResolved !== resolveIanaTimeZone(campaign.timezoneLabel) ||
    startDate !== campaign.startDate ||
    autoPublish !== campaign.autoPublish;

  const handleSave = async (nextEnabled?: boolean) => {
    setSaving(true);
    try {
      const res = await api.updatePhotoRotation(campaign.id, {
        productName: productName.trim() || campaign.productName,
        etsyUrl: etsyUrl.trim(),
        framingMode,
        boardMatchingMode,
        boardId: boardId || null,
        boardName: chosenBoard?.name ?? (boardId === campaign.boardId ? campaign.boardName : null),
        rotationOrder,
        dailyTime,
        timezoneLabel: tzResolved,
        startDate,
        autoPublish,
        ...(typeof nextEnabled === 'boolean' ? { enabled: nextEnabled } : {}),
      });
      onUpdated(res.campaign);
      onNotify({
        type: 'success',
        text:
          typeof nextEnabled === 'boolean'
            ? nextEnabled
              ? `Resumed daily auto-rotation for "${res.campaign.productName}".`
              : `Paused daily auto-rotation for "${res.campaign.productName}".`
            : `Saved schedule & rotation settings for "${res.campaign.productName}".`,
      });
    } catch (err) {
      onNotify({ type: 'error', text: err instanceof Error ? err.message : 'Unable to save rotation campaign.' });
    } finally {
      setSaving(false);
    }
  };

  const handleRunNow = async () => {
    setRunning(true);
    try {
      const res = await api.runPhotoRotationNow(campaign.id);
      if (res.campaign) onUpdated(res.campaign);
      if (res.pin) onPinCreated(res.pin);
      onNotify({ type: 'success', text: res.summary });
      await onRefreshAll();
    } catch (err) {
      onNotify({ type: 'error', text: err instanceof Error ? err.message : 'Failed to run next photo.' });
    } finally {
      setRunning(false);
    }
  };

  const handleResetCycle = async () => {
    setResetting(true);
    try {
      const res = await api.resetPhotoRotationCycle(campaign.id);
      onUpdated(res.campaign);
      onNotify({ type: 'success', text: `Cycle reset for "${res.campaign.productName}". Next run starts from photo 1.` });
    } catch (err) {
      onNotify({ type: 'error', text: err instanceof Error ? err.message : 'Failed to reset cycle.' });
    } finally {
      setResetting(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await api.deletePhotoRotation(campaign.id);
      onDeleted(campaign.id);
      onNotify({ type: 'success', text: 'Daily photo rotation campaign deleted.' });
    } catch (err) {
      onNotify({ type: 'error', text: err instanceof Error ? err.message : 'Failed to delete rotation campaign.' });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <article className="rounded-xl border border-[#DFC9D1] bg-white p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#F2EAE4] pb-3">
        <div className="space-y-1 min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                campaign.enabled ? 'bg-[#DCFCE7] text-[#15803D]' : 'bg-[#F3ECE6] text-[#57454C]'
              }`}
            >
              <Repeat className="h-3 w-3" />
              {campaign.enabled ? 'Active Daily' : 'Paused'}
            </span>
            <span className="text-xs font-semibold text-[#9D174D]">
              Cycle #{campaign.cycleNumber} · {usedCount}/{totalCount} Photos Used
            </span>
            <span className="text-[11px] text-[#6B5860]">
              · {campaign.totalRuns} total {campaign.totalRuns === 1 ? 'run' : 'runs'}
            </span>
          </div>
          <div className="text-xs text-[#57454C]">
            {campaign.enabled && campaign.nextScheduledAt
              ? `Next automatic photo: ${formatScheduledMoment(campaign.nextScheduledAt, tzResolved, campaign.startDate, campaign.dailyTime)}`
              : `Paused · Runs daily at ${campaign.dailyTime} ${tzShort} when active`}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => handleSave(!campaign.enabled)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
              campaign.enabled
                ? 'border-[#DFD2C8] bg-white text-[#57454C] hover:bg-[#FAF6F2]'
                : 'border-[#15803D] bg-[#F0FDF4] text-[#15803D] hover:bg-[#DCFCE7]'
            }`}
          >
            {campaign.enabled ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {campaign.enabled ? 'Pause' : 'Resume'}
          </button>

          <button
            type="button"
            disabled={running}
            onClick={handleRunNow}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#C83E6B] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#B0305B] disabled:opacity-50"
          >
            {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            {running ? 'Running...' : 'Run Next Photo Now'}
          </button>
        </div>
      </div>

      {/* Thumbnail strip showing cycle progress */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {campaign.images.map((imgUrl, idx) => {
          const isUsed = usedSet.has(idx);
          const isLast = campaign.lastPhotoIndex === idx;
          return (
            <div
              key={`${campaign.id}-img-${idx}`}
              className={`relative h-14 w-14 shrink-0 rounded-lg overflow-hidden border ${
                isLast
                  ? 'border-[#C83E6B] ring-2 ring-[#C83E6B]/30'
                  : isUsed
                  ? 'border-[#86EFAC] opacity-60'
                  : 'border-[#EAE0D8]'
              }`}
              title={
                isLast
                  ? `Photo #${idx + 1} (Most recent)`
                  : isUsed
                  ? `Photo #${idx + 1} (Done in Cycle #${campaign.cycleNumber})`
                  : `Photo #${idx + 1} (Upcoming)`
              }
            >
              <img src={imgUrl} alt={`Cycle photo ${idx + 1}`} className="h-full w-full object-cover" />
              <span
                className={`absolute bottom-0.5 right-0.5 rounded px-1 font-mono text-[9px] font-semibold ${
                  isLast
                    ? 'bg-[#C83E6B] text-white'
                    : isUsed
                    ? 'bg-[#15803D] text-white'
                    : 'bg-black/65 text-white'
                }`}
              >
                {idx + 1}
              </span>
            </div>
          );
        })}
      </div>

      {campaign.lastRunSummary && (
        <div className="rounded-lg border border-[#EAE0D8] bg-[#FAF6F2] px-3 py-2 text-[11px] text-[#57454C]">
          <strong className="text-[#22181C]">Latest run:</strong> {campaign.lastRunSummary}
        </div>
      )}

      {/* Editable settings */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
        <div className="sm:col-span-4">
          <label className="block text-[11px] font-semibold text-[#22181C]">Campaign / Product Name</label>
          <input
            type="text"
            value={productName}
            onChange={(e) => setProductName(e.target.value)}
            className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-2.5 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
          />
        </div>

        <div className="sm:col-span-4">
          <label className="block text-[11px] font-semibold text-[#22181C]">Destination Link (Optional)</label>
          <input
            type="url"
            value={etsyUrl}
            onChange={(e) => setEtsyUrl(e.target.value)}
            placeholder="https://..."
            className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-2.5 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
          />
        </div>

        <div className="sm:col-span-2">
          <label className="block text-[11px] font-semibold text-[#22181C]">Photo Order</label>
          <select
            value={rotationOrder}
            onChange={(e) => setRotationOrder(e.target.value as PhotoRotationOrder)}
            className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-2 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
          >
            <option value="sequential">One-by-one (1, 2, 3...)</option>
            <option value="random">Random (No Repeat)</option>
          </select>
        </div>

        <div className="sm:col-span-2">
          <label className="block text-[11px] font-semibold text-[#22181C]">Framing</label>
          <select
            value={framingMode}
            onChange={(e) => setFramingMode(e.target.value as PhotoPinFramingMode)}
            className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-2 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
          >
            <option value="contain_blur">Full Photo Card</option>
            <option value="cover_crop">Edge-to-Edge 2:3</option>
            <option value="headline_card">Headline Overlay</option>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
        <div className="sm:col-span-3">
          <label className="block text-[11px] font-semibold text-[#22181C]">Board Mode</label>
          <select
            value={boardMatchingMode}
            onChange={(e) => setBoardMatchingMode(e.target.value as PhotoBoardMatchingMode)}
            className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-2 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
          >
            <option value="selected">Selected Board</option>
            {boards.length > 0 && <option value="auto_match">AI Auto-Match Board</option>}
          </select>
        </div>

        <div className="sm:col-span-3">
          <label className="block text-[11px] font-semibold text-[#22181C]">Respective Board</label>
          {boards.length > 0 ? (
            <select
              disabled={boardMatchingMode === 'auto_match'}
              value={boardId}
              onChange={(e) => setBoardId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-2 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none disabled:opacity-60"
            >
              <option value="">Select board...</option>
              {boards.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="mt-1 rounded-lg border border-[#EAE0D8] bg-[#FAF6F2] px-2.5 py-1.5 text-xs text-[#6B5860] truncate">
              {campaign.boardName || 'Connect Pinterest'}
            </div>
          )}
        </div>

        <div className="sm:col-span-2">
          <label className="block text-[11px] font-semibold text-[#22181C]">Start Date</label>
          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-2 py-1.5 font-mono text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
          />
        </div>

        <div className="sm:col-span-1">
          <label className="block text-[11px] font-semibold text-[#22181C]">Time</label>
          <input
            type="time"
            value={dailyTime}
            onChange={(e) => setDailyTime(e.target.value)}
            className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-1.5 py-1.5 font-mono text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
          />
        </div>

        <div className="sm:col-span-3">
          <label className="block text-[11px] font-semibold text-[#22181C]">Time Zone</label>
          <select
            value={tzResolved}
            onChange={(e) => setTimezoneLabel(e.target.value)}
            className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-2 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
          >
            {worldTimeZones.map((tz) => (
              <option key={tz.iana} value={tz.iana}>
                {tz.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F2EAE4] pt-3">
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 text-xs text-[#22181C] cursor-pointer">
            <input
              type="checkbox"
              checked={autoPublish}
              onChange={(e) => setAutoPublish(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-[#DFD2C8] text-[#C83E6B] focus:ring-[#C83E6B]"
            />
            <span>Auto-publish to Pinterest daily</span>
          </label>
          {!pinterestConnected && autoPublish && (
            <span className="text-[11px] text-[#9D174D]">(Connect Pinterest to publish live)</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasUnsaved && (
            <button
              type="button"
              disabled={saving}
              onClick={() => handleSave()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#C83E6B] bg-[#FDF2F6] px-3 py-1.5 text-xs font-semibold text-[#9D174D] hover:bg-[#FCE4ED] disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          )}
          <button
            type="button"
            disabled={resetting}
            onClick={handleResetCycle}
            className="inline-flex items-center gap-1 rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1.5 text-xs font-medium text-[#57454C] hover:bg-[#FAF6F2] disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {resetting ? 'Resetting...' : 'Reset Cycle'}
          </button>
          <button
            type="button"
            disabled={deleting}
            onClick={handleDelete}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#8C7A80] hover:bg-[#FDF2F5] hover:text-[#B91C1C] disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {deleting ? 'Removing...' : 'Delete'}
          </button>
        </div>
      </div>
    </article>
  );
}

interface ProductCompartment {
  key: string;
  productName: string;
  linkedProductId: number | null;
  linkedProduct: EtsyProduct | null;
  coverImage: string | null;
  sampleImages: string[];
  boardId: string | null;
  boardName: string | null;
  etsyUrl: string;
  summary: string;
  targetAudience: string;
  keywords: string[];
  rotations: PhotoRotationCampaign[];
  pins: ScheduledPhotoPin[];
  totalPins: number;
  scheduledCount: number;
  draftCount: number;
  publishedCount: number;
  failedCount: number;
  activeRotationCount: number;
  latestActivity: string;
}

interface JoinLibraryModalProps {
  compartment: ProductCompartment;
  products: EtsyProduct[];
  boards: PinterestBoard[];
  onClose: () => void;
  onSuccess: (result: {
    product: EtsyProduct;
    createdNew: boolean;
    linkedRotations: number;
    linkedPins: number;
  }) => Promise<void>;
}

function JoinLibraryModal({ compartment, products, boards, onClose, onSuccess }: JoinLibraryModalProps) {
  const [mode, setMode] = useState<'create' | 'existing'>(
    compartment.linkedProductId && products.length > 0 ? 'existing' : 'create'
  );
  const [existingProductId, setExistingProductId] = useState<string>(
    compartment.linkedProductId ? String(compartment.linkedProductId) : products[0] ? String(products[0].id) : ''
  );
  const [productName, setProductName] = useState(compartment.productName);
  const [etsyUrl, setEtsyUrl] = useState(compartment.etsyUrl || compartment.linkedProduct?.etsyUrl || '');
  const [description, setDescription] = useState(
    compartment.summary ||
      compartment.linkedProduct?.description ||
      `${compartment.productName} featured in Photo Pin Studio.`
  );
  const [targetAudience, setTargetAudience] = useState(
    compartment.targetAudience || compartment.linkedProduct?.targetAudience || 'Digital planners & printable buyers'
  );
  const [keywordsText, setKeywordsText] = useState(
    (compartment.keywords.length > 0 ? compartment.keywords : compartment.linkedProduct?.keywords || []).join(', ')
  );
  const [boardId, setBoardId] = useState(compartment.boardId || compartment.linkedProduct?.boardId || '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, submitting]);

  const selectedExisting = useMemo(
    () => products.find((p) => String(p.id) === existingProductId) ?? null,
    [products, existingProductId]
  );

  const previewImages = compartment.sampleImages.slice(0, 50);

  const handleSubmit = async () => {
    setError(null);
    const rotationIds = compartment.rotations.map((r) => r.id);
    const pinIds = compartment.pins.map((p) => p.id);
    const chosenBoard = boards.find((b) => b.id === boardId);

    setSubmitting(true);
    try {
      if (mode === 'existing') {
        const parsedId = Number(existingProductId);
        if (!parsedId || !Number.isFinite(parsedId)) {
          throw new Error('Select a product from your Product Library.');
        }
        const res = await api.joinPhotoProductToLibrary({
          existingProductId: parsedId,
          boardId: compartment.boardId,
          boardName: compartment.boardName,
          rotationIds,
          pinIds,
        });
        await onSuccess(res);
      } else {
        if (!productName.trim()) {
          throw new Error('Product name is required.');
        }
        if (!etsyUrl.trim() || !/^https?:\/\//i.test(etsyUrl.trim())) {
          throw new Error('Destination URL must start with https:// or http://');
        }
        if (!description.trim()) {
          throw new Error('Please add a short product description.');
        }
        const parsedKeywords = keywordsText
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean)
          .slice(0, 20);
        const res = await api.joinPhotoProductToLibrary({
          productName: productName.trim(),
          etsyUrl: etsyUrl.trim(),
          description: description.trim(),
          targetAudience: targetAudience.trim(),
          keywords: parsedKeywords,
          boardId: boardId || null,
          boardName: chosenBoard?.name ?? (boardId === compartment.boardId ? compartment.boardName : null),
          images: previewImages,
          rotationIds,
          pinIds,
        });
        await onSuccess(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to join product with Product Library.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="join-library-title"
        className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-[#EAE0D8] bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#EFE6DF] bg-[#FAF6F2] px-5 py-4">
          <div>
            <h3 id="join-library-title" className="font-display text-lg font-semibold text-[#22181C]">
              Join with Product Library
            </h3>
            <p className="mt-0.5 text-xs text-[#6B5860]">
              Connect &ldquo;{compartment.productName}&rdquo; ({compartment.rotations.length} auto-rotation{' '}
              {compartment.rotations.length === 1 ? 'campaign' : 'campaigns'}, {compartment.totalPins}{' '}
              {compartment.totalPins === 1 ? 'pin' : 'pins'}) with your Product Library.
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1 text-[#6B5860] hover:bg-[#EFE6DE] hover:text-[#22181C]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#EFE6DE] p-1">
            <button
              type="button"
              onClick={() => {
                setMode('create');
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                mode === 'create' ? 'bg-white text-[#22181C] shadow-xs' : 'text-[#6B5860]'
              }`}
            >
              <PackagePlus className="h-3.5 w-3.5" />
              Create New in Library
            </button>
            <button
              type="button"
              disabled={products.length === 0}
              onClick={() => {
                setMode('existing');
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold transition-colors disabled:opacity-50 ${
                mode === 'existing' ? 'bg-white text-[#22181C] shadow-xs' : 'text-[#6B5860]'
              }`}
            >
              <Link2 className="h-3.5 w-3.5" />
              Link Existing ({products.length})
            </button>
          </div>

          {error && (
            <div className="rounded-lg border border-[#F5C2D1] bg-[#FDF2F5] px-3 py-2 text-xs text-[#9D174D]">
              {error}
            </div>
          )}

          {mode === 'existing' ? (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-[#22181C]">Select Product Library Item</label>
                <select
                  value={existingProductId}
                  onChange={(e) => setExistingProductId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                >
                  {products.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.name}
                      {p.boardName ? ` · Board: ${p.boardName}` : ''}
                    </option>
                  ))}
                </select>
              </div>

              {selectedExisting && (
                <div className="flex items-start gap-3 rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-3">
                  {selectedExisting.images[0] ? (
                    <img
                      src={selectedExisting.images[0]}
                      alt={selectedExisting.name}
                      className="h-16 w-16 rounded-lg object-cover border border-[#EAE0D8] shrink-0"
                    />
                  ) : (
                    <div className="h-16 w-16 rounded-lg bg-[#EFE6DE] flex items-center justify-center shrink-0">
                      <Camera className="h-5 w-5 text-[#9D7B87]" />
                    </div>
                  )}
                  <div className="min-w-0 space-y-1 text-xs">
                    <div className="font-semibold text-[#22181C] truncate">{selectedExisting.name}</div>
                    <div className="text-[11px] text-[#6B5860] truncate">{selectedExisting.etsyUrl}</div>
                    <div className="text-[11px] font-medium text-[#9D174D]">
                      {selectedExisting.boardName ? `Board: ${selectedExisting.boardName}` : 'No board assigned yet'}
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {previewImages.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-[#22181C]">
                    Photos Copied to Product Library ({previewImages.length}/50)
                  </div>
                  <div className="grid grid-cols-6 gap-2 max-h-40 overflow-y-auto pr-1">
                    {previewImages.map((imgUrl, idx) => (
                      <div
                        key={`${imgUrl}-${idx}`}
                        className="aspect-square rounded-lg overflow-hidden border border-[#EAE0D8] bg-[#FAF6F2]"
                      >
                        <img src={imgUrl} alt={`Library photo ${idx + 1}`} className="h-full w-full object-cover" />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-[#22181C]">Product Name *</label>
                <input
                  type="text"
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#22181C]">Destination URL (Etsy / Shop) *</label>
                <input
                  type="url"
                  value={etsyUrl}
                  onChange={(e) => setEtsyUrl(e.target.value)}
                  placeholder="https://yourshop.com/product"
                  className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#22181C]">Short Product Description *</label>
                <textarea
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-[#22181C]">Assigned Pinterest Board</label>
                  <select
                    value={boardId}
                    onChange={(e) => setBoardId(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-2.5 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                  >
                    <option value="">No board assigned yet</option>
                    {boards.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#22181C]">Target Audience</label>
                  <input
                    type="text"
                    value={targetAudience}
                    onChange={(e) => setTargetAudience(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#22181C]">Keywords (comma-separated)</label>
                <input
                  type="text"
                  value={keywordsText}
                  onChange={(e) => setKeywordsText(e.target.value)}
                  placeholder="minimalist mug, handmade gift, ceramic cup"
                  className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                />
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-[#EFE6DF] pt-4">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-lg border border-[#DFD2C8] bg-white px-4 py-2 text-xs font-semibold text-[#57454C] hover:bg-[#FAF6F2] disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={handleSubmit}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#C83E6B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#B0305B] disabled:opacity-50"
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Link2 className="h-3.5 w-3.5" />}
              {submitting
                ? 'Joining...'
                : mode === 'existing'
                ? 'Link to Selected Product'
                : 'Add & Link to Product Library'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function PhotoPinStudioView({
  products,
  boards,
  pinterestConnected,
  selectedBoardId,
  selectedBoardName,
  automation,
  onRefreshAll,
  onGoToPinterest,
}: PhotoPinStudioViewProps) {
  const activeTimeZone = resolveIanaTimeZone(automation?.timezoneLabel ?? DEFAULT_TIMEZONE);
  const tzShort = getTimeZoneShortLabel(activeTimeZone);
  const todayInZone = getNowPartsInZone(activeTimeZone).dateStr;
  const worldTimeZones = useMemo(() => getWorldTimeZoneOptions(), []);

  const [uploadedImages, setUploadedImages] = useState<string[]>([]);
  const [uploadingPhotos, setUploadingPhotos] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
  const [linkedProductId, setLinkedProductId] = useState<string>('');
  const [productName, setProductName] = useState('');
  const [etsyUrl, setEtsyUrl] = useState('');
  const [notes, setNotes] = useState('');
  const [boardMatchingMode, setBoardMatchingMode] = useState<PhotoBoardMatchingMode>('selected');
  const [boardId, setBoardId] = useState<string>(selectedBoardId ?? '');
  const [framingMode, setFramingMode] = useState<PhotoPinFramingMode>('contain_blur');
  const [campaignMode, setCampaignMode] = useState<PhotoPinCampaignMode>('one_per_photo');
  const [photoOrderMode, setPhotoOrderMode] = useState<PhotoOrderMode>('random');
  const [requestedPinCount, setRequestedPinCount] = useState<number>(5);
  const [primaryImageIndex, setPrimaryImageIndex] = useState<number | null>(null);
  const [startDate, setStartDate] = useState(todayInZone);
  const [scheduleTime, setScheduleTime] = useState(automation?.runTimeUtc || '19:00');
  const [cadence, setCadence] = useState<'daily' | 'same_date'>('daily');
  const [autoSchedule, setAutoSchedule] = useState(false);

  const [analyzing, setAnalyzing] = useState(false);
  const [savingRotation, setSavingRotation] = useState(false);
  const [rotationOrder, setRotationOrder] = useState<PhotoRotationOrder>('sequential');
  const [rotationAutoPublish, setRotationAutoPublish] = useState(true);
  const [rotations, setRotations] = useState<PhotoRotationCampaign[]>([]);
  const [latestAnalysis, setLatestAnalysis] = useState<PhotoPinAnalysisSummary | null>(null);
  const [photoPins, setPhotoPins] = useState<ScheduledPhotoPin[]>([]);
  const [loadingPins, setLoadingPins] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'all' | 'scheduled' | 'draft' | 'published' | 'failed'>('all');
  const [schedulingAll, setSchedulingAll] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [selectedCompartmentKey, setSelectedCompartmentKey] = useState<string | null>(null);
  const [compartmentSearch, setCompartmentSearch] = useState('');
  const [compartmentFilter, setCompartmentFilter] = useState<'all' | 'linked' | 'standalone' | 'active_daily'>('all');
  const [showAddPhotosInCompartment, setShowAddPhotosInCompartment] = useState(false);
  const [joinLibraryTargetKey, setJoinLibraryTargetKey] = useState<string | null>(null);

  const loadPhotoPins = async () => {
    setLoadingPins(true);
    try {
      const [pinsRes, rotRes] = await Promise.all([
        api.getPhotoPins('all'),
        api.getPhotoRotations().catch(() => ({ campaigns: [] as PhotoRotationCampaign[] })),
      ]);
      setPhotoPins(pinsRes.pins);
      setRotations(rotRes.campaigns);
    } catch {
      // Ignore transient errors on initial load
    } finally {
      setLoadingPins(false);
    }
  };

  useEffect(() => {
    loadPhotoPins().catch(() => {});
  }, []);

  useEffect(() => {
    if (selectedBoardId && !boardId && !linkedProductId) {
      setBoardId(selectedBoardId);
    }
  }, [selectedBoardId, boardId, linkedProductId]);

  useEffect(() => {
    if (automation?.runTimeUtc && !scheduleTime) {
      setScheduleTime(automation.runTimeUtc);
    }
  }, [automation?.runTimeUtc, scheduleTime]);

  const linkedProduct = useMemo(
    () => products.find((p) => String(p.id) === linkedProductId) ?? null,
    [products, linkedProductId]
  );

  const handleLinkProduct = (val: string) => {
    setLinkedProductId(val);
    if (!val) return;
    const prod = products.find((p) => String(p.id) === val);
    if (prod) {
      setProductName(prod.name);
      setEtsyUrl(prod.etsyUrl);
      if (prod.boardId) {
        setBoardId(prod.boardId);
        setBoardMatchingMode('selected');
      }
    }
  };

  const handlePhotoFilesSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []).filter((f) => f.type.startsWith('image/'));
    e.target.value = '';
    if (files.length === 0) return;

    const remaining = Math.max(0, MAX_PRODUCT_PHOTOS - uploadedImages.length);
    if (remaining === 0) {
      setFeedback({
        type: 'error',
        text: `Maximum limit reached: up to ${MAX_PRODUCT_PHOTOS} photos per product batch.`,
      });
      return;
    }

    const toUpload = files.slice(0, remaining);
    setUploadingPhotos(true);
    setUploadProgress({ done: 0, total: toUpload.length });
    setFeedback(null);

    try {
      const uploadedUrls: string[] = [];
      for (let i = 0; i < toUpload.length; i++) {
        const dataUrl = await readFileAsDataUrl(toUpload[i]);
        const res = await api.uploadProductImage(dataUrl);
        uploadedUrls.push(res.url);
        setUploadProgress({ done: i + 1, total: toUpload.length });
      }
      if (uploadedUrls.length > 0) {
        setUploadedImages((prev) => [...prev, ...uploadedUrls].slice(0, MAX_PRODUCT_PHOTOS));
      }
      if (files.length > remaining) {
        setFeedback({
          type: 'error',
          text: `Uploaded ${toUpload.length} photos (limit is ${MAX_PRODUCT_PHOTOS} photos per batch).`,
        });
      }
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Failed to upload photos.' });
    } finally {
      setUploadingPhotos(false);
      setUploadProgress(null);
    }
  };

  const handleRemoveUploadedPhoto = (idx: number) => {
    setUploadedImages((prev) => prev.filter((_, i) => i !== idx));
    if (primaryImageIndex !== null) {
      if (primaryImageIndex === idx) {
        setPrimaryImageIndex(null);
      } else if (primaryImageIndex > idx) {
        setPrimaryImageIndex(primaryImageIndex - 1);
      }
    }
  };

  const handleAnalyzeAndDraft = async () => {
    if (uploadedImages.length === 0) {
      setFeedback({ type: 'error', text: 'Please add at least 1 photo of your product first.' });
      return;
    }
    setAnalyzing(true);
    setFeedback(null);
    try {
      const chosenBoard = boards.find((b) => b.id === boardId);
      const effectiveBoardId = boardId || linkedProduct?.boardId || selectedBoardId || null;
      const effectiveBoardName =
        chosenBoard?.name ||
        (effectiveBoardId === linkedProduct?.boardId ? linkedProduct?.boardName : null) ||
        (effectiveBoardId === selectedBoardId ? selectedBoardName : null);

      const res = await api.analyzePhotoPins({
        images: uploadedImages,
        linkedProductId: linkedProduct ? linkedProduct.id : null,
        productName: productName.trim() || undefined,
        etsyUrl: etsyUrl.trim() || undefined,
        notes: notes.trim() || undefined,
        boardId: effectiveBoardId,
        boardName: effectiveBoardName,
        boardMatchingMode,
        framingMode,
        campaignMode,
        photoOrderMode,
        requestedPinCount:
          campaignMode === 'random_subset'
            ? Math.max(1, Math.min(uploadedImages.length, requestedPinCount))
            : undefined,
        primaryImageIndex:
          campaignMode === 'single_pin' && primaryImageIndex !== null ? primaryImageIndex : undefined,
        startDate,
        scheduleTime,
        cadence,
        timezoneLabel: activeTimeZone,
        autoSchedule:
          autoSchedule &&
          pinterestConnected &&
          (boardMatchingMode === 'auto_match' || Boolean(effectiveBoardId)),
      });

      setLatestAnalysis(res.analysis);
      setPhotoPins((prev) => [...res.pins, ...prev]);
      const scheduledCount = res.pins.filter((p) => p.status === 'scheduled').length;
      setFeedback({
        type: 'success',
        text:
          scheduledCount > 0
            ? `AI analyzed ${uploadedImages.length} ${
                uploadedImages.length === 1 ? 'photo' : 'photos'
              } with unique titles and scheduled ${scheduledCount} ${scheduledCount === 1 ? 'pin' : 'pins'} to their respective Pinterest boards.`
            : `AI analyzed ${uploadedImages.length} ${
                uploadedImages.length === 1 ? 'photo' : 'photos'
              } and drafted ${res.pins.length} unique ${
                res.pins.length === 1 ? 'pin' : 'pins'
              } below. Set each pin's separate board & schedule below and click Schedule This Pin.`,
      });
      setUploadedImages([]);
      setPrimaryImageIndex(null);
      await onRefreshAll();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'AI photo analysis failed.' });
    } finally {
      setAnalyzing(false);
    }
  };

  const compartments = useMemo<ProductCompartment[]>(() => {
    const map = new Map<string, ProductCompartment>();
    const productById = new Map(products.map((p) => [p.id, p]));

    const ensureEntry = (
      linkedId: number | null | undefined,
      fallbackName: string
    ): ProductCompartment => {
      const validLinked =
        typeof linkedId === 'number' && Number.isFinite(linkedId) && linkedId > 0 ? linkedId : null;
      const linkedProd = validLinked ? productById.get(validLinked) ?? null : null;
      const displayName = (linkedProd?.name || fallbackName || 'Untitled Product').trim();
      const key = validLinked ? `lib:${validLinked}` : `name:${displayName.toLowerCase()}`;

      let entry = map.get(key);
      if (!entry) {
        entry = {
          key,
          productName: displayName,
          linkedProductId: validLinked,
          linkedProduct: linkedProd,
          coverImage: linkedProd?.images[0] ?? null,
          sampleImages: [],
          boardId: linkedProd?.boardId ?? null,
          boardName: linkedProd?.boardName ?? null,
          etsyUrl: linkedProd?.etsyUrl ?? '',
          summary: linkedProd?.description ?? '',
          targetAudience: linkedProd?.targetAudience ?? '',
          keywords: linkedProd?.keywords ? [...linkedProd.keywords] : [],
          rotations: [],
          pins: [],
          totalPins: 0,
          scheduledCount: 0,
          draftCount: 0,
          publishedCount: 0,
          failedCount: 0,
          activeRotationCount: 0,
          latestActivity: '',
        };
        map.set(key, entry);
      }
      return entry;
    };

    const addUniqueImages = (entry: ProductCompartment, imgs: string[]) => {
      for (const img of imgs) {
        if (!img) continue;
        if (!entry.coverImage) entry.coverImage = img;
        if (!entry.sampleImages.includes(img) && entry.sampleImages.length < 50) {
          entry.sampleImages.push(img);
        }
      }
    };

    for (const rot of rotations) {
      const entry = ensureEntry(rot.linkedProductId, rot.productName);
      entry.rotations.push(rot);
      if (rot.enabled) entry.activeRotationCount += 1;
      if (!entry.boardId && rot.boardId) entry.boardId = rot.boardId;
      if (!entry.boardName && rot.boardName) entry.boardName = rot.boardName;
      if (!entry.etsyUrl && rot.etsyUrl) entry.etsyUrl = rot.etsyUrl;
      if (!entry.summary && rot.notes) entry.summary = rot.notes;
      addUniqueImages(entry, rot.images);
      const ts = rot.updatedAt || rot.createdAt || '';
      if (ts > entry.latestActivity) entry.latestActivity = ts;
    }

    for (const pin of photoPins) {
      const entry = ensureEntry(pin.linkedProductId, pin.productName);
      entry.pins.push(pin);
      entry.totalPins += 1;
      if (pin.status === 'scheduled') entry.scheduledCount += 1;
      else if (pin.status === 'draft') entry.draftCount += 1;
      else if (pin.status === 'published') entry.publishedCount += 1;
      else if (pin.status === 'failed') entry.failedCount += 1;

      if (!entry.boardId && pin.boardId) entry.boardId = pin.boardId;
      if (!entry.boardName && pin.boardName) entry.boardName = pin.boardName;
      if (!entry.etsyUrl && pin.etsyUrl) entry.etsyUrl = pin.etsyUrl;
      if (!entry.summary && pin.productSummary) entry.summary = pin.productSummary;
      if (!entry.targetAudience && pin.targetAudience) entry.targetAudience = pin.targetAudience;
      if (entry.keywords.length === 0 && pin.keywords.length > 0) {
        entry.keywords = [...pin.keywords];
      }
      addUniqueImages(entry, [pin.primaryImageUrl, ...pin.sourceImages, pin.pinImagePath]);
      const ts = pin.publishedAt || pin.createdAt || '';
      if (ts > entry.latestActivity) entry.latestActivity = ts;
    }

    return Array.from(map.values()).sort((a, b) => b.latestActivity.localeCompare(a.latestActivity));
  }, [rotations, photoPins, products]);

  const activeCompartment = useMemo(
    () => (selectedCompartmentKey ? compartments.find((c) => c.key === selectedCompartmentKey) ?? null : null),
    [compartments, selectedCompartmentKey]
  );

  const joinTargetCompartment = useMemo(
    () => (joinLibraryTargetKey ? compartments.find((c) => c.key === joinLibraryTargetKey) ?? null : null),
    [compartments, joinLibraryTargetKey]
  );

  useEffect(() => {
    if (selectedCompartmentKey && !activeCompartment) {
      setSelectedCompartmentKey(null);
      setShowAddPhotosInCompartment(false);
    }
  }, [selectedCompartmentKey, activeCompartment]);

  const visibleCompartments = useMemo(() => {
    const q = compartmentSearch.trim().toLowerCase();
    return compartments.filter((c) => {
      if (compartmentFilter === 'linked' && !c.linkedProductId) return false;
      if (compartmentFilter === 'standalone' && c.linkedProductId) return false;
      if (compartmentFilter === 'active_daily' && c.activeRotationCount === 0) return false;
      if (!q) return true;
      return (
        c.productName.toLowerCase().includes(q) ||
        (c.boardName || '').toLowerCase().includes(q) ||
        (c.linkedProduct?.name || '').toLowerCase().includes(q)
      );
    });
  }, [compartments, compartmentFilter, compartmentSearch]);

  const openCompartment = (comp: ProductCompartment) => {
    setSelectedCompartmentKey(comp.key);
    setStatusFilter('all');
    setShowAddPhotosInCompartment(false);
    setFeedback(null);
  };

  const prefillUploadFormForCompartment = (comp: ProductCompartment) => {
    setLinkedProductId(comp.linkedProductId ? String(comp.linkedProductId) : '');
    setProductName(comp.productName);
    setEtsyUrl(comp.etsyUrl || comp.linkedProduct?.etsyUrl || '');
    if (comp.boardId) {
      setBoardId(comp.boardId);
      setBoardMatchingMode('selected');
    }
    setShowAddPhotosInCompartment(true);
  };

  const scopedPins = activeCompartment ? activeCompartment.pins : photoPins;
  const filteredPins = scopedPins.filter((p) => (statusFilter === 'all' ? true : p.status === statusFilter));
  const draftOrFailedCount = scopedPins.filter((p) => p.status === 'draft' || p.status === 'failed').length;
  const scheduledCount = scopedPins.filter((p) => p.status === 'scheduled').length;

  const handleScheduleAllDrafts = async () => {
    setSchedulingAll(true);
    setFeedback(null);
    try {
      const draftIds = scopedPins
        .filter((p) => p.status === 'draft' || p.status === 'failed')
        .map((p) => p.id);
      const chosenBoard = boards.find((b) => b.id === boardId);
      const res = await api.scheduleAllPhotoPins({
        ids: draftIds,
        boardId: boardId || selectedBoardId || null,
        boardName: chosenBoard?.name || selectedBoardName || null,
        overrideBoard: false,
      });
      const updatedMap = new Map(res.pins.map((p) => [p.id, p]));
      setPhotoPins((prev) => prev.map((p) => updatedMap.get(p.id) ?? p));
      setFeedback({
        type: 'success',
        text: `Scheduled ${res.scheduledCount} ${res.scheduledCount === 1 ? 'pin' : 'pins'} using each pin's own assigned Pinterest board & schedule!`,
      });
      await onRefreshAll();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Failed to schedule pins.' });
    } finally {
      setSchedulingAll(false);
    }
  };

  const linkedCompartmentCount = compartments.filter((c) => c.linkedProductId !== null).length;

  const showUploadStudio = !activeCompartment || showAddPhotosInCompartment;

  return (
    <div className="space-y-6">
      {!pinterestConnected && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F3D0DC] bg-[#FDF6F8] px-4 py-3 text-xs text-[#9D174D]">
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              Pinterest is not connected yet. You can still upload up to {MAX_PRODUCT_PHOTOS} product photos and let AI write unique pins now, then connect Pinterest to assign boards and schedule auto-publishing.
            </span>
          </div>
          <button
            type="button"
            onClick={onGoToPinterest}
            className="rounded-lg bg-[#C83E6B] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#B0305B] shrink-0"
          >
            Connect Pinterest
          </button>
        </div>
      )}

      {feedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs font-medium ${
            feedback.type === 'error'
              ? 'border-[#F5C2D1] bg-[#FDF2F5] text-[#9D174D]'
              : 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Opened Compartment Header */}
      {activeCompartment && (
        <section className="rounded-xl border border-[#DFC9D1] bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                setSelectedCompartmentKey(null);
                setShowAddPhotosInCompartment(false);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFD2C8] bg-[#FAF6F2] px-3 py-1.5 text-xs font-semibold text-[#57454C] hover:bg-[#EFE6DE] hover:text-[#22181C]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              All Product Compartments ({compartments.length})
            </button>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (showAddPhotosInCompartment) {
                    setShowAddPhotosInCompartment(false);
                  } else {
                    prefillUploadFormForCompartment(activeCompartment);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFD2C8] bg-white px-3 py-1.5 text-xs font-semibold text-[#22181C] hover:bg-[#FAF6F2]"
              >
                <ImagePlus className="h-3.5 w-3.5 text-[#C83E6B]" />
                {showAddPhotosInCompartment ? 'Hide Photo Uploader' : 'Add More Photos'}
              </button>

              <button
                type="button"
                onClick={() => setJoinLibraryTargetKey(activeCompartment.key)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  activeCompartment.linkedProductId
                    ? 'border border-[#86EFAC] bg-[#F0FDF4] text-[#15803D] hover:bg-[#DCFCE7]'
                    : 'bg-[#C83E6B] text-white hover:bg-[#B0305B]'
                }`}
              >
                <Link2 className="h-3.5 w-3.5" />
                {activeCompartment.linkedProductId ? 'Linked to Library · Change' : 'Join with Product Library'}
              </button>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-4 border-t border-[#F2EAE4] pt-4">
            <div className="h-20 w-24 rounded-xl overflow-hidden border border-[#EAE0D8] bg-[#FAF6F2] shrink-0">
              {activeCompartment.coverImage ? (
                <img
                  src={activeCompartment.coverImage}
                  alt={activeCompartment.productName}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="h-full w-full flex items-center justify-center">
                  <Camera className="h-6 w-6 text-[#C8A6B2]" />
                </div>
              )}
            </div>

            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-xl font-semibold text-[#22181C] truncate">
                  {activeCompartment.productName}
                </h2>
                <span
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                    activeCompartment.linkedProductId
                      ? 'bg-[#DCFCE7] text-[#15803D]'
                      : 'bg-[#F3ECE6] text-[#57454C]'
                  }`}
                >
                  {activeCompartment.linkedProductId ? 'In Product Library' : 'Standalone'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#6B5860]">
                <span>
                  Board:{' '}
                  <strong className="text-[#9D174D]">
                    {activeCompartment.boardName || 'Unassigned'}
                  </strong>
                </span>
                <span>
                  {activeCompartment.totalPins} {activeCompartment.totalPins === 1 ? 'pin' : 'pins'} ·{' '}
                  {activeCompartment.scheduledCount} scheduled · {activeCompartment.draftCount} draft ·{' '}
                  {activeCompartment.publishedCount} published
                </span>
                {activeCompartment.rotations.length > 0 && (
                  <span className="text-[#15803D] font-medium">
                    {activeCompartment.activeRotationCount > 0
                      ? `${activeCompartment.activeRotationCount} Daily Auto-Rotation Active`
                      : 'Daily Auto-Rotation Paused'}
                  </span>
                )}
              </div>

              {activeCompartment.etsyUrl && (
                <a
                  href={activeCompartment.etsyUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#C83E6B] hover:underline truncate max-w-full"
                >
                  {activeCompartment.etsyUrl} <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Step 1: Upload up to 30 Product Photos & Configure AI Analysis */}
      {showUploadStudio && (
      <section className="rounded-xl border border-[#EAE0D8] bg-white p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#EFE6DF] pb-4">
          <div>
            <h2 className="font-display text-xl font-semibold text-[#22181C]">
              Upload Product Photos (Up to {MAX_PRODUCT_PHOTOS}) → AI Random Pick &amp; Unique Pins
            </h2>
            <p className="mt-1 text-xs sm:text-sm text-[#6B5860]">
              Add up to {MAX_PRODUCT_PHOTOS} photos of one product. AI analyzes all photos together, picks randomly with zero repeated titles, assigns each pin to its respective board, and lets you configure a separate schedule per pin.
            </p>
          </div>
          <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#EAE0D8] bg-[#FAF6F2] px-3 py-1.5 text-[11px] font-medium text-[#57454C]">
            <Clock className="h-3.5 w-3.5 text-[#C83E6B]" />
            {getTimeZoneFullDisplay(activeTimeZone)}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left: Photo Dropzone & Compact Thumbnail Grid for up to 30 pics */}
          <div className="lg:col-span-6 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-[#22181C]">
                1. Add Photos of One Product ({uploadedImages.length}/{MAX_PRODUCT_PHOTOS})
              </label>
              {uploadedImages.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setUploadedImages([]);
                    setPrimaryImageIndex(null);
                  }}
                  className="text-[11px] font-semibold text-[#C83E6B] hover:underline"
                >
                  Clear All Photos
                </button>
              )}
            </div>

            <label className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-[#DFC9D1] bg-[#FCF9F6] px-4 py-6 text-center cursor-pointer transition-colors hover:border-[#C83E6B] hover:bg-[#FDF2F6]/40">
              {uploadingPhotos ? (
                <Loader2 className="h-7 w-7 text-[#C83E6B] animate-spin" />
              ) : (
                <ImagePlus className="h-7 w-7 text-[#C83E6B]" />
              )}
              <span className="mt-2 text-xs font-semibold text-[#22181C]">
                {uploadingPhotos && uploadProgress
                  ? `Uploading photo ${uploadProgress.done} of ${uploadProgress.total}...`
                  : `Click to upload 1–${MAX_PRODUCT_PHOTOS} product photos`}
              </span>
              <span className="mt-0.5 text-[11px] text-[#6B5860]">
                JPG, PNG, or WEBP · Select multiple angles at once (up to {MAX_PRODUCT_PHOTOS} shots)
              </span>
              <input
                type="file"
                accept="image/*"
                multiple
                disabled={uploadingPhotos || analyzing}
                onChange={handlePhotoFilesSelected}
                className="sr-only"
              />
            </label>

            {uploadedImages.length > 0 && (
              <div className="grid grid-cols-4 sm:grid-cols-5 gap-2 max-h-80 overflow-y-auto pr-1">
                {uploadedImages.map((imgUrl, idx) => {
                  const isMain = campaignMode === 'single_pin' && primaryImageIndex === idx;
                  return (
                    <div
                      key={`${imgUrl}-${idx}`}
                      className={`group relative aspect-square rounded-lg overflow-hidden border bg-[#FAF6F2] ${
                        isMain ? 'border-[#C83E6B] ring-2 ring-[#C83E6B]/30' : 'border-[#EAE0D8]'
                      }`}
                    >
                      <img src={imgUrl} alt={`Product shot ${idx + 1}`} className="h-full w-full object-cover" />
                      <span className="absolute top-1 left-1 rounded bg-black/65 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-white">
                        #{idx + 1}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveUploadedPhoto(idx)}
                        aria-label={`Remove photo ${idx + 1}`}
                        className="absolute top-1 right-1 rounded-full bg-black/65 p-0.5 text-white hover:bg-[#B91C1C]"
                      >
                        <X className="h-3 w-3" />
                      </button>
                      {campaignMode === 'single_pin' && (
                        <button
                          type="button"
                          onClick={() => setPrimaryImageIndex((prev) => (prev === idx ? null : idx))}
                          className={`absolute bottom-1 inset-x-1 rounded px-1 py-0.5 text-[9px] font-semibold ${
                            isMain ? 'bg-[#C83E6B] text-white' : 'bg-white/90 text-[#22181C]'
                          }`}
                        >
                          {isMain ? 'Locked' : 'Lock'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Framing Style */}
            <div className="pt-1 space-y-2">
              <label className="block text-xs font-semibold text-[#22181C]">Pin Image Framing (1000×1500)</label>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setFramingMode('contain_blur')}
                  className={`rounded-lg border p-2.5 text-left text-[11px] transition-colors ${
                    framingMode === 'contain_blur'
                      ? 'border-[#C83E6B] bg-[#FDF2F6]'
                      : 'border-[#EAE0D8] bg-[#FCF9F6]'
                  }`}
                >
                  <div className="font-semibold text-[#22181C]">Full Photo Card</div>
                  <div className="mt-0.5 text-[#6B5860]">No cropping</div>
                </button>
                <button
                  type="button"
                  onClick={() => setFramingMode('cover_crop')}
                  className={`rounded-lg border p-2.5 text-left text-[11px] transition-colors ${
                    framingMode === 'cover_crop'
                      ? 'border-[#C83E6B] bg-[#FDF2F6]'
                      : 'border-[#EAE0D8] bg-[#FCF9F6]'
                  }`}
                >
                  <div className="font-semibold text-[#22181C]">Edge-to-Edge 2:3</div>
                  <div className="mt-0.5 text-[#6B5860]">Full-bleed fill</div>
                </button>
                <button
                  type="button"
                  onClick={() => setFramingMode('headline_card')}
                  className={`rounded-lg border p-2.5 text-left text-[11px] transition-colors ${
                    framingMode === 'headline_card'
                      ? 'border-[#C83E6B] bg-[#FDF2F6]'
                      : 'border-[#EAE0D8] bg-[#FCF9F6]'
                  }`}
                >
                  <div className="font-semibold text-[#22181C]">Headline Overlay</div>
                  <div className="mt-0.5 text-[#6B5860]">Adds AI title</div>
                </button>
              </div>
            </div>
          </div>

          {/* Right: Product Context, Board Assignment & AI Selection */}
          <div className="lg:col-span-6 space-y-3.5">
            {products.length > 0 && (
              <div>
                <label className="block text-xs font-semibold text-[#22181C]">
                  Link to Product in Library (Uses Product&apos;s Respective Board)
                </label>
                <select
                  value={linkedProductId}
                  onChange={(e) => handleLinkProduct(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                >
                  <option value="">Standalone product (AI detects from photos)</option>
                  {products.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.name}
                      {p.boardName ? ` → Board: ${p.boardName}` : ''}
                    </option>
                  ))}
                </select>
                {linkedProduct?.boardName && (
                  <p className="mt-1 text-[11px] text-[#9D174D] font-medium">
                    Respective product board locked: {linkedProduct.boardName}
                  </p>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold text-[#22181C]">Product Name (Optional)</label>
                <input
                  type="text"
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  placeholder="Leave blank — AI detects from pics"
                  className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#22181C]">Destination Link (Optional)</label>
                <input
                  type="url"
                  value={etsyUrl}
                  onChange={(e) => setEtsyUrl(e.target.value)}
                  placeholder="https://yourshop.com/product"
                  className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#22181C]">Extra Notes for AI (Optional)</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. handmade ceramic mug, minimalist gift, 12oz matte finish"
                className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
              />
            </div>

            {/* AI Random Selection & Respective Board Controls */}
            <div className="rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#22181C]">
                  <Shuffle className="h-3.5 w-3.5 text-[#C83E6B]" />
                  2. AI Photo Selection &amp; Respective Board
                </span>
                <span className="text-[11px] font-medium text-[#15803D]">Zero repeated titles</span>
              </div>

              <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#EFE6DE] p-1">
                <button
                  type="button"
                  onClick={() => setCampaignMode('one_per_photo')}
                  className={`rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                    campaignMode === 'one_per_photo'
                      ? 'bg-white text-[#22181C] shadow-xs'
                      : 'text-[#6B5860]'
                  }`}
                >
                  All Photos ({uploadedImages.length || 0})
                </button>
                <button
                  type="button"
                  onClick={() => setCampaignMode('random_subset')}
                  className={`rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                    campaignMode === 'random_subset'
                      ? 'bg-white text-[#22181C] shadow-xs'
                      : 'text-[#6B5860]'
                  }`}
                >
                  Pick Random N
                </button>
                <button
                  type="button"
                  onClick={() => setCampaignMode('single_pin')}
                  className={`rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                    campaignMode === 'single_pin'
                      ? 'bg-white text-[#22181C] shadow-xs'
                      : 'text-[#6B5860]'
                  }`}
                >
                  1 Pin (AI Pick)
                </button>
              </div>

              {campaignMode === 'random_subset' && (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-[#DFD2C8] bg-white px-3 py-2">
                  <label className="text-[11px] font-semibold text-[#22181C]">
                    How many pins should AI randomly choose?
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={Math.max(1, uploadedImages.length || MAX_PRODUCT_PHOTOS)}
                    value={requestedPinCount}
                    onChange={(e) =>
                      setRequestedPinCount(
                        Math.max(1, Math.min(MAX_PRODUCT_PHOTOS, Number(e.target.value) || 1))
                      )
                    }
                    className="w-20 rounded-md border border-[#DFD2C8] bg-[#FCF9F6] px-2 py-1 text-center font-mono text-xs font-semibold text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#57454C]">
                <label className="inline-flex items-center gap-2 cursor-pointer font-medium text-[#22181C]">
                  <input
                    type="checkbox"
                    checked={photoOrderMode === 'random'}
                    onChange={(e) => setPhotoOrderMode(e.target.checked ? 'random' : 'ordered')}
                    className="h-3.5 w-3.5 rounded border-[#DFD2C8] text-[#C83E6B] focus:ring-[#C83E6B]"
                  />
                  AI picks &amp; orders photos randomly (no locked order)
                </label>
                {campaignMode === 'single_pin' && primaryImageIndex !== null && (
                  <button
                    type="button"
                    onClick={() => setPrimaryImageIndex(null)}
                    className="text-[11px] font-semibold text-[#C83E6B] hover:underline"
                  >
                    Locked #{primaryImageIndex + 1} · Switch back to AI random pick
                  </button>
                )}
              </div>

              {/* Respective Board Selection */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="block text-[11px] font-semibold text-[#22181C]">
                    Board Assignment Mode
                  </label>
                  <select
                    value={boardMatchingMode}
                    onChange={(e) => setBoardMatchingMode(e.target.value as PhotoBoardMatchingMode)}
                    className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                  >
                    <option value="selected">Use selected / product&apos;s respective board</option>
                    {boards.length > 0 && (
                      <option value="auto_match">AI Auto-match best board from Pinterest</option>
                    )}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#22181C]">
                    Default Pinterest Board (Editable Per Pin)
                  </label>
                  {boards.length > 0 ? (
                    <select
                      disabled={boardMatchingMode === 'auto_match'}
                      value={boardId}
                      onChange={(e) => setBoardId(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none disabled:opacity-60"
                    >
                      <option value="">
                        {selectedBoardName ? `Account Default (${selectedBoardName})` : 'Select board...'}
                      </option>
                      {boards.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="mt-1 rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1.5 text-xs text-[#6B5860] truncate">
                      {selectedBoardName || 'Connect Pinterest'}
                    </div>
                  )}
                </div>
              </div>

              {/* Initial Suggested Dates (Each pin has separate editable schedule below) */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 pt-1 border-t border-[#EAE0D8]">
                <div>
                  <label className="block text-[11px] font-semibold text-[#22181C]">
                    Initial Date ({tzShort})
                  </label>
                  <input
                    type="date"
                    min={todayInZone}
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1.5 font-mono text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#22181C]">
                    Initial Time ({tzShort})
                  </label>
                  <input
                    type="time"
                    value={scheduleTime}
                    onChange={(e) => setScheduleTime(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1.5 font-mono text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#22181C]">Initial Date Spread</label>
                  <select
                    value={cadence}
                    onChange={(e) => setCadence(e.target.value as 'daily' | 'same_date')}
                    className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-white px-2 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                  >
                    <option value="daily">1 Pin / Day (Editable per pin)</option>
                    <option value="same_date">Same Date (Editable per pin)</option>
                  </select>
                </div>
              </div>

              <label className="flex items-start gap-2 text-xs text-[#22181C] cursor-pointer pt-0.5">
                <input
                  type="checkbox"
                  checked={autoSchedule}
                  onChange={(e) => setAutoSchedule(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-[#DFD2C8] text-[#C83E6B] focus:ring-[#C83E6B]"
                />
                <span>
                  Auto-schedule immediately on creation (leave unchecked to set each pin&apos;s own schedule separately below first).
                </span>
              </label>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                disabled={analyzing || savingRotation || uploadingPhotos || uploadedImages.length === 0}
                onClick={handleAnalyzeAndDraft}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#C83E6B] px-4 py-3 text-xs font-semibold text-white transition-colors hover:bg-[#B0305B] disabled:opacity-50"
              >
                {analyzing ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Analyzing &amp; Writing Pins...
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4" />
                    Analyze Photos &amp; Write Unique Pins
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={savingRotation || analyzing || uploadingPhotos || uploadedImages.length === 0}
                onClick={async () => {
                  if (uploadedImages.length === 0) return;
                  setSavingRotation(true);
                  setFeedback(null);
                  try {
                    const chosenBoard = boards.find((b) => b.id === boardId);
                    const effectiveBoardId = boardId || linkedProduct?.boardId || selectedBoardId || null;
                    const effectiveBoardName =
                      chosenBoard?.name ||
                      (effectiveBoardId === linkedProduct?.boardId ? linkedProduct?.boardName : null) ||
                      (effectiveBoardId === selectedBoardId ? selectedBoardName : null);
                    const res = await api.createPhotoRotation({
                      linkedProductId: linkedProduct ? linkedProduct.id : null,
                      productName: productName.trim() || linkedProduct?.name || undefined,
                      etsyUrl: etsyUrl.trim() || undefined,
                      notes: notes.trim() || undefined,
                      images: uploadedImages,
                      framingMode,
                      boardId: effectiveBoardId,
                      boardName: effectiveBoardName,
                      boardMatchingMode,
                      rotationOrder,
                      dailyTime: scheduleTime,
                      timezoneLabel: activeTimeZone,
                      startDate,
                      enabled: true,
                      autoPublish: rotationAutoPublish,
                    });
                    setRotations((prev) => [res.campaign, ...prev]);
                    setUploadedImages([]);
                    setPrimaryImageIndex(null);
                    setFeedback({
                      type: 'success',
                      text: `Saved Daily Auto-Rotation for "${res.campaign.productName}" (${res.campaign.images.length} photos). Every day at ${res.campaign.dailyTime} ${tzShort} it picks 1 photo, writes a fresh unique title, and repeats the cycle.`,
                    });
                    await onRefreshAll();
                  } catch (err) {
                    setFeedback({
                      type: 'error',
                      text: err instanceof Error ? err.message : 'Unable to save daily auto-rotation campaign.',
                    });
                  } finally {
                    setSavingRotation(false);
                  }
                }}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-[#C83E6B] bg-[#FDF2F6] px-4 py-3 text-xs font-semibold text-[#9D174D] transition-colors hover:bg-[#FCE4ED] disabled:opacity-50"
              >
                {savingRotation ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Saving Auto-Rotation...
                  </>
                ) : (
                  <>
                    <Repeat className="h-4 w-4" />
                    Save Daily Auto-Rotation (1 Photo/Day)
                  </>
                )}
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#57454C]">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rotationOrder === 'random'}
                  onChange={(e) => setRotationOrder(e.target.checked ? 'random' : 'sequential')}
                  className="h-3.5 w-3.5 rounded border-[#DFD2C8] text-[#C83E6B] focus:ring-[#C83E6B]"
                />
                <span>Daily rotation picks randomly (unchecked = 1 → 2 → 3 → repeat)</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rotationAutoPublish}
                  onChange={(e) => setRotationAutoPublish(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-[#DFD2C8] text-[#C83E6B] focus:ring-[#C83E6B]"
                />
                <span>Auto-publish each day&apos;s pin</span>
              </label>
            </div>
          </div>
        </div>
      </section>
      )}

      {/* Latest AI Analysis Summary */}
      {latestAnalysis && (
        <section className="rounded-xl border border-[#DFC9D1] bg-[#FDF6F8] p-5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[#9D174D]">
              <Camera className="h-4 w-4 text-[#C83E6B]" />
              AI Vision Analysis · {latestAnalysis.detectedProductName}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium text-[#6B5860]">
              {latestAnalysis.recommendedBoardName && (
                <span className="rounded-md bg-white border border-[#EFE0E6] px-2 py-0.5 text-[#9D174D] font-semibold">
                  Matched Board: {latestAnalysis.recommendedBoardName}
                </span>
              )}
              <span>{latestAnalysis.usedAiVision ? 'Analyzed with Gemini Vision' : 'Structured Summary'}</span>
            </div>
          </div>
          <p className="text-xs sm:text-sm text-[#22181C] leading-relaxed">{latestAnalysis.productSummary}</p>
          <div className="text-xs text-[#57454C]">
            <strong>Target Buyer:</strong> {latestAnalysis.targetAudience}
          </div>
          {latestAnalysis.visualHighlights.length > 0 && (
            <ul className="flex flex-wrap gap-2 pt-1">
              {latestAnalysis.visualHighlights.map((item) => (
                <li
                  key={item}
                  className="inline-flex items-center gap-1 rounded-md border border-[#EFE0E6] bg-white px-2.5 py-1 text-[11px] text-[#47383D]"
                >
                  <CheckCircle2 className="h-3 w-3 text-[#C83E6B]" />
                  {item}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* All Product Compartments Card Grid (modeled after Product Library) */}
      {!activeCompartment && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-xl font-semibold text-[#22181C] flex items-center gap-2">
                <FolderOpen className="h-5 w-5 text-[#C83E6B]" />
                Product Compartments ({compartments.length})
              </h3>
              <p className="text-xs text-[#6B5860]">
                Every product has its own compartment with its daily auto-rotation and pins. Join any compartment with your Product Library ({linkedCompartmentCount} linked).
              </p>
            </div>
            <button
              type="button"
              onClick={() => loadPhotoPins()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFD2C8] bg-white px-3 py-1.5 text-xs font-semibold text-[#57454C] hover:bg-[#FAF6F2]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingPins ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          {compartments.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-[#EFE6DE] p-1">
                {(
                  [
                    ['all', `All (${compartments.length})`],
                    ['linked', `In Library (${linkedCompartmentCount})`],
                    ['standalone', `Standalone (${compartments.length - linkedCompartmentCount})`],
                    ['active_daily', `Active Daily (${compartments.filter((c) => c.activeRotationCount > 0).length})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setCompartmentFilter(key)}
                    className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                      compartmentFilter === key ? 'bg-white text-[#22181C] shadow-xs' : 'text-[#6B5860]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="relative w-full sm:w-64">
                <Search className="h-3.5 w-3.5 text-[#8C7A80] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={compartmentSearch}
                  onChange={(e) => setCompartmentSearch(e.target.value)}
                  placeholder="Search product or board..."
                  className="w-full rounded-lg border border-[#DFD2C8] bg-white pl-8 pr-3 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                />
              </div>
            </div>
          )}

          {loadingPins && compartments.length === 0 ? (
            <div className="rounded-xl border border-[#EAE0D8] bg-white p-10 text-center text-xs text-[#6B5860]">
              Loading product compartments...
            </div>
          ) : compartments.length === 0 ? (
            <div className="rounded-xl border border-[#EAE0D8] bg-white px-6 py-12 text-center space-y-2">
              <FolderOpen className="mx-auto h-8 w-8 text-[#C8A6B2]" />
              <div className="text-sm font-medium text-[#22181C]">No product compartments yet</div>
              <p className="text-xs text-[#6B5860]">
                Upload up to {MAX_PRODUCT_PHOTOS} photos of a product above to create its own compartment with AI pins or Daily Auto-Rotation.
              </p>
            </div>
          ) : visibleCompartments.length === 0 ? (
            <div className="rounded-xl border border-[#EAE0D8] bg-white px-6 py-10 text-center text-xs text-[#6B5860]">
              No product compartments match your current filter.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {visibleCompartments.map((comp) => {
                const topRotation = comp.rotations[0] ?? null;
                return (
                  <article
                    key={comp.key}
                    className="group rounded-xl border border-[#EAE0D8] bg-white overflow-hidden flex flex-col transition-shadow hover:shadow-sm"
                  >
                    <div
                      className="relative aspect-[4/3] w-full overflow-hidden bg-[#FAF6F2] cursor-pointer"
                      onClick={() => openCompartment(comp)}
                    >
                      {comp.coverImage ? (
                        <img
                          src={comp.coverImage}
                          alt={comp.productName}
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center">
                          <Camera className="h-8 w-8 text-[#C8A6B2]" />
                        </div>
                      )}
                      <span
                        className={`absolute top-2.5 left-2.5 rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide shadow-xs ${
                          comp.linkedProductId
                            ? 'bg-[#DCFCE7] text-[#15803D]'
                            : 'bg-white/95 text-[#57454C] border border-[#EAE0D8]'
                        }`}
                      >
                        {comp.linkedProductId ? 'In Library' : 'Standalone'}
                      </span>
                      {topRotation && (
                        <span
                          className={`absolute top-2.5 right-2.5 inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide shadow-xs ${
                            topRotation.enabled ? 'bg-[#15803D] text-white' : 'bg-[#57454C]/90 text-white'
                          }`}
                        >
                          <Repeat className="h-2.5 w-2.5" />
                          {topRotation.enabled ? `Daily · C${topRotation.cycleNumber}` : 'Paused'}
                        </span>
                      )}
                    </div>

                    <div className="p-4 flex-1 flex flex-col gap-3">
                      <div className="space-y-1">
                        <h4
                          className="font-display text-base font-semibold text-[#22181C] line-clamp-1 cursor-pointer hover:text-[#C83E6B]"
                          onClick={() => openCompartment(comp)}
                        >
                          {comp.productName}
                        </h4>
                        <div className="text-[11px] font-medium text-[#9D174D] truncate">
                          {comp.boardName ? `Board: ${comp.boardName}` : 'No Pinterest board assigned'}
                        </div>
                      </div>

                      <div className="grid grid-cols-4 gap-1.5 rounded-lg border border-[#F2EAE4] bg-[#FAF6F2] p-2 text-center">
                        <div>
                          <div className="font-mono text-xs font-semibold text-[#22181C]">{comp.totalPins}</div>
                          <div className="text-[9px] uppercase text-[#6B5860]">Pins</div>
                        </div>
                        <div>
                          <div className="font-mono text-xs font-semibold text-[#9D174D]">{comp.scheduledCount}</div>
                          <div className="text-[9px] uppercase text-[#6B5860]">Sched</div>
                        </div>
                        <div>
                          <div className="font-mono text-xs font-semibold text-[#57454C]">{comp.draftCount}</div>
                          <div className="text-[9px] uppercase text-[#6B5860]">Draft</div>
                        </div>
                        <div>
                          <div className="font-mono text-xs font-semibold text-[#15803D]">{comp.publishedCount}</div>
                          <div className="text-[9px] uppercase text-[#6B5860]">Live</div>
                        </div>
                      </div>

                      {comp.rotations.length > 0 && (
                        <div className="text-[11px] text-[#57454C] truncate">
                          {topRotation?.enabled
                            ? `Auto-rotation: ${topRotation.images.length} photos · daily ${topRotation.dailyTime} ${getTimeZoneShortLabel(
                                resolveIanaTimeZone(topRotation.timezoneLabel)
                              )}`
                            : `${comp.rotations.length} paused auto-rotation ${
                                comp.rotations.length === 1 ? 'campaign' : 'campaigns'
                              }`}
                        </div>
                      )}

                      <div className="mt-auto grid grid-cols-2 gap-2 pt-2 border-t border-[#F2EAE4]">
                        <button
                          type="button"
                          onClick={() => openCompartment(comp)}
                          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#C83E6B] px-3 py-2 text-xs font-semibold text-white hover:bg-[#B0305B]"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                          Open
                        </button>
                        <button
                          type="button"
                          onClick={() => setJoinLibraryTargetKey(comp.key)}
                          className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-semibold transition-colors ${
                            comp.linkedProductId
                              ? 'border-[#86EFAC] bg-[#F0FDF4] text-[#15803D] hover:bg-[#DCFCE7]'
                              : 'border-[#DFD2C8] bg-white text-[#22181C] hover:border-[#C83E6B] hover:text-[#9D174D]'
                          }`}
                        >
                          <Link2 className="h-3.5 w-3.5" />
                          {comp.linkedProductId ? 'Linked' : 'Join Library'}
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Inside Opened Compartment: Scoped Daily Auto-Rotation + Scoped Photo Pin Queue */}
      {activeCompartment && (
        <>
          {activeCompartment.rotations.length > 0 && (
            <section className="space-y-4">
              <div>
                <h3 className="font-display text-lg font-semibold text-[#22181C] flex items-center gap-2">
                  <Repeat className="h-4 w-4 text-[#C83E6B]" />
                  Daily Auto-Rotation for {activeCompartment.productName} ({activeCompartment.rotations.length})
                </h3>
                <p className="text-xs text-[#6B5860]">
                  Picks 1 product photo per day, writes a brand-new unique title, posts to its respective board, and repeats the cycle automatically.
                </p>
              </div>
              <div className="space-y-4">
                {activeCompartment.rotations.map((campaign) => (
                  <PhotoRotationCard
                    key={campaign.id}
                    campaign={campaign}
                    boards={boards}
                    pinterestConnected={pinterestConnected}
                    worldTimeZones={worldTimeZones}
                    onUpdated={(updated) =>
                      setRotations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
                    }
                    onDeleted={(id) => setRotations((prev) => prev.filter((c) => c.id !== id))}
                    onPinCreated={(pin) => setPhotoPins((prev) => [pin, ...prev])}
                    onNotify={setFeedback}
                    onRefreshAll={onRefreshAll}
                  />
                ))}
              </div>
            </section>
          )}

          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-semibold text-[#22181C]">
                  {activeCompartment.productName} Pins ({activeCompartment.totalPins})
                </h3>
                <p className="text-xs text-[#6B5860]">
                  Every pin in this compartment has its own separate board, date, time, and time zone setup ({scheduledCount} scheduled).
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => loadPhotoPins()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFD2C8] bg-white px-3 py-1.5 text-xs font-semibold text-[#57454C] hover:bg-[#FAF6F2]"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingPins ? 'animate-spin' : ''}`} />
                  Refresh
                </button>

                {draftOrFailedCount > 0 && pinterestConnected && (
                  <button
                    type="button"
                    disabled={schedulingAll}
                    onClick={handleScheduleAllDrafts}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#C83E6B] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#B0305B] disabled:opacity-50"
                  >
                    <CalendarClock className="h-3.5 w-3.5" />
                    {schedulingAll ? 'Scheduling...' : `Schedule All Drafts (${draftOrFailedCount})`}
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-[#EFE6DE] p-1 w-fit">
              {(['all', 'scheduled', 'draft', 'published', 'failed'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setStatusFilter(tab)}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold capitalize transition-colors ${
                    statusFilter === tab ? 'bg-white text-[#22181C] shadow-xs' : 'text-[#6B5860]'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>

            {filteredPins.length === 0 ? (
              <div className="rounded-xl border border-[#EAE0D8] bg-white px-6 py-10 text-center space-y-2">
                <Camera className="mx-auto h-7 w-7 text-[#C8A6B2]" />
                <div className="text-sm font-medium text-[#22181C]">No pins match this filter</div>
                <p className="text-xs text-[#6B5860]">
                  Switch tabs above or add more photos to draft new pins for this product.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {filteredPins.map((pin) => (
                  <PhotoPinCard
                    key={pin.id}
                    pin={pin}
                    boards={boards}
                    pinterestConnected={pinterestConnected}
                    defaultTimeZone={activeTimeZone}
                    worldTimeZones={worldTimeZones}
                    onUpdated={(updated) => setPhotoPins((prev) => prev.map((p) => (p.id === updated.id ? updated : p)))}
                    onDeleted={(id) => setPhotoPins((prev) => prev.filter((p) => p.id !== id))}
                    onNotify={setFeedback}
                    onRefreshAll={onRefreshAll}
                  />
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {/* Join with Product Library Modal */}
      {joinTargetCompartment && (
        <JoinLibraryModal
          compartment={joinTargetCompartment}
          products={products}
          boards={boards}
          onClose={() => setJoinLibraryTargetKey(null)}
          onSuccess={async ({ product, createdNew, linkedRotations, linkedPins }) => {
            const rotIds = new Set(joinTargetCompartment.rotations.map((r) => r.id));
            const pinIds = new Set(joinTargetCompartment.pins.map((p) => p.id));
            setRotations((prev) =>
              prev.map((r) => (rotIds.has(r.id) ? { ...r, linkedProductId: product.id } : r))
            );
            setPhotoPins((prev) =>
              prev.map((p) => (pinIds.has(p.id) ? { ...p, linkedProductId: product.id } : p))
            );
            if (selectedCompartmentKey === joinTargetCompartment.key) {
              setSelectedCompartmentKey(`lib:${product.id}`);
            }
            setJoinLibraryTargetKey(null);
            setFeedback({
              type: 'success',
              text: `${
                createdNew
                  ? `Added "${product.name}" to your Product Library`
                  : `Linked compartment to "${product.name}" in your Product Library`
              } (${linkedRotations} auto-rotation ${linkedRotations === 1 ? 'campaign' : 'campaigns'}, ${linkedPins} photo ${
                linkedPins === 1 ? 'pin' : 'pins'
              } connected).`,
            });
            await onRefreshAll();
          }}
        />
      )}
    </div>
  );
}
