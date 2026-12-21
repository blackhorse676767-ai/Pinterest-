import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Check, ExternalLink, FileText, ImagePlus, Loader2, Pencil, Plus, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { api } from '../api';
import { openPdfFile, renderPdfPageToDataUrl, type PdfSession } from '../utils/pdfImport';
import type { EtsyProduct, PdfPresentationFormat, PinterestBoard } from '../types';

interface ProductLibraryViewProps {
  products: EtsyProduct[];
  boards?: PinterestBoard[];
  onRefresh: () => Promise<void>;
  onGenerateForProduct: (productId: number) => void;
}

interface ProductFormState {
  name: string;
  etsyUrl: string;
  description: string;
  targetAudience: string;
  keywordsText: string;
  boardId: string;
  boardName: string | null;
  images: string[];
  pdfPages: string[];
  pdfFileName: string | null;
  pdfFormat: PdfPresentationFormat;
  imageUrlInput: string;
  isActive: boolean;
}

const emptyForm: ProductFormState = {
  name: '',
  etsyUrl: '',
  description: '',
  targetAudience: '',
  keywordsText: '',
  boardId: '',
  boardName: null,
  images: [],
  pdfPages: [],
  pdfFileName: null,
  pdfFormat: 'auto',
  imageUrlInput: '',
  isActive: true,
};

interface PdfThumb {
  pageNumber: number;
  dataUrl: string;
}

const PDF_BATCH_SIZE = 8;
const MAX_PRODUCT_LIBRARY_PHOTOS = 50;

export function ProductLibraryView({ products, boards = [], onRefresh, onGenerateForProduct }: ProductLibraryViewProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<ProductFormState>(emptyForm);
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [pdfExtractProgress, setPdfExtractProgress] = useState<{ done: number; total: number } | null>(null);
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);
  const [pdfSession, setPdfSession] = useState<PdfSession | null>(null);
  const [pdfThumbs, setPdfThumbs] = useState<PdfThumb[]>([]);
  const [selectedPdfPages, setSelectedPdfPages] = useState<number[]>([]);
  const [loadingPdfPages, setLoadingPdfPages] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const activePdfRef = useRef<PdfSession | null>(null);

  const closePdfPicker = () => {
    if (activePdfRef.current) {
      void activePdfRef.current.close();
      activePdfRef.current = null;
    }
    setPdfSession(null);
    setPdfThumbs([]);
    setSelectedPdfPages([]);
    setLoadingPdfPages(false);
    setPdfExtractProgress(null);
  };

  useEffect(() => {
    activePdfRef.current = pdfSession;
  }, [pdfSession]);

  useEffect(() => {
    return () => {
      if (activePdfRef.current) {
        void activePdfRef.current.close();
        activePdfRef.current = null;
      }
    };
  }, []);

  const closeModal = () => {
    closePdfPicker();
    setPdfNotice(null);
    setModalOpen(false);
  };

  const openNewModal = () => {
    closePdfPicker();
    setEditingId(null);
    setForm(emptyForm);
    setPdfNotice(null);
    setError(null);
    setModalOpen(true);
  };

  const openEditModal = (product: EtsyProduct) => {
    closePdfPicker();
    setEditingId(product.id);
    setForm({
      name: product.name,
      etsyUrl: product.etsyUrl,
      description: product.description,
      targetAudience: product.targetAudience,
      keywordsText: product.keywords.join(', '),
      boardId: product.boardId || '',
      boardName: product.boardName || null,
      images: product.images,
      pdfPages: product.pdfPages || [],
      pdfFileName: product.pdfFileName || null,
      pdfFormat: product.pdfFormat || 'auto',
      imageUrlInput: '',
      isActive: product.isActive,
    });
    setPdfNotice(null);
    setError(null);
    setModalOpen(true);
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const remainingSlots = Math.max(0, MAX_PRODUCT_LIBRARY_PHOTOS - form.images.length);
    if (remainingSlots === 0) {
      setError(`You already have ${MAX_PRODUCT_LIBRARY_PHOTOS} photos. Remove one before uploading another photo.`);
      e.target.value = '';
      return;
    }

    const toUpload = Array.from(files).slice(0, remainingSlots);
    setUploading(true);
    setUploadProgress({ done: 0, total: toUpload.length });
    setError(null);
    setPdfNotice(null);
    try {
      const uploadedUrls: string[] = [];
      for (let i = 0; i < toUpload.length; i += 1) {
        const file = toUpload[i];
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error('Failed to read image file.'));
          reader.readAsDataURL(file);
        });
        const { url } = await api.uploadProductImage(dataUrl);
        uploadedUrls.push(url);
        setUploadProgress({ done: i + 1, total: toUpload.length });
      }
      setForm((prev) => ({
        ...prev,
        images: [...prev.images, ...uploadedUrls],
      }));
      if (files.length > remainingSlots) {
        setError(`Uploaded ${toUpload.length} photos (up to ${MAX_PRODUCT_LIBRARY_PHOTOS} photos per product).`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Image upload failed.');
    } finally {
      setUploading(false);
      setUploadProgress(null);
      e.target.value = '';
    }
  };

  const loadPdfThumbnailBatch = async (session: PdfSession, startPage: number) => {
    setLoadingPdfPages(true);
    try {
      const endPage = Math.min(session.numPages, startPage + PDF_BATCH_SIZE - 1);
      const rendered: PdfThumb[] = [];
      for (let pageNum = startPage; pageNum <= endPage; pageNum += 1) {
        const thumbUrl = await renderPdfPageToDataUrl(session.doc, pageNum, 360);
        rendered.push({ pageNumber: pageNum, dataUrl: thumbUrl });
      }
      setPdfThumbs((prev) => [...prev, ...rendered]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to preview PDF pages.');
    } finally {
      setLoadingPdfPages(false);
    }
  };

  const importPdfPages = async (session: PdfSession, pageNumbers: number[]) => {
    const remainingSlots = Math.max(0, MAX_PRODUCT_LIBRARY_PHOTOS - form.images.length);
    if (remainingSlots === 0) {
      setError(`You already have ${MAX_PRODUCT_LIBRARY_PHOTOS} photos. Remove one before importing PDF pages.`);
      return;
    }
    const pagesToImport = pageNumbers.slice(0, remainingSlots);
    if (pagesToImport.length === 0) return;

    setUploadingPdf(true);
    setError(null);
    setPdfNotice(null);
    try {
      const uploadedUrls: string[] = [];
      for (const pageNum of pagesToImport) {
        const highResDataUrl = await renderPdfPageToDataUrl(session.doc, pageNum, 2000);
        const { url } = await api.uploadProductImage(highResDataUrl);
        uploadedUrls.push(url);
      }
      setForm((prev) => ({
        ...prev,
        images: [...prev.images, ...uploadedUrls],
      }));
      setPdfNotice(
        `Imported ${uploadedUrls.length} ${uploadedUrls.length === 1 ? 'page' : 'pages'} from "${session.fileName}".`
      );
      closePdfPicker();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not import PDF pages.');
    } finally {
      setUploadingPdf(false);
    }
  };

  const importEntirePdfForRandomPool = async (session: PdfSession) => {
    const totalToImport = Math.min(60, session.numPages);
    setUploadingPdf(true);
    setError(null);
    setPdfNotice(null);
    setPdfExtractProgress({ done: 0, total: totalToImport });

    try {
      const allUrls: string[] = [];
      for (let start = 1; start <= totalToImport; start += 3) {
        const batchNums: number[] = [];
        for (let p = start; p < start + 3 && p <= totalToImport; p += 1) {
          batchNums.push(p);
        }
        const renderedUrls = await Promise.all(
          batchNums.map(async (pageNum) => {
            const dataUrl = await renderPdfPageToDataUrl(session.doc, pageNum, 1600);
            const { url } = await api.uploadProductImage(dataUrl);
            return url;
          })
        );
        allUrls.push(...renderedUrls);
        setPdfExtractProgress({ done: allUrls.length, total: totalToImport });
      }

      setForm((prev) => ({
        ...prev,
        pdfPages: allUrls,
        pdfFileName: session.fileName,
        images: prev.images.length > 0 ? prev.images : allUrls.slice(0, 3),
      }));
      setPdfNotice(
        `Saved ${allUrls.length} random-rotation PDF pages from "${session.fileName}".`
      );
      closePdfPicker();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not extract full PDF.');
    } finally {
      setUploadingPdf(false);
      setPdfExtractProgress(null);
    }
  };

  const handlePdfUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    closePdfPicker();
    setError(null);
    setPdfNotice(null);
    setUploadingPdf(true);
    try {
      const session = await openPdfFile(file);
      if (session.numPages === 1) {
        const highResDataUrl = await renderPdfPageToDataUrl(session.doc, 1, 2000);
        const { url } = await api.uploadProductImage(highResDataUrl);
        setForm((prev) => ({
          ...prev,
          images: prev.images.length < MAX_PRODUCT_LIBRARY_PHOTOS ? [...prev.images, url] : prev.images,
          pdfPages: [url],
          pdfFileName: session.fileName,
        }));
        setPdfNotice(`Imported page 1 from "${session.fileName}".`);
        void session.close();
        return;
      }

      setPdfSession(session);
      setSelectedPdfPages([1]);
      setUploadingPdf(false);
      await loadPdfThumbnailBatch(session, 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF upload failed.');
    } finally {
      setUploadingPdf(false);
    }
  };

  const togglePdfPageSelection = (pageNumber: number) => {
    const remainingSlots = Math.max(0, MAX_PRODUCT_LIBRARY_PHOTOS - form.images.length);
    setSelectedPdfPages((prev) => {
      if (prev.includes(pageNumber)) {
        return prev.filter((p) => p !== pageNumber);
      }
      if (prev.length >= remainingSlots) {
        setError(
          `You can import up to ${remainingSlots} more ${remainingSlots === 1 ? 'page' : 'pages'} (up to ${MAX_PRODUCT_LIBRARY_PHOTOS} photos total).`
        );
        return prev;
      }
      setError(null);
      return [...prev, pageNumber].sort((a, b) => a - b);
    });
  };

  const handleAddImageUrl = () => {
    const trimmed = form.imageUrlInput.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://')) {
      setError('Image URL must start with https:// or http://');
      return;
    }
    setError(null);
    setForm((prev) => ({
      ...prev,
      images: [...prev.images, trimmed],
      imageUrlInput: '',
    }));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const keywords = form.keywordsText
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean);

      const payload = {
        name: form.name.trim(),
        etsyUrl: form.etsyUrl.trim(),
        description: form.description.trim(),
        targetAudience: form.targetAudience.trim() || 'Digital printable & planner shoppers',
        keywords,
        boardId: form.boardId || null,
        boardName: form.boardId ? form.boardName : null,
        images: form.images,
        pdfPages: form.pdfPages,
        pdfFileName: form.pdfFileName,
        pdfFormat: form.pdfFormat,
        isActive: form.isActive,
      };

      if (editingId) {
        await api.updateProduct(editingId, payload);
      } else {
        await api.createProduct(payload);
      }

      await onRefresh();
      closeModal();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save product.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (product: EtsyProduct) => {
    await api.updateProduct(product.id, { isActive: !product.isActive });
    await onRefresh();
  };

  const handleDelete = async (product: EtsyProduct) => {
    await api.deleteProduct(product.id);
    await onRefresh();
  };

  const filtered = products.filter((p) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      p.name.toLowerCase().includes(q) ||
      p.targetAudience.toLowerCase().includes(q) ||
      p.keywords.some((k) => k.toLowerCase().includes(q))
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex-1 min-w-[220px] max-w-md">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search PDF products, audience, or keywords..."
            className="w-full rounded-lg border border-[#DFD2C8] bg-white px-3.5 py-2 text-sm text-[#22181C] placeholder-[#9E8B92] focus:border-[#C83E6B] focus:outline-none"
          />
        </div>
        <button
          type="button"
          onClick={openNewModal}
          className="inline-flex items-center gap-2 rounded-lg bg-[#C83E6B] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#B0305B] whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" />
          Add PDF Product
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-[#EAE0D8] bg-white px-6 py-14 text-center">
          <ImagePlus className="mx-auto h-9 w-9 text-[#C8A6B2]" />
          <h3 className="mt-3 font-display text-lg font-semibold text-[#22181C]">
            {products.length === 0 ? 'Your Digital PDF Library is Empty' : 'No matching PDF products'}
          </h3>
          <p className="mt-1.5 mx-auto max-w-md text-sm text-[#6B5860]">
            Add your digital PDF listings with their product URL, target audience, keywords, and mockup photos or PDF pages to power AI pin generation and fair rotation.
          </p>
          {products.length === 0 && (
            <button
              type="button"
              onClick={openNewModal}
              className="mt-5 inline-flex items-center gap-2 rounded-lg bg-[#C83E6B] px-4 py-2 text-sm font-semibold text-white hover:bg-[#B0305B]"
            >
              <Plus className="h-4 w-4" />
              Add First PDF Product
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((product) => (
            <article
              key={product.id}
              className="flex flex-col justify-between rounded-xl border border-[#EAE0D8] bg-white overflow-hidden transition-colors hover:border-[#D9A7B8]"
            >
              <div>
                <div className="relative aspect-[4/3] w-full bg-[#F6EFE9] border-b border-[#EFE6DF] overflow-hidden">
                  {product.images[0] || product.pdfPages[0] ? (
                    <img
                      src={product.images[0] || product.pdfPages[0]}
                      alt={product.name}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#FAF3EE] to-[#F7E5EC] px-4 text-center">
                      <span className="font-display text-base font-semibold text-[#6E4956] line-clamp-2">
                        {product.name}
                      </span>
                      <span className="mt-1 text-xs text-[#9C7D87]">Digital PDF Listing</span>
                    </div>
                  )}
                </div>

                <div className="p-5 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-display text-base font-semibold text-[#22181C] leading-snug line-clamp-2">
                      {product.name}
                    </h3>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#6B5860]">
                    <span>{product.isActive ? 'Active in rotation' : 'Paused'}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{product.promotionCount} promotions</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {product.images.length} {product.images.length === 1 ? 'photo' : 'photos'}
                      {product.pdfPages.length > 0 ? ` · ${product.pdfPages.length} PDF pages` : ''}
                      {product.pdfFormat === 'hyperlinked_tablet'
                        ? ' · Hyperlinked Tablet'
                        : product.pdfFormat === 'printable_paper'
                        ? ' · A4 / Letter Paper'
                        : ''}
                    </span>
                  </div>

                  <p className="text-xs leading-relaxed text-[#57454C] line-clamp-3">{product.description}</p>

                  <div className="text-xs text-[#6B5860]">
                    <span className="font-medium text-[#22181C]">Audience:</span> {product.targetAudience}
                  </div>

                  {product.boardName && (
                    <div className="text-xs text-[#6B5860] truncate">
                      <span className="font-medium text-[#22181C]">Board:</span> {product.boardName}
                    </div>
                  )}

                  {product.keywords.length > 0 && (
                    <div className="text-xs text-[#8C7A80] line-clamp-2">
                      {product.keywords.join(' · ')}
                    </div>
                  )}
                </div>
              </div>

              <div className="border-t border-[#EFE6DF] bg-[#FCF9F6] px-5 py-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => onGenerateForProduct(product.id)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#C83E6B] hover:text-[#9D174D]"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Create Pins
                  </button>
                  <a
                    href={product.etsyUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#6B5860] hover:text-[#22181C]"
                  >
                    Product Link <ExternalLink className="h-3 w-3" />
                  </a>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleToggleActive(product)}
                    className="rounded-md px-2 py-1 text-xs font-medium text-[#6B5860] hover:bg-[#EFE6DF] hover:text-[#22181C]"
                  >
                    {product.isActive ? 'Pause' : 'Activate'}
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditModal(product)}
                    aria-label={`Edit ${product.name}`}
                    className="rounded-md p-1.5 text-[#6B5860] hover:bg-[#EFE6DF] hover:text-[#22181C]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(product)}
                    aria-label={`Delete ${product.name}`}
                    className="rounded-md p-1.5 text-[#6B5860] hover:bg-[#FCE8EE] hover:text-[#B91C1C]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Add / Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[#EAE0D8] bg-white p-6">
            <div className="flex items-center justify-between border-b border-[#EFE6DF] pb-4">
              <h2 className="font-display text-xl font-semibold text-[#22181C]">
                {editingId ? 'Edit Digital PDF Product' : 'Add Digital PDF Product'}
              </h2>
              <button
                type="button"
                onClick={closeModal}
                aria-label="Close modal"
                className="rounded-lg p-1.5 text-[#6B5860] hover:bg-[#FAF6F2]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="mt-5 space-y-4">
              {error && (
                <div className="rounded-lg border border-[#F5C2D1] bg-[#FDF2F5] px-4 py-2.5 text-xs font-medium text-[#9D174D]">
                  {error}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-[#22181C]">PDF Product Name</label>
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g., 2026 Minimalist Aesthetic Digital Budget Planner PDF"
                  className="mt-1.5 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3.5 py-2 text-sm text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#22181C]">Product Destination URL</label>
                <input
                  type="url"
                  required
                  value={form.etsyUrl}
                  onChange={(e) => setForm({ ...form, etsyUrl: e.target.value })}
                  placeholder="https://yourshop.com/products/printable-planner"
                  className="mt-1.5 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3.5 py-2 text-sm text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-[#22181C]">Target Audience</label>
                  <input
                    type="text"
                    required
                    value={form.targetAudience}
                    onChange={(e) => setForm({ ...form, targetAudience: e.target.value })}
                    placeholder="e.g., Busy moms, college students, small shop owners"
                    className="mt-1.5 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3.5 py-2 text-sm text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#22181C]">Main Keywords (comma-separated)</label>
                  <input
                    type="text"
                    value={form.keywordsText}
                    onChange={(e) => setForm({ ...form, keywordsText: e.target.value })}
                    placeholder="budget planner pdf, printable tracker, digital download"
                    className="mt-1.5 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3.5 py-2 text-sm text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#22181C]">
                  PDF Presentation Style
                </label>
                <p className="mt-0.5 text-[11px] text-[#6B5860]">
                  Choose whether AI showcases this PDF on a tablet screen (for hyperlinked GoodNotes/iPad planners) or as a printed A4 / US Letter paper sheet on a desk.
                </p>
                <select
                  value={form.pdfFormat}
                  onChange={(e) => setForm({ ...form, pdfFormat: e.target.value as PdfPresentationFormat })}
                  className="mt-1.5 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3.5 py-2 text-sm text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                >
                  <option value="auto">Auto-Detect (Hyperlinked = Tablet, A4/US Letter = Printed Paper)</option>
                  <option value="hyperlinked_tablet">Hyperlinked Digital Planner (Tablet / iPad Mockup)</option>
                  <option value="printable_paper">A4 / US Letter Printable PDF (Printed Paper Flatlay)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#22181C]">
                  Destination Pinterest Board (Optional)
                </label>
                <p className="mt-0.5 text-[11px] text-[#6B5860]">
                  Pin this product to a specific board every time, or leave on Automatic to let Daily Schedule match the best board.
                </p>
                <select
                  value={form.boardId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    const found = boards.find((b) => b.id === nextId);
                    setForm({
                      ...form,
                      boardId: nextId,
                      boardName: found ? found.name : nextId ? form.boardName : null,
                    });
                  }}
                  className="mt-1.5 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3.5 py-2 text-sm text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                >
                  <option value="">Automatic (Smart Match / Default Board)</option>
                  {form.boardId && !boards.some((b) => b.id === form.boardId) && (
                    <option value={form.boardId}>{form.boardName || form.boardId}</option>
                  )}
                  {boards.map((board) => (
                    <option key={board.id} value={board.id}>
                      {board.name} ({board.privacy} · {board.pinCount} pins)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#22181C]">Product Description</label>
                <textarea
                  required
                  rows={4}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder="Describe what is included in the PDF, page count, sizes (A4/US Letter), benefits, and who it helps..."
                  className="mt-1.5 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3.5 py-2 text-sm text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block text-xs font-semibold text-[#22181C]">
                    Product Photos or PDF Pages ({form.images.length}/{MAX_PRODUCT_LIBRARY_PHOTOS})
                  </label>
                  {form.images.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setForm((prev) => ({ ...prev, images: [] }))}
                      className="text-[11px] font-semibold text-[#C83E6B] hover:underline"
                    >
                      Clear All Photos
                    </button>
                  )}
                </div>
                <p className="mt-0.5 text-[11px] text-[#6B5860]">
                  Add up to {MAX_PRODUCT_LIBRARY_PHOTOS} mockup photos directly (saved with no 6-photo limit), or upload your PDF file to pick cover &amp; interior pages at crisp high resolution.
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[#DFD2C8] bg-[#FAF6F2] px-3.5 py-2 text-xs font-semibold text-[#22181C] hover:bg-[#F2EAE2]">
                    {uploading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#C83E6B]" />
                    ) : (
                      <Upload className="h-3.5 w-3.5 text-[#C83E6B]" />
                    )}
                    {uploading && uploadProgress
                      ? `Uploading ${uploadProgress.done}/${uploadProgress.total}...`
                      : uploading
                      ? 'Uploading Photos...'
                      : 'Upload Photos'}
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={handleFileUpload}
                      disabled={uploading || uploadingPdf}
                      className="sr-only"
                    />
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[#E6C5D1] bg-[#FDF2F6] px-3.5 py-2 text-xs font-semibold text-[#9D174D] hover:bg-[#FCE4ED]">
                    <FileText className="h-3.5 w-3.5 text-[#C83E6B]" />
                    {uploadingPdf ? 'Reading PDF...' : 'Upload PDF'}
                    <input
                      type="file"
                      accept=".pdf,application/pdf"
                      onChange={handlePdfUpload}
                      disabled={uploading || uploadingPdf}
                      className="sr-only"
                    />
                  </label>
                  <div className="flex flex-1 min-w-[200px] items-center gap-1.5">
                    <input
                      type="url"
                      value={form.imageUrlInput}
                      onChange={(e) => setForm({ ...form, imageUrlInput: e.target.value })}
                      placeholder="Or paste https:// product image URL"
                      className="flex-1 rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleAddImageUrl}
                      className="rounded-lg border border-[#DFD2C8] px-3 py-1.5 text-xs font-semibold text-[#22181C] hover:bg-[#FAF6F2]"
                    >
                      Add
                    </button>
                  </div>
                </div>

                {form.pdfPages.length > 0 && !pdfSession && (
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E6C5D1] bg-[#FDF6F8] px-3 py-2 text-xs text-[#7F1D47]">
                    <span className="min-w-0 truncate">
                      <strong>{form.pdfPages.length} PDF pages</strong>
                      {form.pdfFileName ? ` (${form.pdfFileName})` : ''} active for random daily pin generation
                    </span>
                    <button
                      type="button"
                      onClick={() => setForm((prev) => ({ ...prev, pdfPages: [], pdfFileName: null }))}
                      className="font-semibold text-[#C83E6B] hover:underline shrink-0"
                    >
                      Clear PDF Pool
                    </button>
                  </div>
                )}

                {pdfNotice && (
                  <div className="mt-2.5 rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] px-3 py-2 text-xs font-medium text-[#15803D]">
                    {pdfNotice}
                  </div>
                )}

                {pdfSession && (
                  <div className="mt-3 rounded-xl border border-[#E6C5D1] bg-[#FCF7F9] p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#22181C] truncate">
                          {pdfSession.fileName} ({pdfSession.numPages} pages)
                        </div>
                        <div className="text-[11px] text-[#6B5860]">
                          Import all pages for random daily pins, or tap up to {Math.max(0, MAX_PRODUCT_LIBRARY_PHOTOS - form.images.length)} specific pages below.
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={closePdfPicker}
                        disabled={uploadingPdf}
                        className="rounded-lg p-1 text-[#6B5860] hover:bg-[#EFE6DF]"
                        aria-label="Close PDF page picker"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#E6C5D1] bg-white p-2.5">
                      <button
                        type="button"
                        disabled={uploadingPdf}
                        onClick={() => void importEntirePdfForRandomPool(pdfSession)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#C83E6B] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#B0305B] disabled:opacity-60"
                      >
                        {uploadingPdf && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        {pdfExtractProgress
                          ? `Extracting ${pdfExtractProgress.done} / ${pdfExtractProgress.total} pages...`
                          : `Use Entire PDF (${Math.min(60, pdfSession.numPages)} pages) for Random Daily Pins`}
                      </button>
                      {Math.max(0, MAX_PRODUCT_LIBRARY_PHOTOS - form.images.length) > 1 && (
                        <button
                          type="button"
                          disabled={uploadingPdf}
                          onClick={() => {
                            const count = Math.min(
                              3,
                              pdfSession.numPages,
                              Math.max(0, MAX_PRODUCT_LIBRARY_PHOTOS - form.images.length)
                            );
                            const pages = Array.from({ length: count }, (_, i) => i + 1);
                            void importPdfPages(pdfSession, pages);
                          }}
                          className="rounded-lg border border-[#DFD2C8] bg-[#FAF6F2] px-3 py-2 text-[11px] font-semibold text-[#22181C] hover:bg-[#F2EAE2] disabled:opacity-50"
                        >
                          Or Quick-Add First{' '}
                          {Math.min(3, pdfSession.numPages, Math.max(0, MAX_PRODUCT_LIBRARY_PHOTOS - form.images.length))}{' '}
                          as Photos
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                      {pdfThumbs.map((thumb) => {
                        const isSelected = selectedPdfPages.includes(thumb.pageNumber);
                        return (
                          <button
                            key={thumb.pageNumber}
                            type="button"
                            disabled={uploadingPdf}
                            onClick={() => togglePdfPageSelection(thumb.pageNumber)}
                            className={`relative overflow-hidden rounded-lg border text-left transition-all ${
                              isSelected
                                ? 'border-[#C83E6B] ring-2 ring-[#C83E6B]/30'
                                : 'border-[#EAE0D8] hover:border-[#D9A7B8]'
                            }`}
                          >
                            <div className="aspect-[3/4] w-full bg-white">
                              <img
                                src={thumb.dataUrl}
                                alt={`Page ${thumb.pageNumber}`}
                                className="h-full w-full object-contain"
                              />
                            </div>
                            <div className="flex items-center justify-between bg-[#FAF6F2] px-2 py-1 text-[10px] font-semibold text-[#22181C]">
                              <span>Page {thumb.pageNumber}</span>
                              {isSelected && <Check className="h-3 w-3 text-[#C83E6B]" />}
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div>
                        {pdfThumbs.length < pdfSession.numPages && (
                          <button
                            type="button"
                            disabled={loadingPdfPages || uploadingPdf}
                            onClick={() => void loadPdfThumbnailBatch(pdfSession, pdfThumbs.length + 1)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFD2C8] bg-white px-3 py-1.5 text-[11px] font-semibold text-[#22181C] hover:bg-[#FAF6F2] disabled:opacity-50"
                          >
                            {loadingPdfPages && <Loader2 className="h-3 w-3 animate-spin" />}
                            Load More Pages ({pdfThumbs.length}/{pdfSession.numPages})
                          </button>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={selectedPdfPages.length === 0 || uploadingPdf}
                        onClick={() => void importPdfPages(pdfSession, selectedPdfPages)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#C83E6B] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#B0305B] disabled:opacity-50"
                      >
                        {uploadingPdf && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        {uploadingPdf
                          ? 'Rendering High-Res Pages...'
                          : `Import ${selectedPdfPages.length} Selected ${
                              selectedPdfPages.length === 1 ? 'Page' : 'Pages'
                            }`}
                      </button>
                    </div>
                  </div>
                )}

                {form.images.length > 0 && (
                  <div className="mt-3 max-h-72 overflow-y-auto pr-1 grid grid-cols-4 gap-2.5 sm:grid-cols-6">
                    {form.images.map((img, idx) => (
                      <div key={`${img}-${idx}`} className="group relative aspect-square rounded-lg border border-[#EAE0D8] overflow-hidden bg-[#FAF6F2]">
                        <img src={img} alt={`Preview ${idx + 1}`} referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                        <span className="absolute left-1 top-1 rounded bg-black/65 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-white">
                          #{idx + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setForm((prev) => ({
                              ...prev,
                              images: prev.images.filter((_, i) => i !== idx),
                            }))
                          }
                          aria-label={`Remove image ${idx + 1}`}
                          className="absolute right-1 top-1 rounded-full bg-black/65 p-1 text-white opacity-90 hover:bg-[#B91C1C]"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <label className="flex items-center gap-2.5 pt-1 text-xs font-medium text-[#47383D]">
                <input
                  type="checkbox"
                  checked={form.isActive}
                  onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                  className="h-4 w-4 rounded border-[#DFD2C8] text-[#C83E6B] focus:ring-[#C83E6B]"
                />
                Include this PDF product in the fair rotation queue
              </label>

              <div className="flex items-center justify-end gap-3 border-t border-[#EFE6DF] pt-4">
                <button
                  type="button"
                  onClick={closeModal}
                  className="rounded-lg border border-[#DFD2C8] px-4 py-2 text-xs font-semibold text-[#47383D] hover:bg-[#FAF6F2]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-[#C83E6B] px-5 py-2 text-xs font-semibold text-white hover:bg-[#B0305B] disabled:opacity-60"
                >
                  {submitting ? 'Saving...' : editingId ? 'Save Changes' : 'Save Product'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
