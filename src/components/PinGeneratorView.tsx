import { useState, useEffect } from 'react';
import { AlertCircle, CheckCircle2, ExternalLink, Layers, RefreshCw, Sparkles } from 'lucide-react';
import { api } from '../api';
import type { EtsyProduct, GeneratedPin, ImageSourceMode } from '../types';

interface PinGeneratorViewProps {
  products: EtsyProduct[];
  rotationQueue: EtsyProduct[];
  preselectedProductId: number | null;
  cloudflareConfigured?: boolean;
  preferredImageMode?: ImageSourceMode;
  onClearPreselect: () => void;
  onGenerated: () => Promise<void>;
  onOpenGallery: () => void;
}

const IMAGE_MODE_STORAGE_KEY = 'bloomcraft_pin_image_mode';

function readStoredImageMode(): ImageSourceMode | null {
  try {
    const val = window.localStorage.getItem(IMAGE_MODE_STORAGE_KEY);
    if (val === 'cloudflare_ai' || val === 'editorial_composite' || val === 'gemini_ai') {
      return val;
    }
  } catch {
    // Ignore storage access errors
  }
  return null;
}

export function PinGeneratorView({
  products,
  rotationQueue,
  preselectedProductId,
  cloudflareConfigured,
  preferredImageMode,
  onClearPreselect,
  onGenerated,
  onOpenGallery,
}: PinGeneratorViewProps) {
  const [useFairRotation, setUseFairRotation] = useState(!preselectedProductId);
  const [selectedProductId, setSelectedProductId] = useState<number>(
    preselectedProductId ?? rotationQueue[0]?.id ?? products[0]?.id ?? 0
  );
  const [pinCount, setPinCount] = useState<2 | 3>(2);
  const [imageMode, setImageMode] = useState<ImageSourceMode>(() => {
    const stored = readStoredImageMode();
    if (stored) return stored;
    if (cloudflareConfigured) return 'cloudflare_ai';
    return preferredImageMode ?? 'editorial_composite';
  });

  const handleSelectImageMode = (mode: ImageSourceMode) => {
    setImageMode(mode);
    try {
      window.localStorage.setItem(IMAGE_MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage access errors
    }
  };

  useEffect(() => {
    if (cloudflareConfigured && !readStoredImageMode()) {
      setImageMode('cloudflare_ai');
    }
  }, [cloudflareConfigured]);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    product: EtsyProduct;
    sellingPoints: string[];
    pins: GeneratedPin[];
    warnings: string[];
  } | null>(null);

  useEffect(() => {
    if (preselectedProductId) {
      setUseFairRotation(false);
      setSelectedProductId(preselectedProductId);
    }
  }, [preselectedProductId]);

  useEffect(() => {
    if (!selectedProductId && (rotationQueue[0] || products[0])) {
      setSelectedProductId(rotationQueue[0]?.id ?? products[0]?.id ?? 0);
    }
  }, [products, rotationQueue, selectedProductId]);

  const nextFairProduct = rotationQueue[0] ?? null;
  const activeProduct = useFairRotation
    ? nextFairProduct
    : products.find((p) => p.id === selectedProductId) ?? null;

  const handleGenerate = async () => {
    setGenerating(true);
    setError(null);
    try {
      const data = await api.generatePins({
        productId: useFairRotation ? null : selectedProductId,
        count: pinCount,
        imageMode,
        useFairRotation,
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
            <h2 className="font-display text-xl font-semibold text-[#22181C]">AI Pin Concept & 1000×1500 Studio</h2>
            <p className="mt-1 text-sm text-[#6B5860]">
              Gemini analyzes your digital PDF listing, identifies selling points, writes unique SEO copy, and creates vertical 1000×1500 PNG pins.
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
                Generating {pinCount} Pins...
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" />
                Generate {pinCount} Pin Concepts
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
                <label className="block text-xs font-semibold text-[#22181C]">Product Selection Mode</label>
                <div className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => {
                      setUseFairRotation(true);
                      onClearPreselect();
                    }}
                    className={`rounded-xl border p-3.5 text-left transition-colors ${
                      useFairRotation
                        ? 'border-[#C83E6B] bg-[#FDF2F6]'
                        : 'border-[#EAE0D8] bg-[#FCF9F6] hover:border-[#D9A7B8]'
                    }`}
                  >
                    <div className="text-xs font-semibold text-[#22181C]">Fair Rotation (Recommended)</div>
                    <div className="mt-1 text-xs text-[#6B5860]">
                      {nextFairProduct
                        ? `Auto-selects "${nextFairProduct.name}" (${nextFairProduct.promotionCount} runs)`
                        : 'No active products in queue'}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setUseFairRotation(false)}
                    className={`rounded-xl border p-3.5 text-left transition-colors ${
                      !useFairRotation
                        ? 'border-[#C83E6B] bg-[#FDF2F6]'
                        : 'border-[#EAE0D8] bg-[#FCF9F6] hover:border-[#D9A7B8]'
                    }`}
                  >
                    <div className="text-xs font-semibold text-[#22181C]">Specific Product Override</div>
                    <div className="mt-1 text-xs text-[#6B5860]">Choose any PDF manually from your library</div>
                  </button>
                </div>

                {!useFairRotation && (
                  <select
                    value={selectedProductId}
                    onChange={(e) => setSelectedProductId(Number(e.target.value))}
                    className="mt-3 w-full rounded-lg border border-[#DFD2C8] bg-white px-3.5 py-2.5 text-sm text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                  >
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.promotionCount} promotions)
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-[#22181C]">Pin Concepts to Generate</label>
                  <div className="mt-2 flex items-center gap-2 rounded-lg bg-[#F5EDE6] p-1">
                    {[2, 3].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setPinCount(n as 2 | 3)}
                        className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                          pinCount === n ? 'bg-white text-[#22181C] shadow-xs' : 'text-[#6B5860] hover:text-[#22181C]'
                        }`}
                      >
                        {n} Concepts
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#22181C]">1000×1500 Image Engine</label>
                  <div className="mt-2 grid grid-cols-3 gap-1.5 rounded-lg bg-[#F5EDE6] p-1">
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

              <p className="text-xs leading-relaxed text-[#6B5860]">
                {imageMode === 'gemini_ai'
                  ? 'Gemini AI Image uses Gemini image generation resized cleanly to 1000×1500 PNG. Requires a billing-enabled GEMINI_API_KEY.'
                  : imageMode === 'cloudflare_ai'
                  ? 'Free Cloudflare AI creates brand-new 1000×1500 studio desk scenes (different angles, lighting, and props) while restoring your exact crisp planner screen and adding headline and description typography.'
                  : 'Editorial 1000×1500 renders a full-bleed studio PNG using your uploaded product image, Gemini-analyzed selling points, and crisp typography.'}
              </p>

              {imageMode === 'editorial_composite' && activeProduct && activeProduct.images.length === 0 && (
                <div className="rounded-lg border border-[#F3D0DC] bg-[#FDF6F8] p-3 text-xs text-[#7F1D47] space-y-1.5">
                  <p>
                    <strong>Note:</strong> "{activeProduct.name}" has no uploaded product image yet, so Editorial mode creates a text-only card.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleSelectImageMode('cloudflare_ai')}
                    className="font-semibold text-[#C83E6B] underline"
                  >
                    Switch to Free Cloudflare AI for generated lifestyle photos
                  </button>
                </div>
              )}
            </div>

            {/* Active Product Preview */}
            <div className="lg:col-span-5 rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-4 space-y-3">
              <div className="text-xs font-semibold text-[#6B5860]">Selected PDF Product</div>
              {activeProduct ? (
                <>
                  <div className="flex items-start gap-3">
                    <div className="h-16 w-16 shrink-0 rounded-lg border border-[#EAE0D8] bg-white overflow-hidden">
                      {activeProduct.images[0] ? (
                        <img
                          src={activeProduct.images[0]}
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
                <button
                  type="button"
                  onClick={() => {
                    handleSelectImageMode('cloudflare_ai');
                    setError(null);
                  }}
                  className="mt-1 inline-block font-semibold underline"
                >
                  Switch to Free Cloudflare AI mode
                </button>
              )}
              {imageMode === 'cloudflare_ai' && error.toLowerCase().includes('neuron') && (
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
              </div>
              <div className="text-xs text-[#6B5860]">
                Key Selling Points: {result.sellingPoints.join(' · ')}
              </div>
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
                      Concept {pin.conceptIndex} · {pin.conceptName} ·{' '}
                      {pin.imageMode === 'cloudflare_ai'
                        ? 'Cloudflare AI'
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
