import { ArrowRight, CalendarClock, CheckCircle2, Clock, ExternalLink, Layers, Sparkles } from 'lucide-react';
import { DEFAULT_TIMEZONE, getTimeZoneShortLabel, resolveIanaTimeZone } from '../timezones';
import type { DashboardSummary } from '../types';

interface DashboardViewProps {
  summary: DashboardSummary | null;
  loading: boolean;
  timeZone?: string;
  onNavigate: (tab: 'products' | 'generator' | 'gallery' | 'automation' | 'pinterest' | 'history') => void;
}

function formatDate(iso: string | null, timeZone: string): string {
  if (!iso) return 'Not scheduled';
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

export function DashboardView({ summary, loading, timeZone, onNavigate }: DashboardViewProps) {
  if (loading && !summary) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="h-28 rounded-xl border border-[#EAE0D8] bg-white p-5 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const s = summary;
  const activeTimeZone = resolveIanaTimeZone(
    timeZone ?? s?.nextScheduledPromotion.timezoneLabel ?? DEFAULT_TIMEZONE
  );

  const metrics = [
    {
      label: 'Total Digital PDF Products',
      value: s?.totalProducts ?? 0,
      sub: `${s?.activeProducts ?? 0} active in rotation`,
      action: () => onNavigate('products'),
    },
    {
      label: 'Total Pins Created',
      value: s?.totalPinsCreated ?? 0,
      sub: 'Vertical 1000 x 1500 PNGs',
      action: () => onNavigate('gallery'),
    },
    {
      label: 'Pins Published',
      value: s?.pinsPublished ?? 0,
      sub: s?.selectedBoardName ? `Board: ${s.selectedBoardName}` : 'Via Pinterest API v5',
      action: () => onNavigate('pinterest'),
    },
    {
      label: 'Pins Awaiting Approval',
      value: s?.pinsAwaitingApproval ?? 0,
      sub: 'Ready for review in gallery',
      action: () => onNavigate('gallery'),
    },
    {
      label: 'Products Promoted',
      value: s?.productsPromoted ?? 0,
      sub: 'Fair rotation coverage',
      action: () => onNavigate('products'),
    },
    {
      label: 'Next Scheduled Promotion',
      value: s?.nextScheduledPromotion.enabled
        ? formatDate(s.nextScheduledPromotion.nextRunAt, activeTimeZone)
        : 'Paused',
      sub: s?.nextScheduledPromotion.nextProduct
        ? `Next: ${s.nextScheduledPromotion.nextProduct.name}`
        : 'Add a product to queue',
      isTextValue: true,
      action: () => onNavigate('automation'),
    },
  ];

  return (
    <div className="space-y-8">
      {/* Primary KPI Grid */}
      <section aria-label="Storefront metrics" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {metrics.map((m) => (
          <button
            key={m.label}
            type="button"
            onClick={m.action}
            className="group text-left rounded-xl border border-[#EAE0D8] bg-white p-5 transition-colors hover:border-[#D9A7B8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C83E6B]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#6B5860]">{m.label}</span>
              <ArrowRight className="h-3.5 w-3.5 text-[#A48E96] opacity-0 transition-opacity group-hover:opacity-100" />
            </div>
            <div
              className={`mt-2.5 font-mono tabular-nums tracking-tight text-[#22181C] ${
                m.isTextValue ? 'text-lg font-semibold leading-snug' : 'text-3xl font-semibold'
              }`}
            >
              {m.value}
            </div>
            <p className="mt-1.5 truncate text-xs text-[#8C7A80]">{m.sub}</p>
          </button>
        ))}
      </section>

      {/* Two-column Operational Workspace: Rotation Queue + Recent Activity */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        {/* Fair Rotation Queue */}
        <section className="lg:col-span-7 rounded-xl border border-[#EAE0D8] bg-white overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#EFE6DF] px-5 py-4">
            <div>
              <h2 className="font-display text-lg font-semibold text-[#22181C]">Fair Product Rotation Queue</h2>
              <p className="text-xs text-[#6B5860]">
                Rotates through every active PDF (1 → 2 → 3 → repeat) without duplicating the same PDF back-to-back.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('generator')}
              className="inline-flex items-center gap-2 rounded-lg bg-[#C83E6B] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#B0305B] whitespace-nowrap shrink-0"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Generate Pins
            </button>
          </div>

          {!s || s.rotationQueue.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <Layers className="mx-auto h-8 w-8 text-[#C8A6B2]" />
              <p className="mt-3 text-sm font-medium text-[#22181C]">No active digital PDF products yet</p>
              <p className="mt-1 text-xs text-[#6B5860]">
                Add your first digital PDF listing to start fair rotation and AI pin creation.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('products')}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-[#DEC8D0] bg-[#FDF6F8] px-4 py-2 text-xs font-semibold text-[#9D174D] hover:bg-[#FCEBF0] transition-colors"
              >
                Add PDF Product
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[#EFE6DF] bg-[#FAF6F2] text-xs font-medium text-[#6B5860]">
                    <th className="px-5 py-2.5">Turn</th>
                    <th className="px-4 py-2.5">PDF Product</th>
                    <th className="px-4 py-2.5 text-right">Promotions</th>
                    <th className="px-5 py-2.5 text-right">Last Promoted</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F2EAE4]">
                  {s.rotationQueue.slice(0, 8).map((prod, index) => {
                    const doneThisCycle = (s.rotationCycleUsedIds ?? []).includes(prod.id);
                    return (
                      <tr key={prod.id} className="hover:bg-[#FDF9F6] transition-colors">
                        <td className="px-5 py-3 font-mono text-xs tabular-nums text-[#6B5860]">
                          {index === 0 ? (
                            <span className="font-semibold text-[#C83E6B]">01 · Next</span>
                          ) : doneThisCycle ? (
                            <span className="text-[#8C7A80]">{String(index + 1).padStart(2, '0')} · Done</span>
                          ) : (
                            String(index + 1).padStart(2, '0')
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-[#22181C] line-clamp-1">{prod.name}</div>
                          <div className="text-xs text-[#8C7A80] line-clamp-1">{prod.targetAudience}</div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-[#22181C]">
                          {prod.promotionCount}
                        </td>
                        <td className="px-5 py-3 text-right font-mono text-xs tabular-nums text-[#6B5860]">
                          {prod.lastPromotedAt ? formatDate(prod.lastPromotedAt, activeTimeZone) : 'Never'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Automation & Connection Status + Recent Activity */}
        <section className="lg:col-span-5 space-y-6">
          <div className="rounded-xl border border-[#EAE0D8] bg-white p-5 space-y-4">
            <div className="flex items-center justify-between gap-4">
              <h2 className="font-display text-lg font-semibold text-[#22181C]">Workflow Readiness</h2>
              <button
                type="button"
                onClick={() => onNavigate('automation')}
                className="text-xs font-medium text-[#C83E6B] hover:underline whitespace-nowrap shrink-0"
              >
                Configure
              </button>
            </div>

            <div className="divide-y divide-[#F2EAE4] text-sm">
              <div className="flex items-center justify-between py-2.5">
                <div className="flex items-center gap-2.5 text-[#47383D]">
                  <CalendarClock className="h-4 w-4 text-[#C83E6B]" />
                  <span>Daily Schedule</span>
                </div>
                <span className="font-mono text-xs tabular-nums text-[#22181C]">
                  {s?.nextScheduledPromotion.enabled
                    ? `Active · ${s.nextScheduledPromotion.pinsPerDay} ${
                        s.nextScheduledPromotion.pinsPerDay === 1 ? 'pin' : 'pins'
                      }/day`
                    : 'Paused'}
                </span>
              </div>

              <div className="flex items-center justify-between py-2.5">
                <div className="flex items-center gap-2.5 text-[#47383D]">
                  <Clock className="h-4 w-4 text-[#C83E6B]" />
                  <span>Publishing Mode</span>
                </div>
                <span className="text-xs font-medium text-[#22181C]">
                  {s?.nextScheduledPromotion.publishingMode === 'auto'
                    ? 'Scheduled Publishing'
                    : 'Manual Approval'}
                </span>
              </div>

              <div className="flex items-center justify-between py-2.5">
                <div className="flex items-center gap-2.5 text-[#47383D]">
                  <CheckCircle2 className="h-4 w-4 text-[#C83E6B]" />
                  <span>Pinterest API</span>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('pinterest')}
                  className="text-xs font-medium text-[#C83E6B] hover:underline"
                >
                  {s?.pinterestConnected
                    ? `Connected · ${s.selectedBoardName || 'Select board'}`
                    : 'Connect Account'}
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[#EAE0D8] bg-white overflow-hidden">
            <div className="flex items-center justify-between border-b border-[#EFE6DF] px-5 py-3.5">
              <h2 className="font-display text-base font-semibold text-[#22181C]">Recent Activity</h2>
              <button
                type="button"
                onClick={() => onNavigate('history')}
                className="text-xs font-medium text-[#C83E6B] hover:underline"
              >
                View all
              </button>
            </div>
            {!s || s.recentActivity.length === 0 ? (
              <div className="px-5 py-8 text-center text-xs text-[#8C7A80]">
                No pins generated or published yet.
              </div>
            ) : (
              <ul className="divide-y divide-[#F2EAE4]">
                {s.recentActivity.slice(0, 5).map((item) => (
                  <li key={item.id} className="px-5 py-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[#22181C] truncate">{item.productName}</span>
                      <span className="font-mono text-[11px] tabular-nums text-[#8C7A80] shrink-0">
                        {formatDate(item.createdAt, activeTimeZone)}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-2 text-[#6B5860]">
                      <span className="truncate">
                        {item.designConcept} · {item.details}
                      </span>
                      {item.pinterestUrl && (
                        <a
                          href={item.pinterestUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-[#C83E6B] hover:underline shrink-0"
                        >
                          Pin <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
