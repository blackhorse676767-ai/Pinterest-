import { useState, type ChangeEvent, type FormEvent } from 'react';
import { ExternalLink, ImagePlus, Pencil, Plus, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { api } from '../api';
import type { EtsyProduct } from '../types';

interface ProductLibraryViewProps {
  products: EtsyProduct[];
  onRefresh: () => Promise<void>;
  onGenerateForProduct: (productId: number) => void;
}

interface ProductFormState {
  name: string;
  etsyUrl: string;
  description: string;
  targetAudience: string;
  keywordsText: string;
  images: string[];
  imageUrlInput: string;
  isActive: boolean;
}

const emptyForm: ProductFormState = {
  name: '',
  etsyUrl: '',
  description: '',
  targetAudience: '',
  keywordsText: '',
  images: [],
  imageUrlInput: '',
  isActive: true,
};

export function ProductLibraryView({ products, onRefresh, onGenerateForProduct }: ProductLibraryViewProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<ProductFormState>(emptyForm);
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const openNewModal = () => {
    setEditingId(null);
    setForm(emptyForm);
    setError(null);
    setModalOpen(true);
  };

  const openEditModal = (product: EtsyProduct) => {
    setEditingId(product.id);
    setForm({
      name: product.name,
      etsyUrl: product.etsyUrl,
      description: product.description,
      targetAudience: product.targetAudience,
      keywordsText: product.keywords.join(', '),
      images: product.images,
      imageUrlInput: '',
      isActive: product.isActive,
    });
    setError(null);
    setModalOpen(true);
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setUploading(true);
    setError(null);
    try {
      const uploadedUrls: string[] = [];
      for (const file of Array.from(files).slice(0, 4)) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error('Failed to read image file.'));
          reader.readAsDataURL(file);
        });
        const { url } = await api.uploadProductImage(dataUrl);
        uploadedUrls.push(url);
      }
      setForm((prev) => ({
        ...prev,
        images: [...prev.images, ...uploadedUrls].slice(0, 6),
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Image upload failed.');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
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
      images: [...prev.images, trimmed].slice(0, 6),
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
        images: form.images,
        isActive: form.isActive,
      };

      if (editingId) {
        await api.updateProduct(editingId, payload);
      } else {
        await api.createProduct(payload);
      }

      await onRefresh();
      setModalOpen(false);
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
            Add your digital PDF listings with their product URL, target audience, keywords, and mockup images to power 1000×1500 pin design and fair rotation.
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
                  {product.images[0] ? (
                    <img
                      src={product.images[0]}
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
                    <span>{product.images.length} images</span>
                  </div>

                  <p className="text-xs leading-relaxed text-[#57454C] line-clamp-3">{product.description}</p>

                  <div className="text-xs text-[#6B5860]">
                    <span className="font-medium text-[#22181C]">Audience:</span> {product.targetAudience}
                  </div>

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
                onClick={() => setModalOpen(false)}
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
                <label className="block text-xs font-semibold text-[#22181C]">Product Mockup Images (up to 6)</label>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[#DFD2C8] bg-[#FAF6F2] px-3.5 py-2 text-xs font-semibold text-[#22181C] hover:bg-[#F2EAE2]">
                    <Upload className="h-3.5 w-3.5 text-[#C83E6B]" />
                    {uploading ? 'Uploading...' : 'Upload Image Files'}
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={handleFileUpload}
                      disabled={uploading}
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

                {form.images.length > 0 && (
                  <div className="mt-3 grid grid-cols-3 gap-2.5 sm:grid-cols-6">
                    {form.images.map((img, idx) => (
                      <div key={`${img}-${idx}`} className="group relative aspect-square rounded-lg border border-[#EAE0D8] overflow-hidden bg-[#FAF6F2]">
                        <img src={img} alt={`Preview ${idx + 1}`} referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                        <button
                          type="button"
                          onClick={() =>
                            setForm((prev) => ({
                              ...prev,
                              images: prev.images.filter((_, i) => i !== idx),
                            }))
                          }
                          aria-label="Remove image"
                          className="absolute right-1 top-1 rounded-full bg-black/65 p-1 text-white opacity-90 hover:bg-black"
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
                  onClick={() => setModalOpen(false)}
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
