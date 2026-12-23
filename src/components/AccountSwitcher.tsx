import { useState, type FormEvent } from 'react';
import { Check, ChevronDown, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { PinterestWorkspaceAccount } from '../types';

interface AccountSwitcherProps {
  accounts: PinterestWorkspaceAccount[];
  activeAccountId: string;
  onSelectAccount: (id: string) => void;
  onCreateAccount: (name: string) => Promise<void>;
  onRenameAccount: (id: string, name: string) => Promise<void>;
  onDeleteAccount: (id: string) => Promise<void>;
  compact?: boolean;
}

export function AccountSwitcher({
  accounts,
  activeAccountId,
  onSelectAccount,
  onCreateAccount,
  onRenameAccount,
  onDeleteAccount,
  compact = false,
}: AccountSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeAccount = accounts.find((a) => a.id === activeAccountId) || accounts[0] || null;

  const resetForms = () => {
    setShowAddForm(false);
    setNewName('');
    setEditingId(null);
    setEditName('');
    setConfirmDeleteId(null);
    setError(null);
  };

  const handleToggleOpen = () => {
    setOpen((prev) => {
      if (prev) resetForms();
      return !prev;
    });
  };

  const handleSelect = (id: string) => {
    if (id !== activeAccountId) {
      onSelectAccount(id);
    }
    resetForms();
    setOpen(false);
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (trimmed.length < 2) {
      setError('Enter a name (at least 2 characters).');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCreateAccount(trimmed);
      resetForms();
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create account.');
    } finally {
      setBusy(false);
    }
  };

  const handleStartRename = (acc: PinterestWorkspaceAccount) => {
    setConfirmDeleteId(null);
    setShowAddForm(false);
    setError(null);
    setEditingId(acc.id);
    setEditName(acc.name);
  };

  const handleSaveRename = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingId) return;
    const trimmed = editName.trim();
    if (trimmed.length < 2) {
      setError('Enter a name (at least 2 characters).');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onRenameAccount(editingId, trimmed);
      setEditingId(null);
      setEditName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to rename account.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await onDeleteAccount(id);
      setConfirmDeleteId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete account.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`border-b border-[#EFE6DF] ${compact ? 'px-3 py-2.5' : 'px-3 py-3'}`}>
      <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8C7A80] px-1 mb-1.5">
        Pinterest Account
      </div>

      <button
        type="button"
        onClick={handleToggleOpen}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 rounded-lg border border-[#EAE0D8] bg-[#FAF6F2] px-2.5 py-2 text-left transition-colors hover:border-[#DFD2C8] hover:bg-[#F5EEE8]"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`h-2 w-2 rounded-full shrink-0 ${
              activeAccount?.pinterestConnected ? 'bg-[#15803D]' : 'bg-[#B8A8AE]'
            }`}
            aria-hidden="true"
          />
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-[#22181C]">
              {activeAccount?.name || 'Main Account'}
            </div>
            <div className="truncate text-[10px] text-[#6B5860]">
              {activeAccount?.pinterestConnected
                ? `@${activeAccount.pinterestUsername || 'connected'}`
                : 'Not connected'}
            </div>
          </div>
        </div>
        <ChevronDown
          className={`h-3.5 w-3.5 text-[#8C7A80] shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div className="mt-2 rounded-lg border border-[#EAE0D8] bg-white p-2 shadow-sm space-y-1.5">
          {error && (
            <div className="rounded-md border border-[#F5C2D1] bg-[#FDF2F5] px-2 py-1.5 text-[11px] font-medium text-[#9D174D]">
              {error}
            </div>
          )}

          <div className="max-h-52 overflow-y-auto space-y-1">
            {accounts.map((acc) => {
              const isSelected = acc.id === activeAccountId;
              const isEditing = editingId === acc.id;
              const isConfirmingDelete = confirmDeleteId === acc.id;

              if (isEditing) {
                return (
                  <form key={acc.id} onSubmit={handleSaveRename} className="rounded-md bg-[#FAF6F2] p-1.5 space-y-1.5">
                    <input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      maxLength={48}
                      autoFocus
                      aria-label="Rename account"
                      className="w-full rounded border border-[#DFD2C8] bg-white px-2 py-1 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(null);
                          setEditName('');
                          setError(null);
                        }}
                        disabled={busy}
                        className="rounded px-2 py-0.5 text-[10px] font-medium text-[#6B5860] hover:bg-white"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={busy}
                        className="rounded bg-[#C83E6B] px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-[#B0305B] disabled:opacity-50"
                      >
                        Save
                      </button>
                    </div>
                  </form>
                );
              }

              if (isConfirmingDelete) {
                return (
                  <div
                    key={acc.id}
                    className="rounded-md border border-[#F5C2D1] bg-[#FDF2F5] p-2 space-y-1.5 text-[11px]"
                  >
                    <div className="font-medium text-[#9D174D]">
                      Delete <span className="font-semibold">{acc.name}</span> and its separate products, pins, and schedule?
                    </div>
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        disabled={busy}
                        className="rounded border border-[#DFD2C8] bg-white px-2 py-0.5 text-[10px] font-medium text-[#57454C] hover:bg-[#FAF6F2]"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => handleConfirmDelete(acc.id)}
                        disabled={busy}
                        className="rounded bg-[#B91C1C] px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-[#991B1B] disabled:opacity-50"
                      >
                        {busy ? 'Deleting...' : 'Delete'}
                      </button>
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={acc.id}
                  className={`group flex items-center justify-between gap-1 rounded-md px-1.5 py-1.5 transition-colors ${
                    isSelected ? 'bg-[#FDF1F5]' : 'hover:bg-[#FAF6F2]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelect(acc.id)}
                    className="flex flex-1 items-center gap-2 min-w-0 text-left"
                  >
                    <span
                      className={`h-2 w-2 rounded-full shrink-0 ${
                        acc.pinterestConnected ? 'bg-[#15803D]' : 'bg-[#B8A8AE]'
                      }`}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <div
                        className={`truncate text-xs ${
                          isSelected ? 'font-semibold text-[#B0305B]' : 'font-medium text-[#22181C]'
                        }`}
                      >
                        {acc.name}
                      </div>
                      <div className="truncate text-[10px] text-[#6B5860]">
                        {acc.pinterestConnected ? `@${acc.pinterestUsername || 'connected'}` : 'Not connected'}
                        {' · '}
                        {acc.productsCount} {acc.productsCount === 1 ? 'item' : 'items'}
                      </div>
                    </div>
                    {isSelected && <Check className="h-3.5 w-3.5 text-[#C83E6B] shrink-0" />}
                  </button>

                  <div className="flex items-center shrink-0">
                    <button
                      type="button"
                      onClick={() => handleStartRename(acc)}
                      title={`Rename ${acc.name}`}
                      aria-label={`Rename ${acc.name}`}
                      className="rounded p-1 text-[#8C7A80] hover:bg-white hover:text-[#22181C]"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    {!acc.isDefault && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(null);
                          setShowAddForm(false);
                          setError(null);
                          setConfirmDeleteId(acc.id);
                        }}
                        title={`Delete ${acc.name}`}
                        aria-label={`Delete ${acc.name}`}
                        className="rounded p-1 text-[#8C7A80] hover:bg-white hover:text-[#B91C1C]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="border-t border-[#EFE6DF] pt-1.5">
            {showAddForm ? (
              <form onSubmit={handleCreate} className="space-y-1.5 p-0.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold text-[#57454C]">New Account Name</span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowAddForm(false);
                      setNewName('');
                      setError(null);
                    }}
                    aria-label="Cancel add account"
                    className="rounded p-0.5 text-[#8C7A80] hover:text-[#22181C]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  maxLength={48}
                  autoFocus
                  placeholder="e.g., Wedding Planners Shop"
                  className="w-full rounded border border-[#DFD2C8] bg-[#FCF9F6] px-2 py-1.5 text-xs text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full rounded-md bg-[#C83E6B] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#B0305B] disabled:opacity-50"
                >
                  {busy ? 'Creating...' : 'Create Account'}
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setEditingId(null);
                  setConfirmDeleteId(null);
                  setError(null);
                  setShowAddForm(true);
                }}
                className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-semibold text-[#C83E6B] hover:bg-[#FDF1F5] transition-colors"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                <span>Add Pinterest Account</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
