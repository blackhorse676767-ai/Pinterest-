import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  CalendarClock,
  History,
  Image as ImageIcon,
  LayoutDashboard,
  Link2,
  Menu,
  Sparkles,
  X,
} from 'lucide-react';
import { api } from './api';
import { AutomationSettingsView } from './components/AutomationSettingsView';
import { DashboardView } from './components/DashboardView';
import { DesignGalleryView } from './components/DesignGalleryView';
import { HistoryView } from './components/HistoryView';
import { PinGeneratorView } from './components/PinGeneratorView';
import { PinterestConnectionView } from './components/PinterestConnectionView';
import { ProductLibraryView } from './components/ProductLibraryView';
import type {
  AutomationSettings,
  DashboardSummary,
  EtsyProduct,
  GeneratedPin,
  HistoryEntry,
  PinterestStatus,
} from './types';

type TabId = 'dashboard' | 'products' | 'generator' | 'gallery' | 'automation' | 'pinterest' | 'history';

const NAV_ITEMS: { id: TabId; label: string; icon: typeof LayoutDashboard }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'products', label: 'Product Library', icon: BookOpen },
  { id: 'generator', label: 'AI Pin Generator', icon: Sparkles },
  { id: 'gallery', label: 'Design Gallery', icon: ImageIcon },
  { id: 'automation', label: 'Daily Automation', icon: CalendarClock },
  { id: 'pinterest', label: 'Pinterest Connection', icon: Link2 },
  { id: 'history', label: 'History', icon: History },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loading, setLoading] = useState(true);

  const [dashboard, setDashboard] = useState<DashboardSummary | null>(null);
  const [products, setProducts] = useState<EtsyProduct[]>([]);
  const [rotationQueue, setRotationQueue] = useState<EtsyProduct[]>([]);
  const [pins, setPins] = useState<GeneratedPin[]>([]);
  const [automation, setAutomation] = useState<AutomationSettings | null>(null);
  const [pinterest, setPinterest] = useState<PinterestStatus | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [preselectedProductId, setPreselectedProductId] = useState<number | null>(null);

  const refreshAll = useCallback(async (includeBoards = false) => {
    try {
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
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshPinterest = useCallback(async (includeBoards = true) => {
    const [status, dash] = await Promise.all([api.getPinterestStatus(includeBoards), api.getDashboard()]);
    setPinterest(status);
    setDashboard(dash);
  }, []);

  useEffect(() => {
    refreshAll(true);
  }, [refreshAll]);

  const handleNavigate = (tab: TabId) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
  };

  const handleGenerateForProduct = (productId: number) => {
    setPreselectedProductId(productId);
    setActiveTab('generator');
  };

  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab)!;

  return (
    <div className="min-h-screen bg-[#FAF6F2] text-[#22181C] flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 border-r border-[#EAE0D8] bg-white">
        <div className="flex h-16 items-center gap-3 px-5 border-b border-[#EFE6DF]">
          <img
            src="/src/assets/images/bloomcraft_app_logo_1796805695103.jpg"
            alt="BloomCraft Etsy Studio"
            referrerPolicy="no-referrer"
            className="h-8 w-8 rounded-lg border border-[#EAE0D8] object-cover shrink-0"
          />
          <span className="font-display text-base font-bold tracking-tight text-[#22181C] whitespace-nowrap truncate">
            BloomCraft Etsy Studio
          </span>
        </div>

        <nav className="flex-1 space-y-1 px-3 py-5" aria-label="Primary navigation">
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

        <div className="border-t border-[#EFE6DF] px-5 py-4 text-xs text-[#6B5860]">
          <div className="font-medium text-[#22181C]">
            {pinterest?.connected ? `Connected · @${pinterest.username || 'Pinterest'}` : 'Pinterest Disconnected'}
          </div>
          <div className="mt-0.5 truncate">
            {pinterest?.selectedBoardName ? `Board: ${pinterest.selectedBoardName}` : 'No board selected'}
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
                  alt="BloomCraft Etsy Studio"
                  referrerPolicy="no-referrer"
                  className="h-7 w-7 rounded-lg border border-[#EAE0D8] object-cover shrink-0"
                />
                <span className="font-display text-base font-bold text-[#22181C] truncate">BloomCraft Etsy Studio</span>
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
            <nav className="flex-1 space-y-1 p-3">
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
            <DashboardView summary={dashboard} loading={loading} onNavigate={handleNavigate} />
          )}

          {activeTab === 'products' && (
            <ProductLibraryView
              products={products}
              onRefresh={() => refreshAll(false)}
              onGenerateForProduct={handleGenerateForProduct}
            />
          )}

          {activeTab === 'generator' && (
            <PinGeneratorView
              products={products}
              rotationQueue={rotationQueue}
              preselectedProductId={preselectedProductId}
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
              onRefresh={() => refreshAll(false)}
              onGoToPinterest={() => handleNavigate('pinterest')}
            />
          )}

          {activeTab === 'automation' && (
            <AutomationSettingsView
              settings={automation}
              rotationQueue={rotationQueue}
              pinterestConnected={Boolean(pinterest?.connected)}
              onRefresh={() => refreshAll(false)}
            />
          )}

          {activeTab === 'pinterest' && (
            <PinterestConnectionView status={pinterest} onRefresh={refreshPinterest} />
          )}

          {activeTab === 'history' && <HistoryView history={history} />}
        </main>
      </div>
    </div>
  );
}
