import { useState } from 'react';
import {
  Check,
  ExternalLink,
  Eye,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import { CLOUDFLARE_MODEL_OPTIONS, POLLINATIONS_MODEL_OPTIONS } from '../modelCatalog';
import { countPromptWords, enforceWordLimitWhileTyping, MAX_CUSTOM_IMAGE_PROMPT_WORDS } from '../promptLimits';
import type { EtsyProduct, GeneratedPin, ImageSourceMode, PinStatus, PinterestBoard } from '../types';

interface DesignGalleryViewProps {
  pins: GeneratedPin[];
  products: EtsyProduct[];
  boards: PinterestBoard[];
  pinterestConnected: boolean;
  defaultBoardId: string | null;
  defaultBoardName: string | null;
  defaultCloudflareModel?: string;
  defaultPollinationsModel?: string;
  onRefresh: () => Promise<void>;
  onGoToPinterest: () => void;
}

const STATUS_TABS: { id: string; label: string }[] = [
  { id: 'all', label: 'All Pins' },
  { id: 'pending_approval', label: 'Awaiting Approval' },
  { id: 'approved', label: 'Approved' },
  { id: 'published', label: 'Published' },
  { id: 'failed', label: 'Failed' },
  { id: 'rejected', label: 'Rejected' },
];

function getStatusLabel(status: PinStatus): { text: string; colorClass: string } {
  switch (status) {
    case 'published':
      return { text: 'Published on Pinterest', colorClass: 'text-[#15803D]' };
    case 'approved':
      return { text: 'Approved · Ready to publish', colorClass: 'text-[#9D174D]' };
    case 'rejected':
      return { text: 'Rejected', colorClass: 'text-[#8C7A80]' };
    case 'failed':
      return { text: 'Publish failed', colorClass: 'text-[#B91C1C]' };
    default:
      return { text: 'Awaiting approval', colorClass: 'text-[#B45309]' };
  }
}

export function DesignGalleryView({
  pins,
  products,
  boards,
  pinterestConnected,
  defaultBoardId,
  defaultBoardName,
  defaultCloudflareModel = '',
  defaultPollinationsModel = '',
  onRefresh,
  onGoToPinterest,
}: DesignGalleryViewProps) {
  const [statusFilter, setStatusFilter] = useState('all');
  const [productFilter, setProductFilter] = useState<string>('all');
  const [selectedPin, setSelectedPin] = useState<GeneratedPin | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editEtsyUrl, setEditEtsyUrl] = useState('');
  const [editBoardId, setEditBoardId] = useState('');
  const [cloudflareModel, setCloudflareModel] = useState(defaultCloudflareModel);
  const [pollinationsModel, setPollinationsModel] = useState(defaultPollinationsModel);
  const [regenPrompt, setRegenPrompt] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [publishingBatch, setPublishingBatch] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [checkingQuality, setCheckingQuality] = useState(false);
  const [verifyingPinterest, setVerifyingPinterest] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; message: string } | null>(null);

  const approvedCount = pins.filter((p) => p.status === 'approved').length;
  const pendingCount = pins.filter((p) => p.status === 'pending_approval').length;

  const filteredPins = pins.filter((p) => {
    if (statusFilter !== 'all' && p.status !== statusFilter) return false;
    if (productFilter !== 'all' && String(p.productId) !== productFilter) return false;
    return true;
  });

  const openInspector = (pin: GeneratedPin) => {
    setSelectedPin(pin);
    setEditTitle(pin.seoTitle);
    setEditDesc(pin.seoDescription);
    setEditEtsyUrl(pin.etsyUrl);
    setEditBoardId(pin.boardId || defaultBoardId || '');
    setRegenPrompt('');
    setFeedback(null);
  };

  const handleStatusChange = async (pin: GeneratedPin, status: 'approved' | 'rejected') => {
    setBusyId(pin.id);
    setFeedback(null);
    try {
      const { pin: updated } = await api.updatePin(pin.id, { status });
      if (selectedPin?.id === pin.id) setSelectedPin(updated);
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Status update failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveEdits = async () => {
    if (!selectedPin) return;
    setBusyId(selectedPin.id);
    setFeedback(null);
    try {
      const boardObj = boards.find((b) => b.id === editBoardId);
      const safeTitle = editTitle.trim() || selectedPin.seoTitle;
      const { pin: updated } = await api.updatePin(selectedPin.id, {
        seoTitle: safeTitle,
        seoDescription: editDesc,
        hashtags: [],
        etsyUrl: editEtsyUrl,
        boardId: editBoardId || null,
        boardName: boardObj ? boardObj.name : selectedPin.boardName || defaultBoardName,
      });
      setEditTitle(updated.seoTitle);
      setSelectedPin(updated);
      setFeedback({ type: 'success', message: 'Pin metadata saved.' });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Save failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleRegenerateImage = async (mode: ImageSourceMode) => {
    if (!selectedPin) return;
    setRegenerating(true);
    setFeedback(null);
    try {
      const { pin: updated, qualityReport } = await api.regeneratePinImage(selectedPin.id, mode, {
        cloudflareModel: mode === 'cloudflare_ai' ? cloudflareModel : undefined,
        pollinationsModel: mode === 'pollinations_ai' ? pollinationsModel : undefined,
        customImagePrompt: regenPrompt.trim() || undefined,
      });
      setSelectedPin(updated);
      const modeName =
        mode === 'gemini_ai'
          ? 'Gemini AI'
          : mode === 'pollinations_ai'
          ? 'Pollinations AI'
          : mode === 'cloudflare_ai'
          ? 'Cloudflare AI'
          : 'Editorial Composite';
      setFeedback({
        type: 'success',
        message: qualityReport
          ? `Regenerated 1000×1500 image using ${modeName} (AI Quality Score: ${qualityReport.score}/10).`
          : `Regenerated 1000×1500 image using ${modeName}.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Regeneration failed.' });
    } finally {
      setRegenerating(false);
    }
  };

  const handleQualityCheckAndFix = async () => {
    if (!selectedPin) return;
    setCheckingQuality(true);
    setFeedback(null);
    try {
      const res = await api.checkPinQuality(selectedPin.id, true);
      setSelectedPin(res.pin);
      await onRefresh();
      setFeedback({
        type: res.regenerated || res.report.approved ? 'success' : 'error',
        message: res.regenerated
          ? `Detected visual defect and auto-regenerated a clean pin image (Score: ${res.report.score}/10). ${res.report.summary}`
          : `AI Quality Check passed (${res.report.score}/10) — ${res.report.summary}`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'AI quality check failed.',
      });
    } finally {
      setCheckingQuality(false);
    }
  };

  const handlePublish = async (pin: GeneratedPin, boardIdOverride?: string) => {
    setBusyId(pin.id);
    setFeedback(null);
    try {
      const targetBoardId = boardIdOverride || pin.boardId || defaultBoardId;
      const targetBoardName = boards.find((b) => b.id === targetBoardId)?.name || pin.boardName || defaultBoardName;

      const res = await api.publishPin(pin.id, targetBoardId, targetBoardName);
      if (selectedPin?.id === pin.id) setSelectedPin(res.pin);
      const titleNote = res.publishedTitle ? ` with title "${res.publishedTitle}"` : '';
      const baseSuccess = res.autoFixed
        ? `AI Quality Guard auto-fixed the image, then published to Pinterest${titleNote}! Pin URL: ${res.pinterestUrl}`
        : `Published to Pinterest${titleNote}! Pin URL: ${res.pinterestUrl}`;
      setFeedback({
        type: res.titleWarning ? 'error' : 'success',
        message: res.titleWarning ? `${baseSuccess} Note: ${res.titleWarning}` : baseSuccess,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Publish failed.' });
      await onRefresh();
    } finally {
      setBusyId(null);
    }
  };

  const handleVerifyPinterestTitle = async () => {
    if (!selectedPin) return;
    setVerifyingPinterest(true);
    setFeedback(null);
    try {
      const res = await api.verifyPinOnPinterest(selectedPin.id);
      setSelectedPin(res.pin);
      await onRefresh();
      setFeedback({
        type: res.titleConfirmed ? 'success' : 'error',
        message: res.titleConfirmed
          ? res.repaired
            ? `Re-saved and confirmed live title on Pinterest: "${res.liveTitle}"`
            : `Confirmed live title saved on Pinterest: "${res.liveTitle}"`
          : res.warning || 'Pinterest reported an empty title for this Pin.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to verify Pin on Pinterest.',
      });
    } finally {
      setVerifyingPinterest(false);
    }
  };

  const handleDeletePin = async (pin: GeneratedPin) => {
    setBusyId(pin.id);
    await api.deletePin(pin.id);
    if (selectedPin?.id === pin.id) setSelectedPin(null);
    await onRefresh();
    setBusyId(null);
  };

  const handlePublishBatch = async (includePending: boolean) => {
    setPublishingBatch(true);
    setFeedback(null);
    try {
      const res = await api.publishAllPins(includePending);
      await onRefresh();
      const fixedNote =
        res.autoFixedCount && res.autoFixedCount > 0
          ? ` (${res.autoFixedCount} flawed ${res.autoFixedCount === 1 ? 'image' : 'images'} auto-regenerated before publishing)`
          : '';
      const warningNote =
        res.warnings && res.warnings.length > 0 ? ` Warning: ${res.warnings[0]}` : '';
      setFeedback({
        type:
          (res.failedCount > 0 && res.publishedCount === 0) || (res.warnings && res.warnings.length > 0)
            ? 'error'
            : 'success',
        message: `Published ${res.publishedCount} ${res.publishedCount === 1 ? 'pin' : 'pins'} automatically to Pinterest${fixedNote}${
          res.failedCount > 0 ? ` — ${res.failedCount} failed: ${res.errors[0] || ''}` : '.'
        }${warningNote}`,
      });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Batch publish failed.' });
    } finally {
      setPublishingBatch(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-[#EFE6DF] p-1">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                statusFilter === tab.id
                  ? 'bg-white text-[#22181C] shadow-xs'
                  : 'text-[#6B5860] hover:text-[#22181C]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {pinterestConnected && (approvedCount > 0 || pendingCount > 0) && (
            <button
              type="button"
              disabled={publishingBatch}
              onClick={() => handlePublishBatch(approvedCount === 0)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#C83E6B] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#B0305B] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Send className="h-3.5 w-3.5" />
              {publishingBatch
                ? 'Publishing...'
                : approvedCount > 0
                ? `Publish Approved (${approvedCount})`
                : `Auto-Publish Pending (${pendingCount})`}
            </button>
          )}
          <select
            value={productFilter}
            onChange={(e) => setProductFilter(e.target.value)}
            className="rounded-lg border border-[#DFD2C8] bg-white px-3.5 py-2 text-xs font-medium text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
          >
            <option value="all">All PDF Products</option>
            {products.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {feedback && !selectedPin && (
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

      {filteredPins.length === 0 ? (
        <div className="rounded-xl border border-[#EAE0D8] bg-white px-6 py-14 text-center">
          <p className="font-display text-lg font-semibold text-[#22181C]">No pins match this filter</p>
          <p className="mt-1 text-sm text-[#6B5860]">
            Generate new 1000×1500 Pinterest concepts in the AI Pin Generator to review and publish them here.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filteredPins.map((pin) => {
            const st = getStatusLabel(pin.status);
            return (
              <article
                key={pin.id}
                className="flex flex-col justify-between rounded-xl border border-[#EAE0D8] bg-white overflow-hidden transition-colors hover:border-[#D9A7B8]"
              >
                <div>
                  <button
                    type="button"
                    onClick={() => openInspector(pin)}
                    className="relative block aspect-[2/3] w-full overflow-hidden bg-[#FAF6F2] border-b border-[#EFE6DF] text-left group"
                  >
                    <img
                      src={pin.imagePath}
                      alt={pin.seoTitle}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                    />
                  </button>

                  <div className="p-4 space-y-2">
                    <div className={`text-xs font-semibold ${st.colorClass}`}>{st.text}</div>
                    <h3 className="font-display text-sm font-semibold text-[#22181C] line-clamp-2 leading-snug">
                      {pin.seoTitle}
                    </h3>
                    <div className="text-xs text-[#6B5860] truncate">
                      {pin.productName} · {pin.sourcePageLabel || pin.conceptName}
                    </div>
                    {(pin.styleName || pin.boardName) && (
                      <div className="text-[11px] text-[#8C7A80] truncate">
                        {[pin.styleName, pin.boardName ? `Board: ${pin.boardName}` : null].filter(Boolean).join(' · ')}
                      </div>
                    )}
                    {pin.publishError && (
                      <p
                        className={`text-xs line-clamp-2 ${
                          pin.status === 'published' ? 'text-[#B45309]' : 'text-[#B91C1C]'
                        }`}
                      >
                        {pin.publishError}
                      </p>
                    )}
                    {pin.pinterestUrl && (
                      <a
                        href={pin.pinterestUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#C83E6B] hover:underline"
                      >
                        View on Pinterest <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>

                <div className="border-t border-[#EFE6DF] bg-[#FCF9F6] px-4 py-2.5 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => openInspector(pin)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#22181C] hover:text-[#C83E6B]"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    Preview & Edit
                  </button>

                  <div className="flex items-center gap-1">
                    {pin.status === 'pending_approval' && (
                      <>
                        <button
                          type="button"
                          disabled={busyId === pin.id}
                          onClick={() => handleStatusChange(pin, 'approved')}
                          title="Approve pin"
                          className="rounded-md p-1.5 text-[#15803D] hover:bg-[#DCFCE7]"
                        >
                          <Check className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          disabled={busyId === pin.id}
                          onClick={() => handleStatusChange(pin, 'rejected')}
                          title="Reject pin"
                          className="rounded-md p-1.5 text-[#B91C1C] hover:bg-[#FEE2E2]"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </>
                    )}

                    {(pin.status === 'approved' || pin.status === 'failed') && (
                      <button
                        type="button"
                        disabled={busyId === pin.id}
                        onClick={() => (pinterestConnected ? handlePublish(pin) : onGoToPinterest())}
                        className="inline-flex items-center gap-1 rounded-md bg-[#C83E6B] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#B0305B] disabled:opacity-50"
                      >
                        <Send className="h-3 w-3" />
                        {pinterestConnected ? 'Publish' : 'Connect'}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={busyId === pin.id}
                      onClick={() => handleDeletePin(pin)}
                      aria-label="Delete pin"
                      className="rounded-md p-1.5 text-[#8C7A80] hover:bg-[#FCE8EE] hover:text-[#B91C1C]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Pin Inspector Modal */}
      {selectedPin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <div className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-[#EAE0D8] bg-white p-6">
            <div className="flex items-center justify-between border-b border-[#EFE6DF] pb-4">
              <div>
                <h2 className="font-display text-xl font-semibold text-[#22181C]">Pin Preview & Editor</h2>
                <p className="text-xs text-[#6B5860]">
                  {selectedPin.productName} · Concept {selectedPin.conceptIndex}: {selectedPin.conceptName}
                  {selectedPin.sourcePageLabel ? ` · ${selectedPin.sourcePageLabel}` : ''}
                  {selectedPin.styleName ? ` · ${selectedPin.styleName}` : ''} · 1000×1500 PNG
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedPin(null)}
                aria-label="Close pin editor"
                className="rounded-lg p-1.5 text-[#6B5860] hover:bg-[#FAF6F2]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {feedback && (
              <div
                className={`mt-4 rounded-xl border px-4 py-2.5 text-xs font-medium ${
                  feedback.type === 'error'
                    ? 'border-[#F5C2D1] bg-[#FDF2F5] text-[#9D174D]'
                    : 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]'
                }`}
              >
                {feedback.message}
              </div>
            )}

            <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="lg:col-span-5 space-y-3">
                <div className="aspect-[2/3] w-full overflow-hidden rounded-xl border border-[#EAE0D8] bg-[#FAF6F2]">
                  <img
                    src={`${selectedPin.imagePath}${selectedPin.imagePath.includes('?') ? '&' : '?'}v=${encodeURIComponent(selectedPin.imagePath)}`}
                    alt={selectedPin.seoTitle}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                </div>
                <button
                  type="button"
                  disabled={checkingQuality || regenerating}
                  onClick={handleQualityCheckAndFix}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] px-3 py-2 text-xs font-semibold text-[#15803D] hover:bg-[#DCFCE7] disabled:opacity-50"
                >
                  <ShieldCheck className={`h-3.5 w-3.5 ${checkingQuality ? 'animate-pulse' : ''}`} />
                  {checkingQuality ? 'Inspecting Image with AI...' : 'AI Check & Fix Image'}
                </button>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                  <button
                    type="button"
                    disabled={regenerating || checkingQuality}
                    onClick={() => handleRegenerateImage('original_photo')}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#E6C5D1] bg-[#FDF6F8] px-2 py-2 text-[11px] font-semibold text-[#9D174D] hover:bg-[#FCE4ED] disabled:opacity-50"
                  >
                    Original
                  </button>
                  <button
                    type="button"
                    disabled={regenerating || checkingQuality}
                    onClick={() => handleRegenerateImage('editorial_composite')}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#DFD2C8] bg-[#FAF6F2] px-2.5 py-2 text-[11px] font-semibold text-[#22181C] hover:bg-[#F2EAE2] disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${regenerating ? 'animate-spin' : ''}`} />
                    Editorial
                  </button>
                  <button
                    type="button"
                    disabled={regenerating || checkingQuality}
                    onClick={() => handleRegenerateImage('pollinations_ai')}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#DFD2C8] bg-[#F4FBF6] px-2.5 py-2 text-[11px] font-semibold text-[#166534] hover:bg-[#E4F7EA] disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${regenerating ? 'animate-spin' : ''}`} />
                    Pollinations
                  </button>
                  <button
                    type="button"
                    disabled={regenerating || checkingQuality}
                    onClick={() => handleRegenerateImage('cloudflare_ai')}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#DFD2C8] bg-[#F5F7FA] px-2.5 py-2 text-[11px] font-semibold text-[#22181C] hover:bg-[#EAEFF5] disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${regenerating ? 'animate-spin' : ''}`} />
                    Cloudflare
                  </button>
                  <button
                    type="button"
                    disabled={regenerating || checkingQuality}
                    onClick={() => handleRegenerateImage('gemini_ai')}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#DFD2C8] bg-[#FDF2F6] px-2.5 py-2 text-[11px] font-semibold text-[#9D174D] hover:bg-[#FCE4ED] disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${regenerating ? 'animate-spin' : ''}`} />
                    Gemini AI
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <label className="block text-[10px] font-semibold text-[#6B5860]">Pollinations Model</label>
                    <select
                      value={pollinationsModel}
                      onChange={(e) => setPollinationsModel(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1.5 text-[11px] text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                    >
                      {POLLINATIONS_MODEL_OPTIONS.map((opt) => (
                        <option key={opt.id || 'auto'} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-[#6B5860]">Cloudflare Model</label>
                    <select
                      value={cloudflareModel}
                      onChange={(e) => setCloudflareModel(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1.5 text-[11px] text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                    >
                      {CLOUDFLARE_MODEL_OPTIONS.map((opt) => (
                        <option key={opt.id || 'auto'} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-[10px] font-semibold text-[#6B5860]">
                      Custom AI Image Prompt (Optional)
                    </label>
                    <span className="text-[10px] text-[#7D6A72]">
                      {countPromptWords(regenPrompt)} / {MAX_CUSTOM_IMAGE_PROMPT_WORDS.toLocaleString()} words
                    </span>
                  </div>
                  <textarea
                    rows={2}
                    value={regenPrompt}
                    onChange={(e) => setRegenPrompt(enforceWordLimitWhileTyping(e.target.value))}
                    disabled={regenerating || checkingQuality}
                    placeholder="Optional: describe desk, lighting, colors, props (up to 1,000 words)..."
                    className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1.5 text-[11px] text-[#22181C] placeholder:text-[#9A8890] focus:border-[#C83E6B] focus:outline-none"
                  />
                </div>
              </div>

              <div className="lg:col-span-7 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#FAF6F2] px-3.5 py-2.5 text-xs">
                  <span className={`font-semibold ${getStatusLabel(selectedPin.status).colorClass}`}>
                    {getStatusLabel(selectedPin.status).text}
                  </span>
                  {selectedPin.pinterestUrl && (
                    <a
                      href={selectedPin.pinterestUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-[#C83E6B] hover:underline"
                    >
                      Open Live Pin <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#22181C]">SEO Pin Title (max 100 chars)</label>
                  <input
                    type="text"
                    maxLength={100}
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#DFD2C8] px-3.5 py-2 text-sm text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#22181C]">SEO Description</label>
                  <textarea
                    rows={4}
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#DFD2C8] px-3.5 py-2 text-sm text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-[#22181C]">Product Destination URL</label>
                    <input
                      type="url"
                      value={editEtsyUrl}
                      onChange={(e) => setEditEtsyUrl(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#DFD2C8] px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#22181C]">Pinterest Board</label>
                    {boards.length > 0 ? (
                      <select
                        value={editBoardId}
                        onChange={(e) => setEditBoardId(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#DFD2C8] bg-white px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                      >
                        <option value="">Use default board</option>
                        {boards.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="mt-1 rounded-lg border border-[#EAE0D8] bg-[#FAF6F2] px-3 py-2 text-xs text-[#6B5860]">
                        {defaultBoardName || 'Connect Pinterest to choose board'}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EFE6DF] pt-4">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busyId === selectedPin.id}
                      onClick={handleSaveEdits}
                      className="rounded-lg border border-[#DFD2C8] px-4 py-2 text-xs font-semibold text-[#22181C] hover:bg-[#FAF6F2]"
                    >
                      Save Edits
                    </button>
                    {selectedPin.status !== 'published' && (
                      <>
                        <button
                          type="button"
                          disabled={busyId === selectedPin.id}
                          onClick={() => handleStatusChange(selectedPin, 'approved')}
                          className="rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] px-3.5 py-2 text-xs font-semibold text-[#15803D] hover:bg-[#DCFCE7]"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={busyId === selectedPin.id}
                          onClick={() => handleStatusChange(selectedPin, 'rejected')}
                          className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2 text-xs font-semibold text-[#B91C1C] hover:bg-[#FEE2E2]"
                        >
                          Reject
                        </button>
                      </>
                    )}
                  </div>

                  {selectedPin.status === 'published' && selectedPin.pinterestPinId && (
                    <button
                      type="button"
                      disabled={verifyingPinterest}
                      onClick={handleVerifyPinterestTitle}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFD2C8] bg-[#FAF6F2] px-3.5 py-2 text-xs font-semibold text-[#22181C] hover:bg-[#F2EAE2] disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${verifyingPinterest ? 'animate-spin' : ''}`} />
                      {verifyingPinterest ? 'Checking Pinterest...' : 'Verify Title on Pinterest'}
                    </button>
                  )}

                  {(selectedPin.status === 'approved' || selectedPin.status === 'failed') && (
                    <button
                      type="button"
                      disabled={busyId === selectedPin.id}
                      onClick={() =>
                        pinterestConnected ? handlePublish(selectedPin, editBoardId) : onGoToPinterest()
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#C83E6B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#B0305B] disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {pinterestConnected ? 'Publish to Pinterest' : 'Connect Pinterest'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
