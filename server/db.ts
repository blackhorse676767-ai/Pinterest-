import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  AutomationSettings,
  BoardSelectionMode,
  DashboardSummary,
  EtsyProduct,
  GeneratedPin,
  HistoryEntry,
  ImageSourceMode,
  PinStatus,
  PublishingMode,
} from '../src/types.ts';
import { getEffectiveCronKey, signMediaUrl } from './auth.ts';

export const DATA_DIR = path.resolve(
  process.env.DATA_DIR?.trim() ||
    process.env.RAILWAY_VOLUME_MOUNT_PATH?.trim() ||
    path.join(process.cwd(), 'data')
);
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const PINS_DIR = path.join(DATA_DIR, 'pins');
const DB_PATH = path.join(DATA_DIR, 'app.db');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(PINS_DIR, { recursive: true });

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    etsy_url TEXT NOT NULL,
    description TEXT NOT NULL,
    images_json TEXT NOT NULL DEFAULT '[]',
    target_audience TEXT NOT NULL,
    keywords_json TEXT NOT NULL DEFAULT '[]',
    is_active INTEGER NOT NULL DEFAULT 1,
    promotion_count INTEGER NOT NULL DEFAULT 0,
    last_promoted_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS pins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    product_name TEXT NOT NULL,
    etsy_url TEXT NOT NULL,
    concept_index INTEGER NOT NULL DEFAULT 1,
    concept_name TEXT NOT NULL,
    concept_angle TEXT NOT NULL,
    visual_prompt TEXT NOT NULL,
    headline_overlay TEXT NOT NULL,
    subheadline_overlay TEXT NOT NULL,
    seo_title TEXT NOT NULL,
    seo_description TEXT NOT NULL,
    keywords_json TEXT NOT NULL DEFAULT '[]',
    hashtags_json TEXT NOT NULL DEFAULT '[]',
    content_hash TEXT NOT NULL,
    image_path TEXT NOT NULL,
    image_mode TEXT NOT NULL DEFAULT 'editorial_composite',
    status TEXT NOT NULL DEFAULT 'pending_approval',
    board_id TEXT,
    board_name TEXT,
    pinterest_pin_id TEXT,
    pinterest_url TEXT,
    publish_error TEXT,
    generation_batch_id TEXT NOT NULL,
    selling_points_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    published_at TEXT,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_pins_product_id ON pins(product_id);
  CREATE INDEX IF NOT EXISTS idx_pins_status ON pins(status);
  CREATE INDEX IF NOT EXISTS idx_pins_content_hash ON pins(content_hash);

  CREATE TABLE IF NOT EXISTS pin_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pin_id INTEGER,
    product_id INTEGER,
    product_name TEXT NOT NULL,
    design_concept TEXT NOT NULL,
    seo_title TEXT NOT NULL,
    event_type TEXT NOT NULL,
    details TEXT NOT NULL,
    pinterest_url TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS automation_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL DEFAULT 0,
    pins_per_day INTEGER NOT NULL DEFAULT 2,
    run_time_utc TEXT NOT NULL DEFAULT '14:00',
    timezone_label TEXT NOT NULL DEFAULT 'UTC',
    publishing_mode TEXT NOT NULL DEFAULT 'manual',
    auto_publish_confirmed INTEGER NOT NULL DEFAULT 0,
    preferred_image_mode TEXT NOT NULL DEFAULT 'gemini_ai',
    last_run_at TEXT,
    last_run_date TEXT,
    last_run_summary TEXT,
    next_scheduled_at TEXT,
    cron_key TEXT
  );

  CREATE TABLE IF NOT EXISTS admin_auth (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    password_hash TEXT,
    password_salt TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT
  );

  CREATE TABLE IF NOT EXISTS pinterest_auth (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    access_token TEXT,
    refresh_token TEXT,
    expires_at TEXT,
    token_type TEXT,
    scope TEXT,
    username TEXT,
    account_type TEXT,
    profile_image TEXT,
    selected_board_id TEXT,
    selected_board_name TEXT,
    last_error TEXT,
    updated_at TEXT
  );

  CREATE TABLE IF NOT EXISTS oauth_states (
    state TEXT PRIMARY KEY,
    redirect_uri TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN cron_key TEXT`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE products ADD COLUMN pdf_pages_json TEXT NOT NULL DEFAULT '[]'`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE products ADD COLUMN pdf_file_name TEXT`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE pins ADD COLUMN source_page_label TEXT`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE pins ADD COLUMN style_name TEXT`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE products ADD COLUMN board_id TEXT`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE products ADD COLUMN board_name TEXT`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN board_selection_mode TEXT NOT NULL DEFAULT 'smart'`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN cloudflare_model TEXT NOT NULL DEFAULT ''`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN pollinations_model TEXT NOT NULL DEFAULT ''`);
} catch {
  // Column already exists
}

// Ensure singleton rows exist (default 19:00 PKT = 14:00 UTC)
db.prepare(`
  INSERT OR IGNORE INTO automation_settings (id, enabled, pins_per_day, run_time_utc, timezone_label, publishing_mode, auto_publish_confirmed, preferred_image_mode)
  VALUES (1, 0, 2, '19:00', 'PKT', 'manual', 0, 'editorial_composite')
`).run();

// One-time migration: convert legacy UTC schedule time (+05:00) to Pakistan Standard Time (PKT)
{
  const row = db.prepare(`SELECT run_time_utc, timezone_label FROM automation_settings WHERE id = 1`).get() as
    | { run_time_utc?: string; timezone_label?: string }
    | undefined;
  if (row && String(row.timezone_label || 'UTC').toUpperCase() === 'UTC') {
    const parts = String(row.run_time_utc || '14:00').split(':');
    const utcH = Number(parts[0] ?? 14);
    const utcM = Number(parts[1] ?? 0);
    const pktTotalMin = (((Number.isFinite(utcH) ? utcH : 14) * 60 + (Number.isFinite(utcM) ? utcM : 0) + 300) % 1440 + 1440) % 1440;
    const pktTime = `${String(Math.floor(pktTotalMin / 60)).padStart(2, '0')}:${String(pktTotalMin % 60).padStart(2, '0')}`;
    db.prepare(`UPDATE automation_settings SET run_time_utc = ?, timezone_label = 'PKT' WHERE id = 1`).run(pktTime);
  }
}

db.prepare(`
  INSERT OR IGNORE INTO pinterest_auth (id) VALUES (1)
`).run();

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function normalizeContentHash(productId: number, title: string, conceptName: string): string {
  const normalized = `${productId}::${title.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ')}::${conceptName.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ')}`;
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

export function mapProductRow(row: Record<string, unknown>): EtsyProduct {
  const rawImages = safeJsonParse<string[]>(row.images_json as string, []);
  const rawPdfPages = safeJsonParse<string[]>(row.pdf_pages_json as string, []);
  return {
    id: Number(row.id),
    name: String(row.name),
    etsyUrl: String(row.etsy_url),
    description: String(row.description),
    images: rawImages.map((img) => (img.startsWith('/media/') ? signMediaUrl(img) : img)),
    pdfPages: rawPdfPages.map((img) => (img.startsWith('/media/') ? signMediaUrl(img) : img)),
    pdfFileName: row.pdf_file_name ? String(row.pdf_file_name) : null,
    targetAudience: String(row.target_audience),
    keywords: safeJsonParse<string[]>(row.keywords_json as string, []),
    boardId: row.board_id ? String(row.board_id) : null,
    boardName: row.board_name ? String(row.board_name) : null,
    isActive: Boolean(row.is_active),
    promotionCount: Number(row.promotion_count ?? 0),
    lastPromotedAt: row.last_promoted_at ? String(row.last_promoted_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapPinRow(row: Record<string, unknown>): GeneratedPin {
  return {
    id: Number(row.id),
    productId: Number(row.product_id),
    productName: String(row.product_name),
    etsyUrl: String(row.etsy_url),
    conceptIndex: Number(row.concept_index),
    conceptName: String(row.concept_name),
    conceptAngle: String(row.concept_angle),
    visualPrompt: String(row.visual_prompt),
    headlineOverlay: String(row.headline_overlay),
    subheadlineOverlay: String(row.subheadline_overlay),
    seoTitle: String(row.seo_title),
    seoDescription: String(row.seo_description),
    keywords: safeJsonParse<string[]>(row.keywords_json as string, []),
    hashtags: safeJsonParse<string[]>(row.hashtags_json as string, []),
    imagePath: signMediaUrl(String(row.image_path)),
    imageMode: (row.image_mode as ImageSourceMode) || 'editorial_composite',
    sourcePageLabel: row.source_page_label ? String(row.source_page_label) : null,
    styleName: row.style_name ? String(row.style_name) : null,
    status: (row.status as PinStatus) || 'pending_approval',
    boardId: row.board_id ? String(row.board_id) : null,
    boardName: row.board_name ? String(row.board_name) : null,
    pinterestPinId: row.pinterest_pin_id ? String(row.pinterest_pin_id) : null,
    pinterestUrl: row.pinterest_url ? String(row.pinterest_url) : null,
    publishError: row.publish_error ? String(row.publish_error) : null,
    generationBatchId: String(row.generation_batch_id),
    sellingPoints: safeJsonParse<string[]>(row.selling_points_json as string, []),
    createdAt: String(row.created_at),
    publishedAt: row.published_at ? String(row.published_at) : null,
  };
}

export function mapHistoryRow(row: Record<string, unknown>): HistoryEntry {
  return {
    id: Number(row.id),
    pinId: row.pin_id !== null && row.pin_id !== undefined ? Number(row.pin_id) : null,
    productId: row.product_id !== null && row.product_id !== undefined ? Number(row.product_id) : null,
    productName: String(row.product_name),
    designConcept: String(row.design_concept),
    seoTitle: String(row.seo_title),
    eventType: row.event_type as HistoryEntry['eventType'],
    details: String(row.details),
    pinterestUrl: row.pinterest_url ? String(row.pinterest_url) : null,
    createdAt: String(row.created_at),
  };
}

export function listProducts(): EtsyProduct[] {
  const rows = db.prepare(`SELECT * FROM products ORDER BY created_at DESC, id DESC`).all() as Record<string, unknown>[];
  return rows.map(mapProductRow);
}

export function getProductById(id: number): EtsyProduct | null {
  const row = db.prepare(`SELECT * FROM products WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  return row ? mapProductRow(row) : null;
}

export function getRotationQueue(): EtsyProduct[] {
  const rows = db
    .prepare(
      `SELECT * FROM products
       WHERE is_active = 1
       ORDER BY promotion_count ASC, COALESCE(last_promoted_at, '1970-01-01 00:00:00') ASC, id ASC`
    )
    .all() as Record<string, unknown>[];
  return rows.map(mapProductRow);
}

export function selectNextFairProduct(): EtsyProduct | null {
  const queue = getRotationQueue();
  return queue.length > 0 ? queue[0] : null;
}

export function selectRandomActiveProduct(): EtsyProduct | null {
  const queue = getRotationQueue();
  if (queue.length === 0) return null;
  const withMedia = queue.filter((p) => p.pdfPages.length > 0 || p.images.length > 0);
  const pool = withMedia.length > 0 ? withMedia : queue;
  return pool[crypto.randomInt(0, pool.length)];
}

export function markProductPromoted(productId: number): void {
  db.prepare(
    `UPDATE products
     SET promotion_count = promotion_count + 1,
         last_promoted_at = datetime('now'),
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(productId);
}

export function getExistingPinsForProduct(
  productId: number
): { seoTitle: string; conceptName: string; contentHash: string; sourcePageLabel: string | null }[] {
  const rows = db
    .prepare(`SELECT seo_title, concept_name, content_hash, source_page_label FROM pins WHERE product_id = ? ORDER BY id DESC LIMIT 80`)
    .all(productId) as Record<string, unknown>[];
  return rows.map((r) => ({
    seoTitle: String(r.seo_title),
    conceptName: String(r.concept_name),
    contentHash: String(r.content_hash),
    sourcePageLabel: r.source_page_label ? String(r.source_page_label) : null,
  }));
}

export function listPins(statusFilter?: string, productId?: number): GeneratedPin[] {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (statusFilter && statusFilter !== 'all') {
    conditions.push('status = ?');
    params.push(statusFilter);
  }
  if (productId && Number.isFinite(productId)) {
    conditions.push('product_id = ?');
    params.push(productId);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM pins ${whereClause} ORDER BY created_at DESC, id DESC`)
    .all(...params) as Record<string, unknown>[];
  return rows.map(mapPinRow);
}

export function getPinById(id: number): GeneratedPin | null {
  const row = db.prepare(`SELECT * FROM pins WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  return row ? mapPinRow(row) : null;
}

export function addHistoryEntry(entry: {
  pinId?: number | null;
  productId?: number | null;
  productName: string;
  designConcept: string;
  seoTitle: string;
  eventType: HistoryEntry['eventType'];
  details: string;
  pinterestUrl?: string | null;
}): void {
  db.prepare(
    `INSERT INTO pin_history (pin_id, product_id, product_name, design_concept, seo_title, event_type, details, pinterest_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    entry.pinId ?? null,
    entry.productId ?? null,
    entry.productName,
    entry.designConcept,
    entry.seoTitle,
    entry.eventType,
    entry.details,
    entry.pinterestUrl ?? null
  );
}

export function listHistory(limit = 100): HistoryEntry[] {
  const rows = db
    .prepare(`SELECT * FROM pin_history ORDER BY created_at DESC, id DESC LIMIT ?`)
    .all(limit) as Record<string, unknown>[];
  return rows.map(mapHistoryRow);
}

const PKT_OFFSET_MS = 5 * 60 * 60 * 1000;

export function getPktNowParts(now = new Date()): {
  dateStr: string;
  year: number;
  monthIndex: number;
  day: number;
  hours: number;
  minutes: number;
  totalMinutes: number;
} {
  const pkt = new Date(now.getTime() + PKT_OFFSET_MS);
  const year = pkt.getUTCFullYear();
  const monthIndex = pkt.getUTCMonth();
  const day = pkt.getUTCDate();
  const hours = pkt.getUTCHours();
  const minutes = pkt.getUTCMinutes();
  const dateStr = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return {
    dateStr,
    year,
    monthIndex,
    day,
    hours,
    minutes,
    totalMinutes: hours * 60 + minutes,
  };
}

export function computeNextScheduledAt(runTimePkt: string, lastRunDate: string | null, enabled: boolean): string | null {
  if (!enabled) return null;
  const parts = runTimePkt.split(':');
  const hour = Number(parts[0] ?? 19);
  const minute = Number(parts[1] ?? 0);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;

  const now = new Date();
  const pktNow = getPktNowParts(now);
  // Convert Pakistan Standard Time (UTC+5, no DST) into exact UTC instant
  const candidate = new Date(Date.UTC(pktNow.year, pktNow.monthIndex, pktNow.day, hour - 5, minute, 0));

  if (lastRunDate === pktNow.dateStr || candidate.getTime() <= now.getTime()) {
    candidate.setUTCDate(candidate.getUTCDate() + 1);
  }
  return candidate.toISOString();
}

export function getAutomationSettings(): AutomationSettings {
  const row = db.prepare(`SELECT * FROM automation_settings WHERE id = 1`).get() as Record<string, unknown>;
  const enabled = Boolean(row.enabled);
  const runTimeUtc = String(row.run_time_utc || '19:00');
  const lastRunDate = row.last_run_date ? String(row.last_run_date) : null;
  const nextScheduledAt = computeNextScheduledAt(runTimeUtc, lastRunDate, enabled);

  const rawPreferred = String(row.preferred_image_mode || '');
  const preferredImageMode: ImageSourceMode =
    rawPreferred === 'cloudflare_ai'
      ? 'cloudflare_ai'
      : rawPreferred === 'pollinations_ai'
      ? 'pollinations_ai'
      : rawPreferred === 'gemini_ai'
      ? 'gemini_ai'
      : 'editorial_composite';

  const rawBoardMode = String(row.board_selection_mode || '');
  const boardSelectionMode: BoardSelectionMode =
    rawBoardMode === 'product_then_default'
      ? 'product_then_default'
      : rawBoardMode === 'default_only'
      ? 'default_only'
      : 'smart';

  return {
    enabled,
    pinsPerDay: Number(row.pins_per_day) === 3 ? 3 : 2,
    runTimeUtc,
    timezoneLabel: String(row.timezone_label || 'PKT'),
    publishingMode: (row.publishing_mode as PublishingMode) === 'auto' ? 'auto' : 'manual',
    autoPublishConfirmed: Boolean(row.auto_publish_confirmed),
    preferredImageMode,
    boardSelectionMode,
    lastRunAt: row.last_run_at ? String(row.last_run_at) : null,
    lastRunDate,
    lastRunSummary: row.last_run_summary ? String(row.last_run_summary) : null,
    nextScheduledAt,
    cronKey: getEffectiveCronKey(),
    cloudflareConfigured: Boolean(
      process.env.CLOUDFLARE_ACCOUNT_ID?.trim() && process.env.CLOUDFLARE_API_TOKEN?.trim()
    ),
    pollinationsConfigured: Boolean(process.env.POLLINATIONS_API_KEY?.trim()),
    cloudflareModel: row.cloudflare_model ? String(row.cloudflare_model) : '',
    pollinationsModel: row.pollinations_model ? String(row.pollinations_model) : '',
  };
}

export function updateAutomationSettings(patch: Partial<{
  enabled: boolean;
  pinsPerDay: 2 | 3;
  runTimeUtc: string;
  timezoneLabel: string;
  publishingMode: PublishingMode;
  autoPublishConfirmed: boolean;
  preferredImageMode: ImageSourceMode;
  boardSelectionMode: BoardSelectionMode;
  cloudflareModel: string;
  pollinationsModel: string;
}>): AutomationSettings {
  const current = getAutomationSettings();
  const nextEnabled = patch.enabled !== undefined ? patch.enabled : current.enabled;
  const nextPinsPerDay = patch.pinsPerDay === 3 ? 3 : patch.pinsPerDay === 2 ? 2 : current.pinsPerDay;
  const nextRunTime = patch.runTimeUtc && /^\d{2}:\d{2}$/.test(patch.runTimeUtc) ? patch.runTimeUtc : current.runTimeUtc;
  const nextTz = patch.timezoneLabel ? patch.timezoneLabel.slice(0, 60) : current.timezoneLabel;
  const nextConfirmed = patch.autoPublishConfirmed !== undefined ? patch.autoPublishConfirmed : current.autoPublishConfirmed;
  const nextMode: PublishingMode =
    patch.publishingMode === 'auto' && nextConfirmed
      ? 'auto'
      : patch.publishingMode === 'manual'
      ? 'manual'
      : current.publishingMode === 'auto' && nextConfirmed
      ? 'auto'
      : 'manual';
  const nextImageMode: ImageSourceMode =
    patch.preferredImageMode === 'editorial_composite'
      ? 'editorial_composite'
      : patch.preferredImageMode === 'cloudflare_ai'
      ? 'cloudflare_ai'
      : patch.preferredImageMode === 'pollinations_ai'
      ? 'pollinations_ai'
      : patch.preferredImageMode === 'gemini_ai'
      ? 'gemini_ai'
      : current.preferredImageMode;
  const nextBoardMode: BoardSelectionMode =
    patch.boardSelectionMode === 'product_then_default'
      ? 'product_then_default'
      : patch.boardSelectionMode === 'default_only'
      ? 'default_only'
      : patch.boardSelectionMode === 'smart'
      ? 'smart'
      : current.boardSelectionMode;
  const nextCloudflareModel =
    typeof patch.cloudflareModel === 'string'
      ? patch.cloudflareModel.trim().slice(0, 120)
      : current.cloudflareModel ?? '';
  const nextPollinationsModel =
    typeof patch.pollinationsModel === 'string'
      ? patch.pollinationsModel.trim().slice(0, 120)
      : current.pollinationsModel ?? '';

  const nextScheduledAt = computeNextScheduledAt(nextRunTime, current.lastRunDate, nextEnabled);

  db.prepare(
    `UPDATE automation_settings
     SET enabled = ?,
         pins_per_day = ?,
         run_time_utc = ?,
         timezone_label = ?,
         publishing_mode = ?,
         auto_publish_confirmed = ?,
         preferred_image_mode = ?,
         board_selection_mode = ?,
         cloudflare_model = ?,
         pollinations_model = ?,
         next_scheduled_at = ?
     WHERE id = 1`
  ).run(
    nextEnabled ? 1 : 0,
    nextPinsPerDay,
    nextRunTime,
    nextTz,
    nextMode,
    nextConfirmed ? 1 : 0,
    nextImageMode,
    nextBoardMode,
    nextCloudflareModel,
    nextPollinationsModel,
    nextScheduledAt
  );

  return getAutomationSettings();
}

export function getDashboardSummary(): DashboardSummary {
  const totalProductsRow = db.prepare(`SELECT COUNT(*) AS count FROM products`).get() as { count: number };
  const activeProductsRow = db.prepare(`SELECT COUNT(*) AS count FROM products WHERE is_active = 1`).get() as { count: number };
  const promotedProductsRow = db.prepare(`SELECT COUNT(*) AS count FROM products WHERE promotion_count > 0`).get() as { count: number };
  const totalPinsRow = db.prepare(`SELECT COUNT(*) AS count FROM pins`).get() as { count: number };
  const publishedPinsRow = db.prepare(`SELECT COUNT(*) AS count FROM pins WHERE status = 'published'`).get() as { count: number };
  const awaitingPinsRow = db.prepare(`SELECT COUNT(*) AS count FROM pins WHERE status = 'pending_approval'`).get() as { count: number };

  const rotationQueue = getRotationQueue();
  const settings = getAutomationSettings();
  const authRow = db.prepare(`SELECT access_token, selected_board_name FROM pinterest_auth WHERE id = 1`).get() as {
    access_token: string | null;
    selected_board_name: string | null;
  };

  return {
    totalProducts: Number(totalProductsRow.count),
    activeProducts: Number(activeProductsRow.count),
    totalPinsCreated: Number(totalPinsRow.count),
    pinsPublished: Number(publishedPinsRow.count),
    pinsAwaitingApproval: Number(awaitingPinsRow.count),
    productsPromoted: Number(promotedProductsRow.count),
    nextScheduledPromotion: {
      nextRunAt: settings.nextScheduledAt,
      enabled: settings.enabled,
      pinsPerDay: settings.pinsPerDay,
      publishingMode: settings.publishingMode,
      nextProduct: rotationQueue.length > 0 ? rotationQueue[0] : null,
    },
    rotationQueue,
    recentActivity: listHistory(10),
    pinterestConnected: Boolean(authRow?.access_token),
    selectedBoardName: authRow?.selected_board_name || null,
  };
}
