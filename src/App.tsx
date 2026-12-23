import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  BookOpen,
  CalendarClock,
  CheckCircle2,
  History,
  Image as ImageIcon,
  LayoutDashboard,
  Link2,
  Lock,
  LogOut,
  Menu,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { api, setActiveAccountId as setApiActiveAccountId, setOnUnauthorized } from './api';
import { AccountSwitcher } from './components/AccountSwitcher';
import { AutomationSettingsView } from './components/AutomationSettingsView';
import { DashboardView } from './components/DashboardView';
import { DesignGalleryView } from './components/DesignGalleryView';
import { HistoryView } from './components/HistoryView';
import { PinGeneratorView } from './components/PinGeneratorView';
import { PinterestConnectionView } from './components/PinterestConnectionView';
import { ProductLibraryView } from './components/ProductLibraryView';
import type {
  AuthStatus,
  AutomationSettings,
  DashboardSummary,
  EtsyProduct,
  GeneratedPin,
  HistoryEntry,
  PinterestStatus,
  PinterestWorkspaceAccount,
} from './types';

const ACTIVE_ACCOUNT_STORAGE_KEY = 'bloomcraft_active_account_id';

function readStoredAccountId(): string {
  try {
    const val = window.localStorage.getItem(ACTIVE_ACCOUNT_STORAGE_KEY);
    return val && val.trim() ? val.trim() : 'default';
  } catch {
    return 'default';
  }
}

function writeStoredAccountId(id: string): void {
  try {
    window.localStorage.setItem(ACTIVE_ACCOUNT_STORAGE_KEY, id);
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

type TabId = 'dashboard' | 'products' | 'generator' | 'gallery' | 'automation' | 'pinterest' | 'history';

const NAV_ITEMS: { id: TabId; label: string; icon: typeof LayoutDashboard }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'products', label: 'Product Library', icon: BookOpen },
  { id: 'generator', label: 'AI Pin Generator', icon: Sparkles },
  { id: 'gallery', label: 'Design Gallery', icon: ImageIcon },
  { id: 'automation', label: 'Daily Schedule', icon: CalendarClock },
  { id: 'pinterest', label: 'Pinterest Connection', icon: Link2 },
  { id: 'history', label: 'History', icon: History },
];

export default function App() {
  const [authChecking, setAuthChecking] = useState(true);
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<TabId>(() => {
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('pinterest') === 'connected') {
      return 'pinterest';
    }
    return 'dashboard';
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loading, setLoading] = useState(true);

  const [accounts, setAccounts] = useState<PinterestWorkspaceAccount[]>([]);
  const [activeAccountId, setActiveAccountId] = useState<string>(() => {
    const stored = typeof window !== 'undefined' ? readStoredAccountId() : 'default';
    setApiActiveAccountId(stored);
    return stored;
  });

  const [dashboard, setDashboard] = useState<DashboardSummary | null>(null);
  const [products, setProducts] = useState<EtsyProduct[]>([]);
  const [rotationQueue, setRotationQueue] = useState<EtsyProduct[]>([]);
  const [pins, setPins] = useState<GeneratedPin[]>([]);
  const [automation, setAutomation] = useState<AutomationSettings | null>(null);
  const [pinterest, setPinterest] = useState<PinterestStatus | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [preselectedProductId, setPreselectedProductId] = useState<number | null>(null);

  const fetchWorkspaceData = useCallback(async (includeBoards: boolean) => {
    const [dashRes, prodRes, pinsRes, autoRes, pinStatusRes, histRes] = await Promise.all([
      api.getDashboard(),
      api.getProducts(),
      api.getPins('all'),
      api.getAutomation(),
      api.getPinterestStatus(includeBoards),
      api.getHistory(120),
    ]);
    setDashboard(dashRes);
    setProducts(prodRes.products);
    setRotationQueue(prodRes.rotationQueue);
    setPins(pinsRes.pins);
    setAutomation(autoRes.settings);
    setPinterest(pinStatusRes);
    setHistory(histRes.history);
  }, []);

  const refreshAll = useCallback(
    async (includeBoards = false) => {
      setLoading(true);
      try {
        const accountsRes = await api.getAccounts();
        setAccounts(accountsRes.accounts);

        const currentTarget = activeAccountId;
        const exists = accountsRes.accounts.some((a) => a.id === currentTarget);
        const resolvedId = exists ? currentTarget : 'default';
        setApiActiveAccountId(resolvedId);
        if (!exists) {
          setActiveAccountId('default');
          writeStoredAccountId('default');
        }

        await fetchWorkspaceData(includeBoards);
      } finally {
        setLoading(false);
      }
    },
    [activeAccountId, fetchWorkspaceData]
  );

  const refreshPinterest = useCallback(async (includeBoards = true) => {
    const [status, dash, accountsRes] = await Promise.all([
      api.getPinterestStatus(includeBoards),
      api.getDashboard(),
      api.getAccounts(),
    ]);
    setPinterest(status);
    setDashboard(dash);
    setAccounts(accountsRes.accounts);
  }, []);

  useEffect(() => {
    setOnUnauthorized(() => {
      setAuthStatus((prev) => ({
        authenticated: false,
        configured: prev?.configured ?? true,
        source: prev?.source === 'env' ? 'env' : 'claimed',
      }));
    });
    return () => setOnUnauthorized(null);
  }, []);

  useEffect(() => {
    let active = true;
    api
      .authStatus()
      .then((status) => {
        if (!active) return;
        setAuthStatus(status);
        setAuthChecking(false);
      })
      .catch(() => {
        if (!active) return;
        setAuthStatus({ authenticated: false, configured: true, source: 'claimed' });
        setAuthChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (authStatus?.authenticated) {
      refreshAll(true).catch(() => {
        // 401 handler resets auth state cleanly if token expired
      });
    }
  }, [authStatus?.authenticated, refreshAll]);

  const handleAuthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError(null);

    if (authStatus?.source === 'unclaimed') {
      if (passwordInput.length < 8) {
        setAuthError('Please choose an owner password of at least 8 characters.');
        return;
      }
      if (passwordInput !== confirmPasswordInput) {
        setAuthError('Passwords do not match.');
        return;
      }
      setAuthSubmitting(true);
      try {
        await api.claimPassword(passwordInput);
        setPasswordInput('');
        setConfirmPasswordInput('');
        setAuthStatus({ authenticated: true, configured: true, source: 'claimed' });
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Unable to save owner password.');
      } finally {
        setAuthSubmitting(false);
      }
      return;
    }

    if (!passwordInput) {
      setAuthError('Please enter your owner password.');
      return;
    }

    setAuthSubmitting(true);
    try {
      await api.login(passwordInput);
      setPasswordInput('');
      setAuthStatus((prev) => ({
        authenticated: true,
        configured: true,
        source: prev?.source ?? 'claimed',
      }));
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Invalid owner password.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = async () => {
    await api.logout();
    setAccounts([]);
    setDashboard(null);
    setProducts([]);
    setRotationQueue([]);
    setPins([]);
    setAutomation(null);
    setPinterest(null);
    setHistory([]);
    setAuthStatus((prev) => ({
      authenticated: false,
      configured: true,
      source: prev?.source ?? 'claimed',
    }));
  };

  const handleSelectAccount = useCallback(
    async (id: string) => {
      setApiActiveAccountId(id);
      setActiveAccountId(id);
      writeStoredAccountId(id);
      setPreselectedProductId(null);
      setMobileMenuOpen(false);
      setLoading(true);
      try {
        await fetchWorkspaceData(true);
        const accountsRes = await api.getAccounts();
        setAccounts(accountsRes.accounts);
      } finally {
        setLoading(false);
      }
    },
    [fetchWorkspaceData]
  );

  const handleCreateAccount = useCallback(
    async (name: string) => {
      const res = await api.createAccount(name);
      setAccounts(res.accounts);
      setApiActiveAccountId(res.account.id);
      setActiveAccountId(res.account.id);
      writeStoredAccountId(res.account.id);
      setPreselectedProductId(null);
      setMobileMenuOpen(false);
      setLoading(true);
      try {
        await fetchWorkspaceData(true);
      } finally {
        setLoading(false);
      }
    },
    [fetchWorkspaceData]
  );

  const handleRenameAccount = useCallback(async (id: string, name: string) => {
    const res = await api.renameAccount(id, name);
    setAccounts(res.accounts);
  }, []);

  const handleDeleteAccount = useCallback(
    async (id: string) => {
      const res = await api.deleteAccount(id);
      setAccounts(res.accounts);
      if (id === activeAccountId) {
        setApiActiveAccountId('default');
        setActiveAccountId('default');
        writeStoredAccountId('default');
        setPreselectedProductId(null);
        setLoading(true);
        try {
          await fetchWorkspaceData(true);
        } finally {
          setLoading(false);
        }
      }
    },
    [activeAccountId, fetchWorkspaceData]
  );

  const handleOAuthSuccessAccount = useCallback(
    async (accountId: string) => {
      if (accountId && accountId !== activeAccountId) {
        await handleSelectAccount(accountId);
        return;
      }
      await refreshPinterest(true);
    },
    [activeAccountId, handleSelectAccount, refreshPinterest]
  );

  const handleNavigate = (tab: TabId) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
  };

  const handleGenerateForProduct = (productId: number) => {
    setPreselectedProductId(productId);
    setActiveTab('generator');
  };

  if (authChecking) {
    return (
      <div className="min-h-screen bg-[#FAF6F2] text-[#22181C] flex items-center justify-center p-6">
        <div className="rounded-xl border border-[#EAE0D8] bg-white px-6 py-5 text-sm font-medium text-[#6B5860]">
          Loading BloomCraft Studio...
        </div>
      </div>
    );
  }

  if (!authStatus?.authenticated) {
    const isClaimMode = authStatus?.source === 'unclaimed';

    return (
      <div className="min-h-screen bg-[#FAF6F2] text-[#22181C] flex flex-col justify-between">
        <header className="border-b border-[#EAE0D8] bg-white">
          <div className="mx-auto flex h-16 max-w-5xl items-center justify-between px-4 sm:px-8">
            <div className="flex items-center gap-3">
              <img
                src="/src/assets/images/bloomcraft_app_logo_1796805695103.jpg"
                alt="BloomCraft Studio"
                referrerPolicy="no-referrer"
                className="h-9 w-9 rounded-lg border border-[#EAE0D8] object-cover shrink-0"
              />
              <span className="font-display text-lg font-bold tracking-tight text-[#22181C]">
                BloomCraft Studio
              </span>
            </div>
            <div className="flex items-center gap-5 text-xs font-medium text-[#6B5860]">
              <a href="/privacy" className="hover:text-[#C83E6B] transition-colors">
                Privacy Policy
              </a>
              <a href="/terms" className="hover:text-[#C83E6B] transition-colors">
                Terms of Service
              </a>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-8 sm:py-14">
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 items-center">
            <section className="lg:col-span-7 space-y-6">
              <div className="space-y-3">
                <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#9D174D]">
                  <ShieldCheck className="h-4 w-4 text-[#C83E6B]" />
                  Creator-Led Pin &amp; Catalog Workspace
                </div>
                <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#22181C] leading-tight">
                  Design, review, and publish pins for your digital PDFs.
                </h1>
                <p className="text-sm sm:text-base leading-relaxed text-[#57454C]">
                  BloomCraft Studio helps digital printable and planner creators organize their product catalog,
                  create 1000×1500 vertical pin graphics with descriptive titles and tags, review every creative before
                  it goes live, and publish to their own Pinterest boards via official OAuth 2.0.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 pt-2">
                <div className="rounded-xl border border-[#EAE0D8] bg-white p-4">
                  <div className="text-xs font-semibold text-[#22181C]">Catalog Rotation</div>
                  <p className="mt-1 text-xs leading-relaxed text-[#6B5860]">
                    Fair queue ensures every PDF listing in your shop receives balanced promotion.
                  </p>
                </div>
                <div className="rounded-xl border border-[#EAE0D8] bg-white p-4">
                  <div className="text-xs font-semibold text-[#22181C]">Creator Review</div>
                  <p className="mt-1 text-xs leading-relaxed text-[#6B5860]">
                    Edit titles, descriptions, and visuals in the Design Gallery before publishing.
                  </p>
                </div>
                <div className="rounded-xl border border-[#EAE0D8] bg-white p-4">
                  <div className="text-xs font-semibold text-[#22181C]">Official OAuth 2.0</div>
                  <p className="mt-1 text-xs leading-relaxed text-[#6B5860]">
                    Tokens stay strictly on the backend server under owner-only access control.
                  </p>
                </div>
              </div>
            </section>

            <section className="lg:col-span-5 rounded-2xl border border-[#EAE0D8] bg-white p-6 sm:p-8 shadow-xs">
              <div className="flex items-center gap-2.5 text-[#22181C]">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#FDF1F5] text-[#C83E6B]">
                  <Lock className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="font-display text-lg font-semibold text-[#22181C]">
                    {isClaimMode ? 'Claim Studio Owner Access' : 'Owner Sign-In'}
                  </h2>
                  <p className="text-xs text-[#6B5860]">
                    {isClaimMode
                      ? 'Set a private owner password to lock your workspace.'
                      : 'Sign in to manage products, pins, and Pinterest publishing.'}
                  </p>
                </div>
              </div>

              {isClaimMode && (
                <div className="mt-4 rounded-xl border border-[#F3D0DC] bg-[#FDF6F8] p-3.5 text-xs leading-relaxed text-[#7F1D47]">
                  <div className="font-semibold flex items-center gap-1.5">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#C83E6B] shrink-0" />
                    First-time workspace setup
                  </div>
                  <p className="mt-1">
                    Once claimed, only you can access your product library, generated pin files, or connected Pinterest
                    boards.
                  </p>
                </div>
              )}

              {authError && (
                <div className="mt-4 rounded-xl border border-[#F5C2D1] bg-[#FDF2F5] px-4 py-3 text-xs font-medium text-[#9D174D]">
                  {authError}
                </div>
              )}

              <form onSubmit={handleAuthSubmit} className="mt-5 space-y-4">
                <div>
                  <label htmlFor="owner-password" className="block text-xs font-semibold text-[#22181C]">
                    {isClaimMode ? 'Create Owner Password (min 8 characters)' : 'Owner Password'}
                  </label>
                  <input
                    id="owner-password"
                    type="password"
                    autoComplete={isClaimMode ? 'new-password' : 'current-password'}
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder={isClaimMode ? 'Choose a strong password' : 'Enter your studio password'}
                    className="mt-1.5 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3.5 py-2.5 text-sm text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                  />
                </div>

                {isClaimMode && (
                  <div>
                    <label htmlFor="confirm-owner-password" className="block text-xs font-semibold text-[#22181C]">
                      Confirm Owner Password
                    </label>
                    <input
                      id="confirm-owner-password"
                      type="password"
                      autoComplete="new-password"
                      value={confirmPasswordInput}
                      onChange={(e) => setConfirmPasswordInput(e.target.value)}
                      placeholder="Re-enter your password"
                      className="mt-1.5 w-full rounded-lg border border-[#DFD2C8] bg-[#FCF9F6] px-3.5 py-2.5 text-sm text-[#22181C] focus:border-[#C83E6B] focus:bg-white focus:outline-none"
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="w-full rounded-lg bg-[#C83E6B] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#B0305B] disabled:opacity-50"
                >
                  {authSubmitting
                    ? 'Verifying...'
                    : isClaimMode
                    ? 'Lock Workspace & Sign In'
                    : 'Sign In to Studio'}
                </button>
              </form>
            </section>
          </div>
        </main>

        <footer className="border-t border-[#EAE0D8] bg-white py-5">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-4 sm:px-8 text-xs text-[#6B5860]">
            <span>BloomCraft Studio — Independent creative studio for digital PDF creators.</span>
            <div className="flex flex-wrap items-center gap-5">
              <a href="/privacy" className="font-medium text-[#C83E6B] hover:underline">
                Privacy Policy
              </a>
              <a href="/terms" className="font-medium text-[#C83E6B] hover:underline">
                Terms of Service
              </a>
              <a href="mailto:blackhorse676767@gmail.com" className="hover:text-[#22181C]">
                blackhorse676767@gmail.com
              </a>
            </div>
          </div>
        </footer>
      </div>
    );
  }

  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab)!;
  const activeAccount = accounts.find((a) => a.id === activeAccountId) || accounts[0] || null;

  return (
    <div className="min-h-screen bg-[#FAF6F2] text-[#22181C] flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 border-r border-[#EAE0D8] bg-white">
        <div className="flex h-16 items-center gap-3 px-5 border-b border-[#EFE6DF]">
          <img
            src="/src/assets/images/bloomcraft_app_logo_1796805695103.jpg"
            alt="BloomCraft Studio"
            referrerPolicy="no-referrer"
            className="h-8 w-8 rounded-lg border border-[#EAE0D8] object-cover shrink-0"
          />
          <span className="font-display text-base font-bold tracking-tight text-[#22181C] whitespace-nowrap truncate">
            BloomCraft Studio
          </span>
        </div>

        <AccountSwitcher
          accounts={accounts}
          activeAccountId={activeAccountId}
          onSelectAccount={(id) => {
            void handleSelectAccount(id);
          }}
          onCreateAccount={handleCreateAccount}
          onRenameAccount={handleRenameAccount}
          onDeleteAccount={handleDeleteAccount}
        />

        <nav className="flex-1 space-y-1 px-3 py-4 overflow-y-auto" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavigate(item.id)}
                className={`flex w-full items-center gap-3 rounded-lg px-3.5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-[#FDF1F5] text-[#B0305B] font-semibold'
                    : 'text-[#57454C] hover:bg-[#FAF6F2] hover:text-[#22181C]'
                }`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${isActive ? 'text-[#C83E6B]' : 'text-[#8C7A80]'}`} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[#EFE6DF] px-5 py-4 space-y-3 text-xs text-[#6B5860]">
          <div>
            <div className="font-medium text-[#22181C]">
              {pinterest?.connected ? `Connected · @${pinterest.username || 'Pinterest'}` : 'Pinterest Disconnected'}
            </div>
            <div className="mt-0.5 truncate">
              {pinterest?.selectedBoardName ? `Board: ${pinterest.selectedBoardName}` : 'No board selected'}
            </div>
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-[#F4ECE6]">
            <div className="flex items-center gap-3">
              <a href="/privacy" className="hover:text-[#C83E6B]">
                Privacy
              </a>
              <a href="/terms" className="hover:text-[#C83E6B]">
                Terms
              </a>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1 font-medium text-[#57454C] hover:text-[#C83E6B]"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Slide-Out Navigation */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="fixed inset-0 bg-black/35" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative z-10 flex h-full w-72 flex-col bg-white border-r border-[#EAE0D8]">
            <div className="flex h-16 items-center justify-between px-5 border-b border-[#EFE6DF]">
              <div className="flex items-center gap-2.5 min-w-0">
                <img
                  src="/src/assets/images/bloomcraft_app_logo_1796805695103.jpg"
                  alt="BloomCraft Studio"
                  referrerPolicy="no-referrer"
                  className="h-7 w-7 rounded-lg border border-[#EAE0D8] object-cover shrink-0"
                />
                <span className="font-display text-base font-bold text-[#22181C] truncate">BloomCraft Studio</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation"
                className="rounded-lg p-1.5 text-[#6B5860]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <AccountSwitcher
              accounts={accounts}
              activeAccountId={activeAccountId}
              onSelectAccount={(id) => {
                void handleSelectAccount(id);
              }}
              onCreateAccount={handleCreateAccount}
              onRenameAccount={handleRenameAccount}
              onDeleteAccount={handleDeleteAccount}
              compact
            />
            <nav className="flex-1 space-y-1 p-3 overflow-y-auto">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavigate(item.id)}
                    className={`flex w-full items-center gap-3 rounded-lg px-3.5 py-2.5 text-sm font-medium ${
                      isActive ? 'bg-[#FDF1F5] text-[#B0305B] font-semibold' : 'text-[#57454C]'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="border-t border-[#EFE6DF] px-4 py-3 flex items-center justify-between text-xs text-[#6B5860]">
              <div className="flex items-center gap-3">
                <a href="/privacy" className="hover:text-[#C83E6B]">
                  Privacy
                </a>
                <a href="/terms" className="hover:text-[#C83E6B]">
                  Terms
                </a>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1 font-medium text-[#57454C] hover:text-[#C83E6B]"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign Out
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-[#EAE0D8] bg-white/95 backdrop-blur-xs px-4 sm:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="rounded-lg p-2 text-[#57454C] hover:bg-[#FAF6F2] lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="font-display text-xl font-semibold text-[#22181C] truncate">
              {activeNav.label}
            </h1>
          </div>

          <button
            type="button"
            onClick={() => handleNavigate('generator')}
            className="inline-flex items-center gap-2 rounded-lg bg-[#C83E6B] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#B0305B] whitespace-nowrap shrink-0"
          >
            <Sparkles className="h-3.5 w-3.5" />
            New Pin Batch
          </button>
        </header>

        <main className="flex-1 mx-auto w-full max-w-6xl px-4 py-6 sm:px-8 sm:py-8">
          {activeTab === 'dashboard' && (
            <DashboardView
              summary={dashboard}
              loading={loading}
              timeZone={automation?.timezoneLabel}
              onNavigate={handleNavigate}
            />
          )}

          {activeTab === 'products' && (
            <ProductLibraryView
              products={products}
              boards={pinterest?.boards ?? []}
              onRefresh={() => refreshAll(false)}
              onGenerateForProduct={handleGenerateForProduct}
            />
          )}

          {activeTab === 'generator' && (
            <PinGeneratorView
              products={products}
              rotationQueue={rotationQueue}
              preselectedProductId={preselectedProductId}
              cloudflareConfigured={Boolean(automation?.cloudflareConfigured)}
              pollinationsConfigured={Boolean(automation?.pollinationsConfigured)}
              preferredImageMode={automation?.preferredImageMode}
              preferredCloudflareModel={automation?.cloudflareModel ?? ''}
              preferredPollinationsModel={automation?.pollinationsModel ?? ''}
              pinterestConnected={Boolean(pinterest?.connected)}
              defaultBoardName={pinterest?.selectedBoardName ?? null}
              autoPublishDefault={false}
              savedCustomImagePrompt={automation?.generatorCustomImagePrompt ?? ''}
              onClearPreselect={() => setPreselectedProductId(null)}
              onGenerated={() => refreshAll(false)}
              onOpenGallery={() => handleNavigate('gallery')}
            />
          )}

          {activeTab === 'gallery' && (
            <DesignGalleryView
              pins={pins}
              products={products}
              boards={pinterest?.boards ?? []}
              pinterestConnected={Boolean(pinterest?.connected)}
              defaultBoardId={pinterest?.selectedBoardId ?? null}
              defaultBoardName={pinterest?.selectedBoardName ?? null}
              defaultCloudflareModel={automation?.cloudflareModel ?? ''}
              defaultPollinationsModel={automation?.pollinationsModel ?? ''}
              onRefresh={() => refreshAll(false)}
              onGoToPinterest={() => handleNavigate('pinterest')}
            />
          )}

          {activeTab === 'automation' && (
            <AutomationSettingsView
              settings={automation}
              products={products}
              rotationQueue={rotationQueue}
              pinterestConnected={Boolean(pinterest?.connected)}
              boards={pinterest?.boards ?? []}
              selectedBoardId={pinterest?.selectedBoardId ?? null}
              selectedBoardName={pinterest?.selectedBoardName ?? null}
              onRefresh={() => refreshAll(false)}
              onRefreshPinterest={() => refreshPinterest(true)}
              onOpenProducts={() => handleNavigate('products')}
            />
          )}

          {activeTab === 'pinterest' && (
            <PinterestConnectionView
              status={pinterest}
              activeAccountName={activeAccount?.name}
              onRefresh={refreshPinterest}
              onOAuthSuccessAccount={handleOAuthSuccessAccount}
            />
          )}

          {activeTab === 'history' && <HistoryView history={history} timeZone={automation?.timezoneLabel} />}
        </main>
      </div>
    </div>
  );
}
