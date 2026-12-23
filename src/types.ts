export type PdfPresentationFormat = 'auto' | 'hyperlinked_tablet' | 'printable_paper';

export interface EtsyProduct {
  id: number;
  name: string;
  etsyUrl: string;
  description: string;
  images: string[];
  pdfPages: string[];
  pdfFileName: string | null;
  pdfFormat?: PdfPresentationFormat;
  targetAudience: string;
  keywords: string[];
  boardId: string | null;
  boardName: string | null;
  isActive: boolean;
  promotionCount: number;
  lastPromotedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type PinStatus = 'pending_approval' | 'approved' | 'published' | 'rejected' | 'failed';
export type ImageSourceMode = 'original_photo' | 'gemini_ai' | 'cloudflare_ai' | 'pollinations_ai' | 'editorial_composite';

export interface GeneratedPin {
  id: number;
  productId: number;
  productName: string;
  etsyUrl: string;
  conceptIndex: number;
  conceptName: string;
  conceptAngle: string;
  visualPrompt: string;
  headlineOverlay: string;
  subheadlineOverlay: string;
  seoTitle: string;
  seoDescription: string;
  keywords: string[];
  hashtags: string[];
  imagePath: string;
  imageMode: ImageSourceMode;
  sourcePageLabel: string | null;
  styleName: string | null;
  status: PinStatus;
  boardId: string | null;
  boardName: string | null;
  pinterestPinId: string | null;
  pinterestUrl: string | null;
  publishError: string | null;
  generationBatchId: string;
  sellingPoints: string[];
  createdAt: string;
  publishedAt: string | null;
}

export interface PinterestBoard {
  id: string;
  name: string;
  description: string;
  privacy: string;
  pinCount: number;
}

export interface PinterestStatus {
  configured: boolean;
  connected: boolean;
  username: string | null;
  accountType: string | null;
  profileImage: string | null;
  selectedBoardId: string | null;
  selectedBoardName: string | null;
  tokenExpiresAt: string | null;
  apiBase: string;
  callbackUrl: string;
  clientIdValid?: boolean;
  clientIdHint?: string | null;
  boards: PinterestBoard[];
  lastError: string | null;
}

export type PublishingMode = 'manual' | 'auto';
export type BoardSelectionMode = 'smart' | 'product_then_default' | 'default_only';
export type ScheduleTimingMode = 'single_batch' | 'spread_times';
export type ScheduleDateMode = 'daily_from_date' | 'single_date';

export interface AuthStatus {
  authenticated: boolean;
  configured: boolean;
  source: 'env' | 'claimed' | 'unclaimed';
}

export interface PinQualityReport {
  approved: boolean;
  score: number;
  issues: string[];
  summary: string;
  checkedWithAi: boolean;
}

export interface AutomationSettings {
  enabled: boolean;
  pinsPerDay: 1 | 2 | 3 | 4 | 5;
  scheduleTimingMode?: ScheduleTimingMode;
  scheduledDate?: string | null; // Optional YYYY-MM-DD in PKT
  scheduleDateMode?: ScheduleDateMode;
  runTimeUtc: string; // HH:mm in 24h PKT format (single batch time)
  runTimesPkt?: string[]; // Up to 5 HH:mm slots in active time zone (spread times mode)
  todayCompletedSlots?: number[];
  timezoneLabel: string;
  publishingMode: PublishingMode;
  autoPublishConfirmed: boolean;
  preferredImageMode: ImageSourceMode;
  boardSelectionMode: BoardSelectionMode;
  autoQualityCheck?: boolean;
  lastRunAt: string | null;
  lastRunDate: string | null;
  lastRunSummary: string | null;
  nextScheduledAt: string | null;
  cronKey?: string;
  cloudflareConfigured?: boolean;
  pollinationsConfigured?: boolean;
  cloudflareModel?: string;
  pollinationsModel?: string;
  customImagePrompt?: string;
  generatorCustomImagePrompt?: string;
  scheduledProductId?: number | null;
  rotationOrderIds?: number[];
  rotationCycleUsedIds?: number[];
  lastRotatedProductId?: number | null;
}

export interface HistoryEntry {
  id: number;
  pinId: number | null;
  productId: number | null;
  productName: string;
  designConcept: string;
  seoTitle: string;
  eventType: 'generated' | 'approved' | 'rejected' | 'published' | 'publish_failed' | 'scheduler_run';
  details: string;
  pinterestUrl: string | null;
  createdAt: string;
}

export interface DashboardSummary {
  totalProducts: number;
  activeProducts: number;
  totalPinsCreated: number;
  pinsPublished: number;
  pinsAwaitingApproval: number;
  productsPromoted: number;
  nextScheduledPromotion: {
    nextRunAt: string | null;
    enabled: boolean;
    pinsPerDay: number;
    publishingMode: PublishingMode;
    timezoneLabel?: string;
    nextProduct: EtsyProduct | null;
  };
  rotationQueue: EtsyProduct[];
  rotationCycleUsedIds?: number[];
  lastRotatedProductId?: number | null;
  recentActivity: HistoryEntry[];
  pinterestConnected: boolean;
  selectedBoardName: string | null;
}

export type PhotoPinFramingMode = 'contain_blur' | 'cover_crop' | 'headline_card';
export type PhotoPinStatus = 'draft' | 'scheduled' | 'publishing' | 'published' | 'failed';
export type PhotoPinCampaignMode = 'one_per_photo' | 'random_subset' | 'single_pin';
export type PhotoOrderMode = 'random' | 'ordered';
export type PhotoBoardMatchingMode = 'selected' | 'auto_match';

export interface PhotoPinAnalysisSummary {
  detectedProductName: string;
  productSummary: string;
  targetAudience: string;
  visualHighlights: string[];
  keywords: string[];
  usedAiVision: boolean;
  recommendedBoardName?: string | null;
}

export interface ScheduledPhotoPin {
  id: number;
  campaignId: string;
  linkedProductId?: number | null;
  productName: string;
  productSummary: string;
  targetAudience: string;
  etsyUrl: string;
  sourceImages: string[];
  primaryImageUrl: string;
  pinImagePath: string;
  framingMode: PhotoPinFramingMode;
  headlineOverlay: string;
  seoTitle: string;
  seoDescription: string;
  keywords: string[];
  hashtags: string[];
  boardId: string | null;
  boardName: string | null;
  scheduledDate: string;
  scheduledTime: string;
  timezoneLabel: string;
  scheduledAtUtc: string | null;
  status: PhotoPinStatus;
  pinterestPinId: string | null;
  pinterestUrl: string | null;
  publishError: string | null;
  createdAt: string;
  publishedAt: string | null;
}

export type PhotoRotationOrder = 'sequential' | 'random';

export interface PhotoRotationCampaign {
  id: number;
  linkedProductId: number | null;
  productName: string;
  etsyUrl: string;
  notes: string;
  images: string[];
  framingMode: PhotoPinFramingMode;
  boardId: string | null;
  boardName: string | null;
  boardMatchingMode: PhotoBoardMatchingMode;
  rotationOrder: PhotoRotationOrder;
  dailyTime: string;
  timezoneLabel: string;
  startDate: string;
  enabled: boolean;
  autoPublish: boolean;
  usedPhotoIndices: number[];
  lastPhotoIndex: number | null;
  cycleNumber: number;
  totalRuns: number;
  lastRunDate: string | null;
  lastRunAt: string | null;
  lastRunSummary: string | null;
  nextScheduledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

