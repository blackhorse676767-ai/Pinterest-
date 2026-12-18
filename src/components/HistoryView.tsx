import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { DEFAULT_TIMEZONE, getTimeZoneShortLabel, resolveIanaTimeZone } from '../timezones';
import type { HistoryEntry } from '../types';

interface HistoryViewProps {
  history: HistoryEntry[];
  timeZone?: string;
}

function formatDate(iso: string, timeZone: string): string {
  const d = new Date(iso.endsWith('Z') || iso.includes('+') ? iso : `${iso}Z`);
  if (Number.isNaN(d.getTime())) return iso;
  const resolved = resolveIanaTimeZone(timeZone);
  const shortLabel = getTimeZoneShortLabel(resolved, d);
  return `${d.toLocaleString(undefined, {
    timeZone: resolved,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })} ${shortLabel}`;
}

function eventLabel(type: HistoryEntry['eventType']): { text: string; color: string } {
  switch (type) {
    case 'published':
      return { text: 'Published', color: 'text-[#15803D]' };
    case 'publish_failed':
      return { text: 'Publish Failed', color: 'text-[#B91C1C]' };
    case 'approved':
      return { text: 'Approved', color: 'text-[#9D174D]' };
    case 'rejected':
      return { text: 'Rejected', color: 'text-[#8C7A80]' };
    case 'scheduler_run':
      return { text: 'Scheduler Run', color: 'text-[#6D28D9]' };
    default:
      return { text: 'Generated', color: 'text-[#22181C]' };
  }
}

export function HistoryView({ history, timeZone }: HistoryViewProps) {
  const [query, setQuery] = useState('');
  const resolvedTimeZone = resolveIanaTimeZone(timeZone ?? DEFAULT_TIMEZONE);

  const filtered = history.filter((item) => {
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return (
      item.productName.toLowerCase().includes(q) ||
      item.designConcept.toLowerCase().includes(q) ||
      item.seoTitle.toLowerCase().includes(q) ||
      item.details.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="max-w-md flex-1 min-w-[220px]">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search history by product, concept, or SEO title..."
            className="w-full rounded-lg border border-[#DFD2C8] bg-white px-3.5 py-2 text-sm text-[#22181C] placeholder-[#9E8B92] focus:border-[#C83E6B] focus:outline-none"
          />
        </div>
        <div className="font-mono text-xs tabular-nums text-[#6B5860]">{filtered.length} records</div>
      </div>

      <section className="rounded-xl border border-[#EAE0D8] bg-white overflow-hidden">
        {filtered.length === 0 ? (
          <div className="px-6 py-14 text-center text-sm text-[#6B5860]">
            No pin generation or publishing history recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#EFE6DF] bg-[#FAF6F2] font-medium text-[#6B5860]">
                  <th className="px-5 py-3">Date</th>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3">Design Concept & Title</th>
                  <th className="px-4 py-3">Event</th>
                  <th className="px-5 py-3 text-right">Pinterest URL</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F2EAE4]">
                {filtered.map((row) => {
                  const ev = eventLabel(row.eventType);
                  return (
                    <tr key={row.id} className="hover:bg-[#FDF9F6] transition-colors">
                      <td className="px-5 py-3 font-mono tabular-nums text-[#6B5860] whitespace-nowrap">
                        {formatDate(row.createdAt, resolvedTimeZone)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-[#22181C]">{row.productName}</div>
                        {row.productId && (
                          <div className="font-mono text-[11px] text-[#8C7A80]">ID #{row.productId}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 max-w-md">
                        <div className="font-medium text-[#22181C] truncate">{row.seoTitle}</div>
                        <div className="text-[#6B5860] truncate">
                          {row.designConcept} · {row.details}
                        </div>
                      </td>
                      <td className={`px-4 py-3 font-semibold whitespace-nowrap ${ev.color}`}>{ev.text}</td>
                      <td className="px-5 py-3 text-right whitespace-nowrap">
                        {row.pinterestUrl ? (
                          <a
                            href={row.pinterestUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-semibold text-[#C83E6B] hover:underline"
                          >
                            View Pin <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <span className="text-[#A48E96]">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
