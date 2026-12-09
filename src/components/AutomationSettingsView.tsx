import { useState, useEffect } from 'react';
import { CalendarClock, Play, ShieldAlert } from 'lucide-react';
import { api } from '../api';
import type { AutomationSettings, EtsyProduct, ImageSourceMode, PublishingMode } from '../types';

interface AutomationSettingsViewProps {
  settings: AutomationSettings | null;
  rotationQueue: EtsyProduct[];
  pinterestConnected: boolean;
  onRefresh: () => Promise<void>;
}

export function AutomationSettingsView({
  settings,
  rotationQueue,
  pinterestConnected,
  onRefresh,
}: AutomationSettingsViewProps) {
  const [enabled, setEnabled] = useState(settings?.enabled ?? false);
  const [pinsPerDay, setPinsPerDay] = useState<2 | 3>(settings?.pinsPerDay ?? 2);
  const [runTimeUtc, setRunTimeUtc] = useState(settings?.runTimeUtc ?? '14:00');
  const [publishingMode, setPublishingMode] = useState<PublishingMode>(settings?.publishingMode ?? 'manual');
  const [autoPublishConfirmed, setAutoPublishConfirmed] = useState(settings?.autoPublishConfirmed ?? false);
  const [preferredImageMode, setPreferredImageMode] = useState<ImageSourceMode>(
    settings?.preferredImageMode ?? 'editorial_composite'
  );
  const [saving, setSaving] = useState(false);
  const [runningNow, setRunningNow] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; message: string } | null>(null);

  useEffect(() => {
    if (settings) {
      setEnabled(settings.enabled);
      setPinsPerDay(settings.pinsPerDay);
      setRunTimeUtc(settings.runTimeUtc);
      setPublishingMode(settings.publishingMode);
      setAutoPublishConfirmed(settings.autoPublishConfirmed);
      setPreferredImageMode(settings.preferredImageMode);
    }
  }, [settings]);

  const handleSave = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      await api.updateAutomation({
        enabled,
        pinsPerDay,
        runTimeUtc,
        publishingMode,
        autoPublishConfirmed,
        preferredImageMode,
      });
      await onRefresh();
      setFeedback({ type: 'success', message: 'Daily automation settings saved.' });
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
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Automation run failed.' });
    } finally {
      setRunningNow(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        <section className="lg:col-span-7 rounded-xl border border-[#EAE0D8] bg-white p-6 space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#EFE6DF] pb-4">
            <div>
              <h2 className="font-display text-xl font-semibold text-[#22181C]">Daily Automation & Publishing</h2>
              <p className="mt-1 text-sm text-[#6B5860]">
                Configure how many pins are generated daily on the server and whether pins wait for approval or auto-publish.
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
                Automatically selects the next fair-rotation product once per day at the scheduled UTC time.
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
              <label className="block text-xs font-semibold text-[#22181C]">Daily Run Time (UTC)</label>
              <input
                type="time"
                value={runTimeUtc}
                onChange={(e) => setRunTimeUtc(e.target.value)}
                className="mt-2 w-full rounded-lg border border-[#DFD2C8] bg-white px-3.5 py-2 font-mono text-sm text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
              />
            </div>
          </div>

          {/* Preferred Image Mode */}
          <div>
            <label className="block text-xs font-semibold text-[#22181C]">Automated 1000×1500 Image Engine</label>
            <div className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setPreferredImageMode('editorial_composite')}
                className={`rounded-xl border p-3 text-left text-xs transition-colors ${
                  preferredImageMode === 'editorial_composite'
                    ? 'border-[#C83E6B] bg-[#FDF2F6]'
                    : 'border-[#EAE0D8] bg-[#FCF9F6]'
                }`}
              >
                <div className="font-semibold text-[#22181C]">Editorial 1000×1500 Composite</div>
                <div className="mt-0.5 text-[#6B5860]">Uses your product image + Gemini copy</div>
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
                <div className="font-semibold text-[#22181C]">Gemini AI Image Generation</div>
                <div className="mt-0.5 text-[#6B5860]">Requires paid GEMINI_API_KEY</div>
              </button>
            </div>
          </div>

          {/* Publishing Modes */}
          <div className="space-y-3 border-t border-[#EFE6DF] pt-5">
            <label className="block text-xs font-semibold text-[#22181C]">Publishing Mode</label>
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
                <div className="text-xs font-semibold text-[#22181C]">Automatic Publishing Mode</div>
                <p className="mt-1 text-xs text-[#6B5860]">
                  Publishes daily pins directly to your selected Pinterest board after confirmation.
                </p>
              </button>
            </div>

            {publishingMode === 'auto' && (
              <div className="rounded-xl border border-[#F3D0DC] bg-[#FDF6F8] p-4 space-y-2.5">
                <div className="flex items-start gap-2 text-xs text-[#9D174D]">
                  <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>
                    {pinterestConnected
                      ? 'Explicit opt-in required before pins publish automatically without manual review.'
                      : 'Connect your Pinterest account and select a board first; otherwise pins will safely wait in Awaiting Approval.'}
                  </span>
                </div>
                <label className="flex items-start gap-2.5 text-xs font-medium text-[#22181C]">
                  <input
                    type="checkbox"
                    checked={autoPublishConfirmed}
                    onChange={(e) => setAutoPublishConfirmed(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-[#DFD2C8] text-[#C83E6B] focus:ring-[#C83E6B]"
                  />
                  I explicitly enable Automatic Publishing Mode for daily scheduled pins.
                </label>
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
              {saving ? 'Saving...' : 'Save Automation Settings'}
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
                  {settings?.nextScheduledAt
                    ? new Date(settings.nextScheduledAt).toLocaleString()
                    : 'Paused'}
                </dd>
              </div>
              <div className="flex justify-between py-2">
                <dt className="text-[#6B5860]">Last Run</dt>
                <dd className="font-mono tabular-nums text-[#22181C]">
                  {settings?.lastRunAt ? new Date(`${settings.lastRunAt}Z`).toLocaleString() : 'Never'}
                </dd>
              </div>
              <div className="flex justify-between py-2">
                <dt className="text-[#6B5860]">Next Product in Queue</dt>
                <dd className="font-medium text-[#22181C] truncate max-w-[200px]">
                  {rotationQueue[0]?.name || 'None'}
                </dd>
              </div>
            </dl>
            {settings?.lastRunSummary && (
              <p className="rounded-lg bg-[#FAF6F2] p-3 text-xs text-[#57454C]">{settings.lastRunSummary}</p>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
