import { useState, useEffect } from 'react';
import { CalendarClock, Check, Copy, ExternalLink, Play, RefreshCw, ShieldAlert } from 'lucide-react';
import { api } from '../api';
import { CLOUDFLARE_MODEL_OPTIONS, POLLINATIONS_MODEL_OPTIONS } from '../modelCatalog';
import type {
  AutomationSettings,
  BoardSelectionMode,
  EtsyProduct,
  ImageSourceMode,
  PinterestBoard,
  PublishingMode,
} from '../types';

interface AutomationSettingsViewProps {
  settings: AutomationSettings | null;
  rotationQueue: EtsyProduct[];
  pinterestConnected: boolean;
  boards?: PinterestBoard[];
  selectedBoardId?: string | null;
  selectedBoardName?: string | null;
  onRefresh: () => Promise<void>;
  onRefreshPinterest?: () => Promise<void>;
}

function formatPktDateTime(iso: string | null | undefined, fallback: string): string {
  if (!iso) return fallback;
  const d = new Date(iso.endsWith('Z') || iso.includes('+') ? iso : `${iso}Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toLocaleString(undefined, {
    timeZone: 'Asia/Karachi',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })} PKT`;
}

export function AutomationSettingsView({
  settings,
  rotationQueue,
  pinterestConnected,
  boards = [],
  selectedBoardId = null,
  selectedBoardName = null,
  onRefresh,
  onRefreshPinterest,
}: AutomationSettingsViewProps) {
  const [enabled, setEnabled] = useState(settings?.enabled ?? false);
  const [pinsPerDay, setPinsPerDay] = useState<2 | 3>(settings?.pinsPerDay ?? 2);
  const [runTimeUtc, setRunTimeUtc] = useState(settings?.runTimeUtc ?? '19:00');
  const [publishingMode, setPublishingMode] = useState<PublishingMode>(settings?.publishingMode ?? 'manual');
  const [autoPublishConfirmed, setAutoPublishConfirmed] = useState(settings?.autoPublishConfirmed ?? false);
  const [preferredImageMode, setPreferredImageMode] = useState<ImageSourceMode>(
    settings?.preferredImageMode ?? 'editorial_composite'
  );
  const [cloudflareModel, setCloudflareModel] = useState<string>(settings?.cloudflareModel ?? '');
  const [pollinationsModel, setPollinationsModel] = useState<string>(settings?.pollinationsModel ?? '');
  const [boardSelectionMode, setBoardSelectionMode] = useState<BoardSelectionMode>(
    settings?.boardSelectionMode ?? 'smart'
  );
  const [defaultBoardId, setDefaultBoardId] = useState<string>(selectedBoardId ?? '');
  const [refreshingBoards, setRefreshingBoards] = useState(false);
  const [saving, setSaving] = useState(false);
  const [runningNow, setRunningNow] = useState(false);
  const [copiedTick, setCopiedTick] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; message: string } | null>(null);

  const cronTickPath = settings?.cronKey
    ? `/api/automation/tick?key=${encodeURIComponent(settings.cronKey)}`
    : '/api/automation/tick';
  const cronTickUrl = typeof window !== 'undefined' ? `${window.location.origin}${cronTickPath}` : cronTickPath;

  const handleCopyTick = async () => {
    await navigator.clipboard.writeText(cronTickUrl);
    setCopiedTick(true);
    setTimeout(() => setCopiedTick(false), 2000);
  };

  useEffect(() => {
    if (settings) {
      setEnabled(settings.enabled);
      setPinsPerDay(settings.pinsPerDay);
      setRunTimeUtc(settings.runTimeUtc);
      setPublishingMode(settings.publishingMode);
      setAutoPublishConfirmed(settings.autoPublishConfirmed);
      setPreferredImageMode(settings.preferredImageMode);
      setCloudflareModel(settings.cloudflareModel ?? '');
      setPollinationsModel(settings.pollinationsModel ?? '');
      setBoardSelectionMode(settings.boardSelectionMode);
    }
  }, [settings]);

  useEffect(() => {
    if (selectedBoardId !== undefined) {
      setDefaultBoardId(selectedBoardId ?? '');
    }
  }, [selectedBoardId]);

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
      await api.updateAutomation({
        enabled,
        pinsPerDay,
        runTimeUtc,
        timezoneLabel: 'PKT',
        publishingMode,
        autoPublishConfirmed,
        preferredImageMode,
        boardSelectionMode,
        cloudflareModel,
        pollinationsModel,
      });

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
      setFeedback({
        type: 'success',
        message:
          publishingMode === 'auto' && !enabled
            ? 'Auto-Publish saved. Turn on "Server-Side Daily Scheduler" above so it runs automatically on schedule.'
            : publishingMode === 'auto'
            ? `Auto-Publish active! Daily pins will generate and publish automatically at ${runTimeUtc} PKT.`
            : 'Daily schedule and board settings saved.',
      });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Unable to save settings.' });
    } finally {
      setSaving(false);
    }
  };

  const handleRunNow = async () => {
    setRunningNow(true);
    setFeedback(null);
    try {
      const res = await api.runAutomationNow();
      await onRefresh();
      setFeedback({ type: 'success', message: res.summary });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Scheduled run failed.' });
    } finally {
      setRunningNow(false);
    }
  };

  const activeDefaultBoardName =
    boards.find((b) => b.id === defaultBoardId)?.name || selectedBoardName || null;
  const nextProduct = rotationQueue[0] ?? null;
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
              disabled={runningNow || rotationQueue.length === 0}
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

          {/* Scheduler Active Switch */}
          <div className="flex items-center justify-between gap-4 rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-4">
            <div>
              <div className="text-sm font-semibold text-[#22181C]">Server-Side Daily Scheduler</div>
              <p className="text-xs text-[#6B5860]">
                Selects the next product daily, picks fresh random pages from uploaded PDFs, and renders varied realistic styles, colors, and occasional human-hand mockups.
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

          {/* Pins per day & Time */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-[#22181C]">Daily Pin Volume (1 PDF / Day)</label>
              <div className="mt-2 flex items-center gap-1 rounded-lg bg-[#F5EDE6] p-1">
                <button
                  type="button"
                  onClick={() => setPinsPerDay(2)}
                  className={`flex-1 rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                    pinsPerDay === 2 ? 'bg-white text-[#22181C] shadow-xs' : 'text-[#6B5860]'
                  }`}
                >
                  2 Pins / Day (Default)
                </button>
                <button
                  type="button"
                  onClick={() => setPinsPerDay(3)}
                  className={`flex-1 rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                    pinsPerDay === 3 ? 'bg-white text-[#22181C] shadow-xs' : 'text-[#6B5860]'
                  }`}
                >
                  3 Pins / Day
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#22181C]">Daily Run Time (Pakistan Time · PKT)</label>
              <input
                type="time"
                value={runTimeUtc}
                onChange={(e) => setRunTimeUtc(e.target.value)}
                className="mt-2 w-full rounded-lg border border-[#DFD2C8] bg-white px-3.5 py-2 font-mono text-sm text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-[#8C7A80]">Asia/Karachi (UTC+5)</p>
            </div>
          </div>

          {/* Preferred Image Mode */}
          <div>
            <label className="block text-xs font-semibold text-[#22181C]">Scheduled 1000×1500 Image Engine</label>
            <div className="mt-2 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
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
                      {enabled ? `Active (${runTimeUtc} PKT)` : 'Paused'}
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
            <div className="flex items-center gap-2 text-sm font-semibold text-[#22181C]">
              <CalendarClock className="h-4 w-4 text-[#C83E6B]" />
              Schedule Status
            </div>
            <dl className="divide-y divide-[#F2EAE4] text-xs">
              <div className="flex justify-between py-2">
                <dt className="text-[#6B5860]">Next Scheduled Run</dt>
                <dd className="font-mono tabular-nums text-[#22181C]">
                  {formatPktDateTime(settings?.nextScheduledAt, 'Paused')}
                </dd>
              </div>
              <div className="flex justify-between py-2">
                <dt className="text-[#6B5860]">Last Run</dt>
                <dd className="font-mono tabular-nums text-[#22181C]">
                  {formatPktDateTime(settings?.lastRunAt, 'Never')}
                </dd>
              </div>
              <div className="flex justify-between gap-2 py-2">
                <dt className="text-[#6B5860] shrink-0">Next Product in Queue</dt>
                <dd className="font-medium text-[#22181C] truncate max-w-[200px]">
                  {rotationQueue[0]?.name || 'None'}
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
              <p className="rounded-lg bg-[#FAF6F2] p-3 text-xs text-[#57454C]">{settings.lastRunSummary}</p>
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
              (every 15 minutes or once daily after your PKT run time) to wake the server and run due pins:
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

