import { useEffect, useMemo, useState } from 'react';
import { FolderPlus, RotateCcw, Save, Trash2, X } from 'lucide-react';
import { api } from '../api';
import {
  clampCustomImagePrompt,
  countPromptWords,
  enforceWordLimitWhileTyping,
  MAX_CUSTOM_IMAGE_PROMPT_WORDS,
  UNIVERSAL_PLANNER_IMAGE_PROMPT,
} from '../promptLimits';
import type { CustomImagePromptPreset } from '../types';

interface SavedPromptManagerProps {
  idPrefix: string;
  label: string;
  helperText: string;
  placeholder: string;
  rows?: number;
  value: string;
  savedActiveValue: string;
  savedPrompts: CustomImagePromptPreset[];
  disabled?: boolean;
  saving?: boolean;
  feedback?: string | null;
  onChange: (nextValue: string) => void;
  onSaveActive: () => Promise<void>;
  onRemoveActive: () => Promise<void>;
  onPromptsChanged: () => Promise<void>;
  onError?: (msg: string) => void;
}

export function SavedPromptManager({
  idPrefix,
  label,
  helperText,
  placeholder,
  rows = 5,
  value,
  savedActiveValue,
  savedPrompts,
  disabled = false,
  saving = false,
  feedback = null,
  onChange,
  onSaveActive,
  onRemoveActive,
  onPromptsChanged,
  onError,
}: SavedPromptManagerProps) {
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newText, setNewText] = useState('');
  const [presetBusy, setPresetBusy] = useState(false);
  const [localMsg, setLocalMsg] = useState<string | null>(null);

  const matchedPreset = useMemo(
    () => savedPrompts.find((p) => p.promptText.trim() === value.trim()) ?? null,
    [savedPrompts, value]
  );

  useEffect(() => {
    if (matchedPreset) {
      setSelectedPresetId(String(matchedPreset.id));
    } else if (selectedPresetId && !savedPrompts.some((p) => String(p.id) === selectedPresetId)) {
      setSelectedPresetId('');
    }
  }, [matchedPreset, savedPrompts, selectedPresetId]);

  const selectedPreset = useMemo(
    () => savedPrompts.find((p) => String(p.id) === selectedPresetId) ?? null,
    [savedPrompts, selectedPresetId]
  );

  const flashMsg = (msg: string, ms = 3000) => {
    setLocalMsg(msg);
    setTimeout(() => setLocalMsg(null), ms);
  };

  const handlePickPreset = (idStr: string) => {
    setSelectedPresetId(idStr);
    if (!idStr) return;
    const found = savedPrompts.find((p) => String(p.id) === idStr);
    if (found) {
      onChange(found.promptText);
      flashMsg(`Loaded "${found.name}" — click Save to keep active.`);
    }
  };

  const handleLoadUniversal = () => {
    onChange(UNIVERSAL_PLANNER_IMAGE_PROMPT);
    flashMsg('Universal prompt loaded — click Save to keep active.');
  };

  const handleCreatePreset = async () => {
    const cleanName = newName.trim();
    const cleanText = clampCustomImagePrompt(newText);
    if (!cleanName || !cleanText) {
      onError?.('Please enter both a prompt name and prompt text.');
      return;
    }
    setPresetBusy(true);
    try {
      const { prompt } = await api.createPrompt({ name: cleanName, promptText: cleanText });
      await onPromptsChanged();
      setSelectedPresetId(String(prompt.id));
      onChange(prompt.promptText);
      setNewName('');
      setNewText('');
      setShowAddForm(false);
      flashMsg(`Added "${prompt.name}" — click Save to apply.`);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'Unable to add prompt.');
    } finally {
      setPresetBusy(false);
    }
  };

  const handleUpdatePreset = async () => {
    if (!selectedPreset) return;
    const cleanText = clampCustomImagePrompt(value);
    if (!cleanText) {
      onError?.('Prompt text cannot be empty.');
      return;
    }
    setPresetBusy(true);
    try {
      const { prompt } = await api.updatePrompt(selectedPreset.id, { promptText: cleanText });
      await onPromptsChanged();
      flashMsg(`Updated saved prompt "${prompt.name}".`);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'Unable to update saved prompt.');
    } finally {
      setPresetBusy(false);
    }
  };

  const handleDeletePreset = async () => {
    if (!selectedPreset) return;
    setPresetBusy(true);
    try {
      const deletedName = selectedPreset.name;
      const deletedText = selectedPreset.promptText.trim();
      await api.deletePrompt(selectedPreset.id);
      setSelectedPresetId('');
      if (value.trim() === deletedText) {
        onChange('');
      }
      await onPromptsChanged();
      flashMsg(`Deleted "${deletedName}".`);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'Unable to delete saved prompt.');
    } finally {
      setPresetBusy(false);
    }
  };

  const isBusy = disabled || saving || presetBusy;
  const activeFeedback = feedback || localMsg;
  const isModifiedFromActive = value.trim() !== savedActiveValue.trim();
  const isSelectedPresetModified =
    Boolean(selectedPreset) && Boolean(value.trim()) && value.trim() !== selectedPreset!.promptText.trim();

  return (
    <div className="rounded-xl border border-[#EAE0D8] bg-[#FCF9F6] p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={`${idPrefix}-textarea`} className="block text-xs font-semibold text-[#22181C]">
              {label}
            </label>
            <span className="text-[10px] font-medium text-[#7D6A72]">
              {countPromptWords(value)} / {MAX_CUSTOM_IMAGE_PROMPT_WORDS.toLocaleString()} words
            </span>
            {isModifiedFromActive && (
              <span className="text-[10px] font-semibold text-[#B45309]">Modified (click Save to keep)</span>
            )}
          </div>
          <p className="text-[11px] text-[#6B5860]">{helperText}</p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {activeFeedback && <span className="text-[11px] font-semibold text-[#15803D]">{activeFeedback}</span>}
          <button
            type="button"
            onClick={() => setShowAddForm((prev) => !prev)}
            disabled={isBusy}
            className="inline-flex items-center gap-1 rounded-lg border border-[#DEC8D0] bg-[#FDF2F6] px-2.5 py-1 text-[11px] font-semibold text-[#9D174D] hover:bg-[#FCE4ED] disabled:opacity-45"
          >
            <FolderPlus className="h-3 w-3" />
            {showAddForm ? 'Close Add' : 'Add Other Prompt'}
          </button>
          {value.trim() !== UNIVERSAL_PLANNER_IMAGE_PROMPT.trim() && (
            <button
              type="button"
              onClick={handleLoadUniversal}
              disabled={isBusy}
              className="inline-flex items-center gap-1 rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#22181C] hover:bg-[#FAF6F2] disabled:opacity-45"
            >
              <RotateCcw className="h-3 w-3 text-[#C83E6B]" />
              Load Universal
            </button>
          )}
          <button
            type="button"
            onClick={onSaveActive}
            disabled={isBusy || !value.trim()}
            className="inline-flex items-center gap-1 rounded-lg border border-[#DFD2C8] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#22181C] hover:bg-[#FAF6F2] disabled:opacity-45"
          >
            <Save className="h-3 w-3 text-[#C83E6B]" />
            Save
          </button>
          {(value.trim() || savedActiveValue.trim()) && (
            <button
              type="button"
              onClick={onRemoveActive}
              disabled={isBusy}
              className="inline-flex items-center gap-1 rounded-lg border border-[#F3D0DC] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#B91C1C] hover:bg-[#FDF2F6] disabled:opacity-45"
            >
              <Trash2 className="h-3 w-3" />
              Remove
            </button>
          )}
        </div>
      </div>

      {/* Saved Prompts Library Selector */}
      {savedPrompts.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#EAE0D8] bg-white px-2.5 py-2">
          <label htmlFor={`${idPrefix}-preset-select`} className="text-[11px] font-semibold text-[#57454C] shrink-0">
            Saved Prompts:
          </label>
          <select
            id={`${idPrefix}-preset-select`}
            value={selectedPresetId}
            onChange={(e) => handlePickPreset(e.target.value)}
            disabled={isBusy}
            className="min-w-[180px] flex-1 rounded-md border border-[#DFD2C8] bg-[#FCF9F6] px-2.5 py-1 text-[11px] text-[#22181C] focus:border-[#C83E6B] focus:outline-none disabled:opacity-60"
          >
            <option value="">Choose a saved prompt...</option>
            {savedPrompts.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.name} ({countPromptWords(p.promptText)} words)
              </option>
            ))}
          </select>
          {isSelectedPresetModified && (
            <button
              type="button"
              onClick={handleUpdatePreset}
              disabled={isBusy}
              className="inline-flex items-center gap-1 rounded-md border border-[#DFD2C8] bg-[#FAF6F2] px-2 py-1 text-[11px] font-semibold text-[#22181C] hover:bg-[#F2EAE2] disabled:opacity-45"
            >
              <Save className="h-3 w-3 text-[#C83E6B]" />
              Update Saved
            </button>
          )}
          {selectedPreset && (
            <button
              type="button"
              onClick={handleDeletePreset}
              disabled={isBusy}
              title={`Delete "${selectedPreset.name}" from saved prompts`}
              className="inline-flex items-center gap-1 rounded-md border border-[#F3D0DC] bg-white px-2 py-1 text-[11px] font-semibold text-[#B91C1C] hover:bg-[#FDF2F6] disabled:opacity-45"
            >
              <Trash2 className="h-3 w-3" />
              Delete Saved
            </button>
          )}
        </div>
      )}

      {/* Add Other Prompt Inline Panel */}
      {showAddForm && (
        <div className="rounded-lg border border-[#E6C5D1] bg-white p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#22181C]">Add New Saved Prompt</span>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="rounded p-1 text-[#6B5860] hover:bg-[#FAF6F2]"
              aria-label="Close add prompt form"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="space-y-1">
            <label htmlFor={`${idPrefix}-new-name`} className="block text-[11px] font-semibold text-[#57454C]">
              Prompt Name
            </label>
            <input
              id={`${idPrefix}-new-name`}
              type="text"
              maxLength={80}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              disabled={presetBusy}
              placeholder="e.g., Boho Linen Morning Desk or Etsy Minimalist Flatlay"
              className="w-full rounded-md border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-1.5 text-xs text-[#22181C] placeholder:text-[#9A8890] focus:border-[#C83E6B] focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={`${idPrefix}-new-text`} className="block text-[11px] font-semibold text-[#57454C]">
                Prompt Text
              </label>
              <span className="text-[10px] text-[#7D6A72]">
                {countPromptWords(newText)} / {MAX_CUSTOM_IMAGE_PROMPT_WORDS.toLocaleString()} words
              </span>
            </div>
            <textarea
              id={`${idPrefix}-new-text`}
              rows={4}
              value={newText}
              onChange={(e) => setNewText(enforceWordLimitWhileTyping(e.target.value))}
              disabled={presetBusy}
              placeholder="Write your custom AI image generation prompt (up to 1,000 words)..."
              className="w-full rounded-md border border-[#DFD2C8] bg-[#FCF9F6] px-3 py-2 text-xs leading-relaxed text-[#22181C] placeholder:text-[#9A8890] focus:border-[#C83E6B] focus:outline-none"
            />
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              disabled={presetBusy}
              className="rounded-md border border-[#DFD2C8] px-3 py-1.5 text-[11px] font-semibold text-[#57454C] hover:bg-[#FAF6F2]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleCreatePreset}
              disabled={presetBusy || !newName.trim() || !newText.trim()}
              className="inline-flex items-center gap-1 rounded-md bg-[#C83E6B] px-3.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#B0305B] disabled:opacity-45"
            >
              <Save className="h-3 w-3" />
              {presetBusy ? 'Adding...' : 'Save New Prompt'}
            </button>
          </div>
        </div>
      )}

      <textarea
        id={`${idPrefix}-textarea`}
        rows={rows}
        value={value}
        onChange={(e) => onChange(enforceWordLimitWhileTyping(e.target.value))}
        disabled={isBusy}
        placeholder={placeholder}
        className="w-full rounded-lg border border-[#DFD2C8] bg-white px-3 py-2 text-xs leading-relaxed text-[#22181C] placeholder:text-[#9A8890] focus:border-[#C83E6B] focus:outline-none disabled:opacity-60"
      />
    </div>
  );
}
