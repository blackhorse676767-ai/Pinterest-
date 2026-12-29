import { useState, useEffect, type ChangeEvent } from 'react';
import { AlertCircle, CheckCircle2, Dices, ExternalLink, ImagePlus, Layers, RefreshCw, RotateCcw, Save, Sparkles, Trash2, X } from 'lucide-react';
import { api } from '../api';
import { CLOUDFLARE_MODEL_OPTIONS, POLLINATIONS_MODEL_OPTIONS } from '../modelCatalog';
import {
  clampCustomImagePrompt,
  countPromptWords,
  enforceWordLimitWhileTyping,
  MAX_CUSTOM_IMAGE_PROMPT_WORDS,
  UNIVERSAL_PLANNER_IMAGE_PROMPT,
} from '../promptLimits';
import type { EtsyProduct, GeneratedPin, ImageSourceMode } from '../types';

interface PinGeneratorViewProps {
  products: EtsyProduct[];
  rotationQueue: EtsyProduct[];
  preselectedProductId: number | null;
  cloudflareConfigured?: boolean;
  pollinationsConfigured?: boolean;
  preferredImageMode?: ImageSourceMode;
  preferredCloudflareModel?: string;
  preferredPollinationsModel?: string;
  pinterestConnected?: boolean;
  defaultBoardName?: string | null;
  autoPublishDefault?: boolean;
  savedCustomImagePrompt?: string;
  onClearPreselect: () => void;
  onGenerated: () => Promise<void>;
  onOpenGallery: () => void;
}

const IMAGE_MODE_STORAGE_KEY = 'bloomcraft_pin_image_mode';
const CF_MODEL_STORAGE_KEY = 'bloomcraft_cf_image_model';
const POLLINATIONS_MODEL_STORAGE_KEY = 'bloomcraft_pollinations_image_model';

function readStoredString(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function readStoredImageMode(): ImageSourceMode | null {
  const val = readStoredString(IMAGE_MODE_STORAGE_KEY);
  if (
    val === 'original_photo' ||
    val === 'cloudflare_ai' ||
    val === 'pollinations_ai' ||
    val === 'editorial_composite' ||
    val === 'gemini_ai'
  ) {
    return val;
  }
  return null;
}

export function PinGeneratorView({
  products,
  rotationQueue,
  preselectedProductId,
  cloudflareConfigured,
  pollinationsConfigured,
  preferredImageMode,
  preferredCloudflareModel = '',
  preferredPollinationsModel = '',
  pinterestConnected = false,
  defaultBoardName = null,
  autoPublishDefault = false,
  savedCustomImagePrompt = '',
  onClearPreselect,
  onGenerated,
  onOpenGallery,
}: PinGeneratorViewProps) {
  const [selectionMode, setSelectionMode] = useState<'fair_rotation' | 'random' | 'specific'>(
    preselectedProductId ? 'specific' : 'fair_rotation'
  );
  const [selectedProductId, setSelectedProductId] = useState<number>(
    preselectedProductId ?? rotationQueue[0]?.id ?? products[0]?.id ?? 0
  );
  const [pinCount, setPinCount] = useState<1 | 2 | 3 | 4 | 5>(2);
  const [imageMode, setImageMode] = useState<ImageSourceMode>(() => {
    const stored = readStoredImageMode();
    if (stored) return stored;
    if (pollinationsConfigured) return 'pollinations_ai';
    if (cloudflareConfigured) return 'cloudflare_ai';
    return preferredImageMode ?? 'editorial_composite';
  });
  const [cloudflareModel, setCloudflareModel] = useState<string>(
    () => readStoredString(CF_MODEL_STORAGE_KEY) ?? preferredCloudflareModel
  );
  const [pollinationsModel, setPollinationsModel] = useState<string>(
    () => readStoredString(POLLINATIONS_MODEL_STORAGE_KEY) ?? preferredPollinationsModel
  );

  const handleSelectImageMode = (mode: ImageSourceMode) => {
    setImageMode(mode);
    try {
      window.localStorage.setItem(IMAGE_MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage access errors
    }
  };

  const handleSelectCloudflareModel = (model: string) => {
    setCloudflareModel(model);
    try {
      window.localStorage.setItem(CF_MODEL_STORAGE_KEY, model);
    } catch {
      // Ignore storage access errors
    }
  };

  const handleSelectPollinationsModel = (model: string) => {
    setPollinationsModel(model);
    try {
      window.localStorage.setItem(POLLINATIONS_MODEL_STORAGE_KEY, model);
    } catch {
      // Ignore storage access errors
    }
  };

  useEffect(() => {
    if (!readStoredImageMode()) {
      if (pollinationsConfigured) {
        setImageMode('pollinations_ai');
      } else if (cloudflareConfigured) {
        setImageMode('cloudflare_ai');
      }
    }
  }, [cloudflareConfigured, pollinationsConfigured]);

  useEffect(() => {
    if (readStoredString(CF_MODEL_STORAGE_KEY) === null && preferredCloudflareModel) {
      setCloudflareModel(preferredCloudflareModel);
    }
  }, [preferredCloudflareModel]);

  useEffect(() => {
    if (readStoredString(POLLINATIONS_MODEL_STORAGE_KEY) === null && preferredPollinationsModel) {
      setPollinationsModel(preferredPollinationsModel);
    }
  }, [preferredPollinationsModel]);
  const [generating, setGenerating] = useState(false);
  const [autoPublish, setAutoPublish] = useState<boolean>(Boolean(autoPublishDefault && pinterestConnected));
  const [uploadingRef, setUploadingRef] = useState(false);
  const [referenceImageUrl, setReferenceImageUrl] = useState<string | null>(null);
  const [customImagePrompt, setCustomImagePrompt] = useState(savedCustomImagePrompt);
  const [savingPrompt, setSavingPrompt] = useState(false);
  const [promptFeedback, setPromptFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setCustomImagePrompt(savedCustomImagePrompt);
  }, [savedCustomImagePrompt]);

  const handleSaveCustomPrompt = async () => {
    const clamped = clampCustomImagePrompt(customImagePrompt);
    setSavingPrompt(true);
    setPromptFeedback(null);
    try {
      await api.updateAutomation({ generatorCustomImagePrompt: clamped });
      setCustomImagePrompt(clamped);
      await onGenerated();
      setPromptFeedback(clamped ? 'Prompt saved.' : 'Prompt cleared.');
      setTimeout(() => setPromptFeedback(null), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save prompt.');
    } finally {
      setSavingPrompt(false);
    }
  };

  const handleDeleteCustomPrompt = async () => {
    setSavingPrompt(true);
    setPromptFeedback(null);
    try {
      await api.updateAutomation({ generatorCustomImagePrompt: '' });
      setCustomImagePrompt('');
      await onGenerated();
      setPromptFeedback('Prompt removed.');
      setTimeout(() => setPromptFeedback(null), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove prompt.');
    } finally {
      setSavingPrompt(false);
    }
  };

  const handleLoadUniversalPrompt = () => {
    setCustomImagePrompt(UNIVERSAL_PLANNER_IMAGE_PROMPT);
    setPromptFeedback('Universal prompt loaded — click Save to keep.');
    setTimeout(() => setPromptFeedback(null), 3500);
  };
  const [result, setResult] = useState<{
    product: EtsyProduct;
    sellingPoints: string[];
    pins: GeneratedPin[];
    publishedCount: number;
    warnings: string[];
    rotationDecision?: {
      cyclePosition: number;
      cycleTotal: number;
      cycleRepeated: boolean;
      checkedWithAi: boolean;
      reason: string;
    } | null;
  } | null>(null);

  useEffect(() => {
    if (!pinterestConnected) {
      setAutoPublish(false);
    }
  }, [pinterestConnected]);

  useEffect(() => {
    if (preselectedProductId) {
      setSelectionMode('specific');
      setSelectedProductId(preselectedProductId);
    }
  }, [preselectedProductId]);

  useEffect(() => {
    const stillExists = Boolean(selectedProductId && products.some((p) => p.id === selectedProductId));
    if (!stillExists) {
      setSelectedProductId(rotationQueue[0]?.id ?? products[0]?.id ?? 0);
    }
  }, [products, rotationQueue, selectedProductId]);

  const nextFairProduct = rotationQueue[0] ?? null;
  const activeProduct =
    selectionMode === 'fair_rotation'
      ? nextFairProduct
      : selectionMode === 'specific'
      ? products.find((p) => p.id === selectedProductId) ?? null
      : rotationQueue[0] ?? products[0] ?? null;

  const handleReferenceUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingRef(true);
    setError(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Failed to read reference image.'));
        reader.readAsDataURL(file);
      });
      const { url } = await api.uploadProductImage(dataUrl);
      setReferenceImageUrl(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reference image upload failed.');
    } finally {
      setUploadingRef(false);
    }
  };

  const handleGenerate = async () => {
    setGenerating(true);
    setError(null);
    try {
      const data = await api.generatePins({
        productId: selectionMode === 'specific' ? selectedProductId : null,
        count: pinCount,
        imageMode,
        useFairRotation: selectionMode === 'fair_rotation',
        selectionMode,
        referenceImageUrl,
        cloudflareModel: imageMode === 'cloudflare_ai' ? cloudflareModel : undefined,
        pollinationsModel: imageMode === 'pollinations_ai' ? pollinationsModel : undefined,
        customImagePrompt: customImagePrompt.trim(),
        autoPublish,
      });
      setResult(data);
      onClearPreselect();
      await onGenerated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pin generation failed.');
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="space-y-8">
      <section className="rounded-xl border border-[#EAE0D8] bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#EFE6DF] pb-5">
          <div>
            <h2 className="font-display text-xl font-semibold text-[#22181C]">AI Pin Concept & Image Generator</h2>
            <p className="mt-1 text-sm text-[#6B5860]">
              Extracts selling points, writes unique Pinterest SEO copy, and renders vertical 1000×1500 PNG pin graphics from your product listing.
            </p>
          </div>
          <button
            type="button"
            disabled={generating || !activeProduct}
            onClick={handleGenerate}
            className="inline-flex items-center gap-2 rounded-lg bg-[#C83E6B] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#B0305B] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {generating ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin" />
                {autoPublish
                  ? `Generating & Publishing ${pinCount} ${pinCount === 1 ? 'Pin' : 'Pins'}...`
                  : `Generating ${pinCount} ${pinCount === 1 ? 'Pin' : 'Pins'}...`}
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" />
                {autoPublish
                  ? `Generate & Auto-Publish ${pinCount} ${pinCount === 1 ? 'Pin' : 'Pins'}`
                  : selectionMode === 'random'
                  ? `Generate ${pinCount} Random ${pinCount === 1 ? 'Pin' : 'Pins'}`
                  : `Generate ${pinCount} Pin ${pinCount === 1 ? 'Concept' : 'Concepts'}`}
              </>
            )}
          </button>
        </div>

        {products.length === 0 ? (
          <div className="py-10 text-center text-sm text-[#6B5860]">
            Add at least one digital PDF product in the Product Library to generate pins.
          </div>
        ) : (
          <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Selection Controls */}
            <div className="lg:col-span-7 space-y-5">
              <div>
                <label className="block text-xs font-semibold text-[#22181C]">Product &amp; Page Selection Mode</label>
                <div className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectionMode('fair_rotation');
                      onClearPreselect();
                    }}
                    className={`rounded-xl border p-3.5 text-left transition-colors ${
                      selectionMode === 'fair_rotation'
                        ? 'border-[#C83E6B] bg-[#FDF2F6]'
                        : 'border-[#EAE0D8] bg-[#FCF9F6] hover:border-[#D9A7B8]'
                    }`}
                  >
                    <div className="text-xs font-semibold text-[#22181C]">Fair Rotation</div>
                    <div className="mt-1 text-[11px] text-[#6B5860]">
                      {nextFairProduct
                        ? `Queues "${nextFairProduct.name}" + random PDF pages`
                        : 'No active products in queue'}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setSelectionMode('random');
                      onClearPreselect();
                    }}
                    className={`rounded-xl border p-3.5 text-left transition-colors ${
                      selectionMode === 'random'
                        ? 'border-[#C83E6B] bg-[#FDF2F6]'
                        : 'border-[#EAE0D8] bg-[#FCF9F6] hover:border-[#D9A7B8]'
                    }`}
                  >
                    <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#22181C]">
                      <Dices className="h-3.5 w-3.5 text-[#C83E6B]" />
                      Random Pin Generator
                    </div>
                    <div className="mt-1 text-[11px] text-[#6B5860]">
                      Random product, random PDF pages &amp; varied realistic styles
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSelectionMode('specific')}
                    className={`rounded-xl border p-3.5 text-left transition-colors ${
                      selectionMode === 'specific'
                        ? 'border-[#C83E6B] bg-[#FDF2F6]'
                        : 'border-[#EAE0D8] bg-[#FCF9F6] hover:border-[#D9A7B8]'
                    }`}
                  >
                    <div className="text-xs font-semibold text-[#22181C]">Specific Product</div>
                    <div className="mt-1 text-[11px] text-[#6B5860]">
                      Pick any PDF &amp; generate from random pages inside it
                    </div>
                  </button>
                </div>

                {selectionMode === 'specific' && (
                  <select
                    value={selectedProductId}
                    onChange={(e) => setSelectedProductId(Number(e.target.value))}
                    className="mt-3 w-full rounded-lg border border-[#DFD2C8] bg-white px-3.5 py-2.5 text-sm text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                  >
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.pdfPages.length > 0 ? `${p.pdfPages.length} PDF pgs · ` : ''}{p.promotionCount} promotions)
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-[#22181C]">Pin Concepts to Generate</label>
                  <div className="mt-2 grid grid-cols-5 gap-1 rounded-lg bg-[#F5EDE6] p-1">
                    {([1, 2, 3, 4, 5] as const).map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setPinCount(n)}
                        className={`rounded-md px-1.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                          pinCount === n ? 'bg-white text-[#22181C] shadow-xs' : 'text-[#6B5860] hover:text-[#22181C]'
                        }`}
                      >
                        {n} {n === 1 ? 'Pin' : 'Pins'}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#22181C]">Pin Image Engine</label>
                  <div className="mt-2 grid grid-cols-2 gap-1.5 rounded-lg bg-[#F5EDE6] p-1 sm:grid-cols-5">
                    <button
                      type="button"
                      onClick={() => handleSelectImageMode('original_photo')}
                      className={`rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                        imageMode === 'original_photo'
                          ? 'bg-white text-[#9D174D] shadow-xs'
                          : 'text-[#6B5860] hover:text-[#22181C]'
                      }`}
                    >
                      Original Photo
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSelectImageMode('editorial_composite')}
                      className={`rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                        imageMode === 'editorial_composite'
                          ? 'bg-white text-[#22181C] shadow-xs'
                          : 'text-[#6B5860] hover:text-[#22181C]'
                      }`}
                    >
                      Editorial
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSelectImageMode('pollinations_ai')}
                      className={`rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                        imageMode === 'pollinations_ai'
                          ? 'bg-white text-[#22181C] shadow-xs'
                          : 'text-[#6B5860] hover:text-[#22181C]'
                      }`}
                    >
                      Pollinations AI
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSelectImageMode('cloudflare_ai')}
                      className={`rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                        imageMode === 'cloudflare_ai'
                          ? 'bg-white text-[#22181C] shadow-xs'
                          : 'text-[#6B5860] hover:text-[#22181C]'
                      }`}
                    >
                      Cloudflare AI
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSelectImageMode('gemini_ai')}
                      className={`rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                        imageMode === 'gemini_ai'
                          ? 'bg-white text-[#22181C] shadow-xs'
                          : 'text-[#6B5860] hover:text-[#22181C]'
                      }`}
                    >
                      Gemini AI
                    </button>
                  </div>
                </div>
              </div>

              {imageMode === 'cloudflare_ai' && (
                <div className="rounded-xl border border-[#EAE0D8] bg-[#FCF9F6] p-3.5 space-y-1.5">
                  <label className="block text-xs font-semibold text-[#22181C]">Cloudflare AI Model</label>
                  <select
                    value={cloudflareModel}
                    onChange={(e) => handleSelectCloudflareModel(e.target.value)}
                    className="w-full rounded-lg border border-[#DFD2C8] bg-white px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                  >
                    {CLOUDFLARE_MODEL_OPTIONS.map((opt) => (
                      <option key={opt.id || 'auto'} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-[#6B5860]">
                    Free tier (10,000 Neurons/day): FLUX.2 Klein 4B (klein) supports native reference images (~162 Neurons/img, ~60 imgs/day), or use FLUX.1 Schnell, Leonardo Phoenix 1.0, or Lucid Origin.
                  </p>
                </div>
              )}

              {imageMode === 'pollinations_ai' && (
                <div className="rounded-xl border border-[#EAE0D8] bg-[#FCF9F6] p-3.5 space-y-1.5">
                  <label className="block text-xs font-semibold text-[#22181C]">Pollinations AI Model</label>
                  <select
                    value={pollinationsModel}
                    onChange={(e) => handleSelectPollinationsModel(e.target.value)}
                    className="w-full rounded-lg border border-[#DFD2C8] bg-white px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                  >
                    {POLLINATIONS_MODEL_OPTIONS.map((opt) => (
                      <option key={opt.id || 'auto'} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-[#6B5860]">
                    All listed models work on free Pollinations accounts (enter.pollinations.ai). Klein, Kontext, MAI Image 2.7 Flash, and FLUX.2 Flex also accept reference images directly.
                  </p>
                </div>
              )}

              <p className="text-xs leading-relaxed text-[#6B5860]">
                {imageMode === 'original_photo'
                  ? 'Original Photo mode does NOT generate any new image. AI only analyzes your exact uploaded photo to write unique SEO titles, descriptions, keywords, and hashtags, then saves and publishes that exact same photo to Pinterest.'
                  : imageMode === 'gemini_ai'
                  ? 'Gemini AI generates a brand-new custom 1000×1500 studio image from your product listing.'
                  : imageMode === 'pollinations_ai'
                  ? 'Pollinations AI creates brand-new 1000×1500 studio desk scenes (using reference-image input on public URLs plus Vision-guided screen restoration and editorial typography).'
                  : imageMode === 'cloudflare_ai'
                  ? 'Free Cloudflare AI creates brand-new 1000×1500 studio desk scenes (different angles, lighting, and props) while restoring your exact crisp planner screen and adding headline and description typography.'
                  : 'Editorial 1000×1500 renders a full-bleed studio PNG using your uploaded product image, key selling points, and crisp typography.'}
              </p>

              {/* Reference Image Input (Optional) */}
              <div className="rounded-xl border border-[#EAE0D8] bg-[#FCF9F6] p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-[#22181C]">Reference Image Input (Optional)</div>
                    <p className="text-[11px] text-[#6B5860]">
                      Upload a custom photo/page or pick one below to lock this batch to that exact reference image.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {referenceImageUrl && (
                      <button
                        type="button"
                        onClick={() => setReferenceImageUrl(null)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#6B5860] hover:text-[#B91C1C]"
                      >
                        <X className="h-3 w-3" />
                        Auto
                      </button>
                    )}
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#DFD2C8] bg-white px-3 py-1.5 text-[11px] font-semibold text-[#22181C] hover:bg-[#FAF6F2]">
                      <ImagePlus className="h-3.5 w-3.5 text-[#C83E6B]" />
                      {uploadingRef ? 'Uploading...' : 'Upload Reference'}
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleReferenceUpload}
                        disabled={uploadingRef || generating}
                        className="sr-only"
                      />
                    </label>
                  </div>
                </div>

                {referenceImageUrl && (
                  <div className="flex items-center gap-3 rounded-lg border border-[#E6C5D1] bg-white p-2">
                    <img
                      src={referenceImageUrl}
                      alt="Selected reference"
                      referrerPolicy="no-referrer"
                      className="h-12 w-12 rounded border border-[#EAE0D8] object-cover shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-[#22181C]">Custom reference image active</div>
                      <div className="text-[11px] text-[#6B5860]">All concepts in this batch will showcase this reference image.</div>
                    </div>
                  </div>
                )}

                {activeProduct && selectionMode !== 'random' && (activeProduct.images.length > 0 || activeProduct.pdfPages.length > 0) && (
                  <div className="flex items-center gap-2 overflow-x-auto pb-1">
                    {Array.from(new Set([...activeProduct.images, ...activeProduct.pdfPages])).slice(0, 8).map((imgUrl, idx) => {
                      const isChosen = referenceImageUrl === imgUrl;
                      return (
                        <button
                          key={`${imgUrl}-${idx}`}
                          type="button"
                          onClick={() => setReferenceImageUrl(isChosen ? null : imgUrl)}
                          className={`h-11 w-11 shrink-0 overflow-hidden rounded-md border transition-all ${
                            isChosen ? 'border-[#C83E6B] ring-2 ring-[#C83E6B]/30' : 'border-[#EAE0D8] opacity-80 hover:opacity-100'
                          }`}
                          title={`Use product visual ${idx + 1} as reference`}
                        >
                          <img src={imgUrl} alt={`Visual ${idx + 1}`} referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Custom AI Image Prompt (Optional — hidden when publishing exact Original Photo) */}
              {imageMode === 'original_photo' ? (
                <div className="rounded-xl border border-[#DFC9D1] bg-[#FDF6F8] p-3.5 text-xs text-[#7F1D47]">
                  <strong>Same Photo Mode Active:</strong> No new image will be generated and no text overlays or edits will be added. AI will only analyze your product photo (or Reference Image above) to craft unique Pinterest titles, descriptions, keywords, and hashtags.
                </div>
              ) : (
              <div className="rounded-xl border border-[#EAE0D8] bg-[#FCF9F6] p-3.5 space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <label htmlFor="custom-image-prompt" className="block text-xs font-semibold text-[#22181C]">
                        Custom AI Image Prompt (Optional)
                      </label>
                      <span className="text-[10px] font-medium text-[#7D6A72]">
                        {countPromptWords(customImagePrompt)} / {MAX_CUSTOM_IMAGE_PROMPT_WORDS.toLocaleString()} words
                      </span>
                      {customImagePrompt.trim() !== savedCustomImagePrompt.trim() && (
                        <span className="text-[10px] font-semibold text-[#B45309]">
                          Modified (click Save to keep)
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#6B5860]">
                      Edit, save, or remove your image generation prompt anytime (up to {MAX_CUSTOM_IMAGE_PROMPT_WORDS.toLocaleString()} words). Leave empty for automatic styles.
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
                        disabled={generating || savingPrompt}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#22181C] hover:bg-[#FAF6F2] disabled:opacity-45"
                      >
                        <RotateCcw className="h-3 w-3 text-[#C83E6B]" />
                        Load Universal
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleSaveCustomPrompt}
                      disabled={generating || savingPrompt || !customImagePrompt.trim()}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#22181C] hover:bg-[#FAF6F2] disabled:opacity-45"
                    >
                      <Save className="h-3 w-3 text-[#C83E6B]" />
                      Save
                    </button>
                    {(customImagePrompt.trim() || savedCustomImagePrompt.trim()) && (
                      <button
                        type="button"
                        onClick={handleDeleteCustomPrompt}
                        disabled={generating || savingPrompt}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#F3D0DC] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#B91C1C] hover:bg-[#FDF2F6] disabled:opacity-45"
                      >
                        <Trash2 className="h-3 w-3" />
                        Remove
                      </button>
                    )}
                  </div>
                </div>
                <textarea
                  id="custom-image-prompt"
                  rows={6}
                  value={customImagePrompt}
                  onChange={(e) => setCustomImagePrompt(enforceWordLimitWhileTyping(e.target.value))}
                  disabled={generating || savingPrompt}
                  placeholder="e.g., Warm oak desk with soft morning sunlight, iced matcha latte, fresh eucalyptus leaves, cozy minimalist aesthetic"
                  className="w-full rounded-lg border border-[#DFD2C8] bg-white px-3 py-2 text-xs leading-relaxed text-[#22181C] placeholder:text-[#9A8890] focus:border-[#C83E6B] focus:outline-none disabled:opacity-60"
                />
              </div>
              )}

              {/* Auto-Publish Option */}
              <div className="flex items-center justify-between gap-4 rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-3.5">
                <div>
                  <div className="text-xs font-semibold text-[#22181C]">Auto-Publish to Pinterest</div>
                  <p className="text-[11px] text-[#6B5860]">
                    {!pinterestConnected
                      ? 'Connect your Pinterest account first to enable automatic publishing.'
                      : autoPublish
                      ? `Immediately publish generated pins to ${
                          activeProduct?.boardName || defaultBoardName || 'your selected board'
                        } without waiting for approval.`
                      : 'Off by default — generated pins go to Awaiting Approval unless you turn this on.'}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoPublish}
                  disabled={!pinterestConnected || generating}
                  onClick={() => setAutoPublish((v) => !v)}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                    autoPublish ? 'bg-[#C83E6B]' : 'bg-[#D6C7BF]'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                      autoPublish ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {imageMode === 'original_photo' &&
                activeProduct &&
                !referenceImageUrl &&
                activeProduct.images.length === 0 &&
                activeProduct.pdfPages.length === 0 && (
                <div className="rounded-lg border border-[#F3D0DC] bg-[#FDF6F8] p-3 text-xs text-[#7F1D47]">
                  <strong>Photo Required:</strong> &ldquo;{activeProduct.name}&rdquo; has no uploaded photos yet. Upload a Reference Image above or add photos to this product in the Product Library first.
                </div>
              )}

              {imageMode === 'editorial_composite' &&
                activeProduct &&
                activeProduct.images.length === 0 &&
                activeProduct.pdfPages.length === 0 && (
                <div className="rounded-lg border border-[#F3D0DC] bg-[#FDF6F8] p-3 text-xs text-[#7F1D47] space-y-1.5">
                  <p>
                    <strong>Note:</strong> "{activeProduct.name}" has no uploaded photo or PDF pages yet, so Editorial mode creates a styled card.
                  </p>
                  <div className="flex flex-wrap gap-3">
                    <button
                      type="button"
                      onClick={() => handleSelectImageMode('pollinations_ai')}
                      className="font-semibold text-[#C83E6B] underline"
                    >
                      Switch to Pollinations AI
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSelectImageMode('cloudflare_ai')}
                      className="font-semibold text-[#C83E6B] underline"
                    >
                      Switch to Cloudflare AI
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Active Product Preview */}
            <div className="lg:col-span-5 rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-4 space-y-3">
              <div className="text-xs font-semibold text-[#6B5860]">
                {selectionMode === 'random' ? 'Random Pin Generator Pool' : 'Selected PDF Product'}
              </div>
              {selectionMode === 'random' ? (
                <div className="space-y-2.5 text-xs text-[#57454C]">
                  <p className="font-semibold text-[#22181C]">
                    {rotationQueue.length} active {rotationQueue.length === 1 ? 'product' : 'products'} ready in random pool
                  </p>
                  <p className="leading-relaxed">
                    Each run randomly picks a product and unused pages from its uploaded 20–30+ page PDF (or photos), inspects those pages, and renders varied realistic styles, beautiful color palettes, and occasional human-hand mockups.
                  </p>
                </div>
              ) : activeProduct ? (
                <>
                  <div className="flex items-start gap-3">
                    <div className="h-16 w-16 shrink-0 rounded-lg border border-[#EAE0D8] bg-white overflow-hidden">
                      {activeProduct.images[0] || activeProduct.pdfPages[0] ? (
                        <img
                          src={activeProduct.images[0] || activeProduct.pdfPages[0]}
                          alt={activeProduct.name}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-[#C8A6B2]">
                          <Layers className="h-5 w-5" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <h3 className="font-display text-sm font-semibold text-[#22181C] line-clamp-2">
                        {activeProduct.name}
                      </h3>
                      <p className="mt-1 text-xs text-[#6B5860] line-clamp-1">
                        {activeProduct.targetAudience}
                        {activeProduct.pdfPages.length > 0
                          ? ` · ${activeProduct.pdfPages.length} PDF pages`
                          : ''}
                      </p>
                      <a
                        href={activeProduct.etsyUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-[#C83E6B] hover:underline"
                      >
                        Listing URL <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  </div>
                  <p className="text-xs text-[#57454C] line-clamp-3">{activeProduct.description}</p>
                  {activeProduct.keywords.length > 0 && (
                    <div className="text-xs text-[#8C7A80]">
                      Keywords: {activeProduct.keywords.join(', ')}
                    </div>
                  )}
                </>
              ) : (
                <p className="text-xs text-[#8C7A80]">No product selected.</p>
              )}
            </div>
          </div>
        )}

        {error && (
          <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-[#F5C2D1] bg-[#FDF2F5] p-4 text-xs text-[#9D174D]">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-semibold">Generation Error</p>
              <p className="break-words">{error}</p>
              {imageMode === 'gemini_ai' && (
                <div className="mt-1 flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      handleSelectImageMode('pollinations_ai');
                      setError(null);
                    }}
                    className="font-semibold underline"
                  >
                    Switch to Pollinations AI
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      handleSelectImageMode('cloudflare_ai');
                      setError(null);
                    }}
                    className="font-semibold underline"
                  >
                    Switch to Cloudflare AI
                  </button>
                </div>
              )}
              {imageMode === 'cloudflare_ai' && (
                <div className="mt-1 flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      handleSelectImageMode('pollinations_ai');
                      setError(null);
                    }}
                    className="font-semibold underline"
                  >
                    Switch to Pollinations AI
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      handleSelectImageMode('editorial_composite');
                      setError(null);
                    }}
                    className="font-semibold underline"
                  >
                    Switch to Editorial mode (unlimited free)
                  </button>
                </div>
              )}
              {imageMode === 'pollinations_ai' && (
                <button
                  type="button"
                  onClick={() => {
                    handleSelectImageMode('editorial_composite');
                    setError(null);
                  }}
                  className="mt-1 inline-block font-semibold underline"
                >
                  Switch to Editorial mode (unlimited free)
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Output Showcase */}
      {result && (
        <section className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#EAE0D8] bg-white p-5">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#15803D]">
                <CheckCircle2 className="h-4 w-4" />
                Generated {result.pins.length} Unique 1000×1500 Pins for "{result.product.name}"
                {result.publishedCount > 0 ? ` · ${result.publishedCount} Published Automatically` : ''}
              </div>
              <div className="text-xs text-[#6B5860]">
                Key Selling Points: {result.sellingPoints.join(' · ')}
              </div>
              {result.rotationDecision && (
                <div className="text-xs text-[#15803D]">
                  {result.rotationDecision.checkedWithAi ? 'AI Rotation Guard' : 'PDF Rotation'}: Cycle{' '}
                  {result.rotationDecision.cyclePosition}/{result.rotationDecision.cycleTotal}
                  {result.rotationDecision.cycleRepeated ? ' (New Cycle Started)' : ''} —{' '}
                  {result.rotationDecision.reason}
                </div>
              )}
              {result.warnings.length > 0 && (
                <div className="text-xs text-[#9D174D]">{result.warnings.join(' ')}</div>
              )}
            </div>
            <button
              type="button"
              onClick={onOpenGallery}
              className="rounded-lg border border-[#C83E6B] bg-[#FDF2F6] px-4 py-2 text-xs font-semibold text-[#9D174D] hover:bg-[#FCE4ED] whitespace-nowrap shrink-0"
            >
              Review & Approve in Gallery
            </button>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {result.pins.map((pin) => (
              <article key={pin.id} className="rounded-xl border border-[#EAE0D8] bg-white p-5">
                <div className="grid grid-cols-1 gap-5 sm:grid-cols-12">
                  <div className="sm:col-span-5">
                    <div className="aspect-[2/3] w-full overflow-hidden rounded-lg border border-[#EAE0D8] bg-[#FAF6F2]">
                      <img
                        src={pin.imagePath}
                        alt={pin.seoTitle}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    </div>
                  </div>
                  <div className="sm:col-span-7 space-y-3 min-w-0">
                    <div className="text-xs font-medium text-[#C83E6B]">
                      Concept {pin.conceptIndex} · {pin.conceptName}
                      {pin.sourcePageLabel ? ` · ${pin.sourcePageLabel}` : ''}
                      {pin.styleName ? ` · ${pin.styleName}` : ''} ·{' '}
                      {pin.imageMode === 'original_photo'
                        ? 'Original Photo'
                        : pin.imageMode === 'cloudflare_ai'
                        ? 'Cloudflare AI'
                        : pin.imageMode === 'pollinations_ai'
                        ? 'Pollinations AI'
                        : pin.imageMode === 'gemini_ai'
                        ? 'Gemini AI'
                        : 'Editorial'}
                    </div>
                    <h3 className="font-display text-base font-semibold text-[#22181C] leading-snug">
                      {pin.seoTitle}
                    </h3>
                    <p className="text-xs text-[#6B5860] italic">{pin.conceptAngle}</p>
                    <p className="text-xs leading-relaxed text-[#47383D]">{pin.seoDescription}</p>
                    <div className="text-xs text-[#8C7A80]">
                      <span className="font-medium text-[#22181C]">Keywords:</span> {pin.keywords.join(', ')}
                    </div>
                    {pin.boardName && (
                      <div className="text-xs text-[#6B5860] truncate">
                        <span className="font-medium text-[#22181C]">Target Board:</span> {pin.boardName}
                      </div>
                    )}
                    {pin.pinterestUrl && (
                      <div>
                        <a
                          href={pin.pinterestUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#15803D] hover:underline"
                        >
                          Published Live on Pinterest <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    )}
                    {pin.publishError && (
                      <div className="text-xs text-[#B45309] leading-snug">{pin.publishError}</div>
                    )}
                    <div className="pt-1 text-xs text-[#6B5860] truncate">
                      Product Link:{' '}
                      <a
                        href={pin.etsyUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="font-medium text-[#C83E6B] underline"
                      >
                        {pin.etsyUrl}
                      </a>
                    </div>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
