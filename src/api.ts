import type {
  AuthStatus,
  AutomationSettings,
  DashboardSummary,
  EtsyProduct,
  GeneratedPin,
  HistoryEntry,
  ImageSourceMode,
  PdfPresentationFormat,
  PinQualityReport,
  PinStatus,
  PinterestBoard,
  PinterestStatus,
  PinterestWorkspaceAccount,
} from './types';

let ownerBearerToken: string | null = null;
let onUnauthorizedHandler: (() => void) | null = null;
let activeAccountId = 'default';

export function setActiveAccountId(id: string): void {
  activeAccountId = (id || 'default').trim() || 'default';
}

export function getActiveAccountId(): string {
  return activeAccountId;
}

export function setAuthToken(token: string | null): void {
  ownerBearerToken = token;
}

export function setOnUnauthorized(handler: (() => void) | null): void {
  onUnauthorizedHandler = handler;
}

async function apiRequest<T>(url: string, options?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options?.headers as Record<string, string>) || {}),
  };
  if (ownerBearerToken) {
    headers.Authorization = `Bearer ${ownerBearerToken}`;
  }
  if (!url.startsWith('/api/auth/') && !url.startsWith('/api/accounts')) {
    headers['X-Account-Id'] = activeAccountId;
  }

  const res = await fetch(url, {
    ...options,
    headers,
  });

  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status === 401 && !url.startsWith('/api/auth/')) {
    ownerBearerToken = null;
    if (onUnauthorizedHandler) {
      onUnauthorizedHandler();
    }
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed with status ${res.status}`);
  }
  return data;
}

export const api = {
  authStatus: () => apiRequest<AuthStatus>('/api/auth/status'),

  claimPassword: async (password: string) => {
    const res = await apiRequest<{ token: string; authenticated: boolean }>('/api/auth/claim', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
    setAuthToken(res.token);
    return res;
  },

  login: async (password: string) => {
    const res = await apiRequest<{ token: string; authenticated: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
    setAuthToken(res.token);
    return res;
  },

  logout: async () => {
    try {
      await apiRequest<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
    } finally {
      setAuthToken(null);
    }
  },

  getAccounts: () => apiRequest<{ accounts: PinterestWorkspaceAccount[] }>('/api/accounts'),

  createAccount: (name: string) =>
    apiRequest<{ account: PinterestWorkspaceAccount; accounts: PinterestWorkspaceAccount[] }>('/api/accounts', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  renameAccount: (id: string, name: string) =>
    apiRequest<{ account: PinterestWorkspaceAccount; accounts: PinterestWorkspaceAccount[] }>(
      `/api/accounts/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      }
    ),

  deleteAccount: (id: string) =>
    apiRequest<{ deleted: boolean; accounts: PinterestWorkspaceAccount[] }>(
      `/api/accounts/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
      }
    ),

  getDashboard: () => apiRequest<DashboardSummary>('/api/dashboard'),

  getProducts: () => apiRequest<{ products: EtsyProduct[]; rotationQueue: EtsyProduct[] }>('/api/products'),

  createProduct: (payload: {
    name: string;
    etsyUrl: string;
    description: string;
    images: string[];
    pdfPages?: string[];
    pdfFileName?: string | null;
    pdfFormat?: PdfPresentationFormat;
    targetAudience: string;
    keywords: string[];
    boardId?: string | null;
    boardName?: string | null;
    isActive: boolean;
  }) => apiRequest<{ product: EtsyProduct }>('/api/products', { method: 'POST', body: JSON.stringify(payload) }),

  updateProduct: (
    id: number,
    payload: Partial<{
      name: string;
      etsyUrl: string;
      description: string;
      images: string[];
      pdfPages: string[];
      pdfFileName: string | null;
      pdfFormat: PdfPresentationFormat;
      targetAudience: string;
      keywords: string[];
      boardId: string | null;
      boardName: string | null;
      isActive: boolean;
    }>
  ) => apiRequest<{ product: EtsyProduct }>(`/api/products/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),

  deleteProduct: (id: number) => apiRequest<{ deleted: boolean }>(`/api/products/${id}`, { method: 'DELETE' }),

  uploadProductImage: (dataUrl: string) =>
    apiRequest<{ url: string }>('/api/uploads', { method: 'POST', body: JSON.stringify({ dataUrl }) }),

  generatePins: (payload: {
    productId?: number | null;
    count: 1 | 2 | 3 | 4 | 5;
    imageMode: ImageSourceMode;
    useFairRotation: boolean;
    selectionMode?: 'fair_rotation' | 'specific' | 'random';
    referenceImageUrl?: string | null;
    cloudflareModel?: string;
    pollinationsModel?: string;
    customImagePrompt?: string | null;
    autoPublish?: boolean;
  }) =>
    apiRequest<{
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
    }>('/api/pins/generate', { method: 'POST', body: JSON.stringify(payload) }),

  getPins: (status = 'all', productId?: number) => {
    const params = new URLSearchParams({ status });
    if (productId) params.set('productId', String(productId));
    return apiRequest<{ pins: GeneratedPin[] }>(`/api/pins?${params.toString()}`);
  },

  updatePin: (
    id: number,
    payload: Partial<{
      seoTitle: string;
      seoDescription: string;
      hashtags: string[];
      keywords: string[];
      etsyUrl: string;
      boardId: string | null;
      boardName: string | null;
      status: PinStatus;
    }>
  ) => apiRequest<{ pin: GeneratedPin }>(`/api/pins/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),

  regeneratePinImage: (
    id: number,
    imageMode: ImageSourceMode,
    options?: { cloudflareModel?: string; pollinationsModel?: string; customImagePrompt?: string | null }
  ) =>
    apiRequest<{ pin: GeneratedPin; qualityReport?: PinQualityReport | null }>(`/api/pins/${id}/regenerate-image`, {
      method: 'POST',
      body: JSON.stringify({ imageMode, ...options }),
    }),

  checkPinQuality: (id: number, autoFix = true) =>
    apiRequest<{ pin: GeneratedPin; report: PinQualityReport; regenerated: boolean }>(
      `/api/pins/${id}/quality-check`,
      {
        method: 'POST',
        body: JSON.stringify({ autoFix }),
      }
    ),

  publishPin: (id: number, boardId?: string | null, boardName?: string | null) =>
    apiRequest<{
      success: boolean;
      pinterestPinId: string;
      pinterestUrl: string;
      publishedTitle?: string;
      titleConfirmed?: boolean;
      titleWarning?: string;
      pin: GeneratedPin;
      autoFixed?: boolean;
      qualityReport?: PinQualityReport | null;
    }>(`/api/pins/${id}/publish`, {
      method: 'POST',
      body: JSON.stringify({ boardId, boardName }),
    }),

  publishAllPins: (includePending = false) =>
    apiRequest<{
      publishedCount: number;
      failedCount: number;
      autoFixedCount?: number;
      errors: string[];
      warnings?: string[];
    }>(
      '/api/pins/publish-all',
      {
        method: 'POST',
        body: JSON.stringify({ includePending }),
      }
    ),

  verifyPinOnPinterest: (id: number) =>
    apiRequest<{
      liveTitle: string;
      titleConfirmed: boolean;
      repaired: boolean;
      warning?: string;
      pin: GeneratedPin;
    }>(`/api/pins/${id}/verify-pinterest`, { method: 'POST' }),

  deletePin: (id: number) => apiRequest<{ deleted: boolean }>(`/api/pins/${id}`, { method: 'DELETE' }),

  getPinterestStatus: (includeBoards = false) =>
    apiRequest<PinterestStatus>(`/api/pinterest/status?boards=${includeBoards ? 'true' : 'false'}`),

  getPinterestAuthUrl: () => apiRequest<{ url: string }>('/api/pinterest/auth-url'),

  getPinterestBoards: () => apiRequest<{ boards: PinterestBoard[] }>('/api/pinterest/boards'),

  createPinterestBoard: (payload: { name: string; description?: string; privacy?: 'PUBLIC' | 'SECRET' }) =>
    apiRequest<{ board: PinterestBoard }>('/api/pinterest/boards', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  selectPinterestBoard: (boardId: string, boardName: string) =>
    apiRequest<{ selectedBoardId: string; selectedBoardName: string }>('/api/pinterest/board', {
      method: 'POST',
      body: JSON.stringify({ boardId, boardName }),
    }),

  disconnectPinterest: () => apiRequest<{ disconnected: boolean }>('/api/pinterest/disconnect', { method: 'POST' }),

  getAutomation: () => apiRequest<{ settings: AutomationSettings; rotationQueue: EtsyProduct[] }>('/api/automation'),

  updateAutomation: (payload: Partial<AutomationSettings>) =>
    apiRequest<{ settings: AutomationSettings }>('/api/automation', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  runAutomationNow: () =>
    apiRequest<{
      ran: boolean;
      summary: string;
      result?: {
        product: EtsyProduct;
        sellingPoints: string[];
        pins: GeneratedPin[];
        publishedCount: number;
        warnings: string[];
        boardName?: string | null;
        boardReason?: string;
      };
      settings: AutomationSettings;
    }>('/api/automation/run-now', {
      method: 'POST',
    }),

  resetRotationCycle: () =>
    apiRequest<{ settings: AutomationSettings; rotationQueue: EtsyProduct[] }>('/api/automation/reset-rotation', {
      method: 'POST',
    }),

  setRotationPlan: (payload: { orderIds?: number[]; startProductId?: number | null }) =>
    apiRequest<{
      plan: {
        rotationOrderIds: number[];
        lastRotatedProductId: number | null;
        usedInCycleIds: number[];
        nextProduct: EtsyProduct | null;
      };
      settings: AutomationSettings;
      rotationQueue: EtsyProduct[];
    }>('/api/automation/rotation-plan', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getHistory: (limit = 100) => apiRequest<{ history: HistoryEntry[] }>(`/api/history?limit=${limit}`),
};
