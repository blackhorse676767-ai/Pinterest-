import { useEffect, useMemo, useState, type ChangeEvent } from 'react';
import {
  AlertCircle,
  CalendarClock,
  Camera,
  CheckCircle2,
  Clock,
  ExternalLink,
  ImagePlus,
  Loader2,
  RefreshCw,
  Save,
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
  const [latestAnalysis, setLatestAnalysis] = useState<PhotoPinAnalysisSummary | null>(null);
  const [photoPins, setPhotoPins] = useState<ScheduledPhotoPin[]>([]);
  const [loadingPins, setLoadingPins] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'all' | 'scheduled' | 'draft' | 'published' | 'failed'>('all');
  const [schedulingAll, setSchedulingAll] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadPhotoPins = async () => {
    setLoadingPins(true);
    try {
      const res = await api.getPhotoPins('all');
      setPhotoPins(res.pins);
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

  const handleScheduleAllDrafts = async () => {
    setSchedulingAll(true);
    setFeedback(null);
    try {
      const draftIds = photoPins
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

  const filteredPins = photoPins.filter((p) => (statusFilter === 'all' ? true : p.status === statusFilter));
  const draftOrFailedCount = photoPins.filter((p) => p.status === 'draft' || p.status === 'failed').length;
  const scheduledCount = photoPins.filter((p) => p.status === 'scheduled').length;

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

      {/* Step 1: Upload up to 30 Product Photos & Configure AI Analysis */}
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

            <button
              type="button"
              disabled={analyzing || uploadingPhotos || uploadedImages.length === 0}
              onClick={handleAnalyzeAndDraft}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#C83E6B] px-5 py-3 text-xs sm:text-sm font-semibold text-white transition-colors hover:bg-[#B0305B] disabled:opacity-50"
            >
              {analyzing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  AI is Analyzing Photos &amp; Writing Unique Pins...
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  Analyze Photos &amp; Write Unique Pins
                </>
              )}
            </button>
          </div>
        </div>
      </section>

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

      {/* Photo Pin Queue — Separate Schedule & Board Setup per Pin */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-lg font-semibold text-[#22181C]">
              Photo Pin Queue ({photoPins.length})
            </h3>
            <p className="text-xs text-[#6B5860]">
              Every pin has its own separate board, date, time, and time zone setup ({scheduledCount} scheduled).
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

        {loadingPins && photoPins.length === 0 ? (
          <div className="rounded-xl border border-[#EAE0D8] bg-white p-10 text-center text-xs text-[#6B5860]">
            Loading photo pins...
          </div>
        ) : filteredPins.length === 0 ? (
          <div className="rounded-xl border border-[#EAE0D8] bg-white px-6 py-12 text-center space-y-2">
            <Camera className="mx-auto h-8 w-8 text-[#C8A6B2]" />
            <div className="text-sm font-medium text-[#22181C]">No photo pins in this view yet</div>
            <p className="text-xs text-[#6B5860]">
              Upload up to {MAX_PRODUCT_PHOTOS} photos of a product above to let AI pick randomly, write unique titles, and set separate schedules per pin.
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
    </div>
  );
}
