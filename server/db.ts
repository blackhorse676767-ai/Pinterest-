import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  AutomationSettings,
  BoardSelectionMode,
  CustomImagePromptPreset,
  DashboardSummary,
  EtsyProduct,
  GeneratedPin,
  HistoryEntry,
  ImageSourceMode,
  PdfPresentationFormat,
  PinStatus,
  PublishingMode,
  ScheduleDateMode,
  ScheduleTimingMode,
} from '../src/types.ts';
import { clampCustomImagePrompt, UNIVERSAL_PLANNER_IMAGE_PROMPT } from '../src/promptLimits.ts';
import { getEffectiveCronKey, signMediaUrl } from './auth.ts';
import { computeNextCycleCandidates, getOrderedCycleQueue } from './pdfRotationGuard.ts';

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

  CREATE TABLE IF NOT EXISTS custom_prompts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    prompt_text TEXT NOT NULL,
    is_builtin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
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

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN scheduled_product_id INTEGER`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN auto_quality_check INTEGER NOT NULL DEFAULT 1`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN rotation_cycle_used_ids_json TEXT NOT NULL DEFAULT '[]'`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN last_rotated_product_id INTEGER`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN schedule_timing_mode TEXT NOT NULL DEFAULT 'single_batch'`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN run_times_pkt_json TEXT NOT NULL DEFAULT '["11:00","16:00","21:00"]'`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN last_run_slots_json TEXT NOT NULL DEFAULT '{}'`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN scheduled_date TEXT`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN schedule_date_mode TEXT NOT NULL DEFAULT 'daily_from_date'`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE products ADD COLUMN pdf_format TEXT NOT NULL DEFAULT 'auto'`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN custom_image_prompt TEXT NOT NULL DEFAULT ''`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN generator_custom_image_prompt TEXT NOT NULL DEFAULT ''`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN universal_prompt_seeded INTEGER NOT NULL DEFAULT 0`);
} catch {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE automation_settings ADD COLUMN custom_prompts_seeded INTEGER NOT NULL DEFAULT 0`);
} catch {
  // Column already exists
}

// Ensure singleton rows exist (default 19:00 PKT = 14:00 UTC)
db.prepare(`
  INSERT OR IGNORE INTO automation_settings (id, enabled, pins_per_day, run_time_utc, timezone_label, publishing_mode, auto_publish_confirmed, preferred_image_mode)
  VALUES (1, 0, 2, '19:00', 'PKT', 'manual', 0, 'editorial_composite')
`).run();

// One-time seed of Universal AI Planner Image Generation Prompt in Pin Generator (never overwrites user edits or deletion)
{
  const seedRow = db
    .prepare(`SELECT universal_prompt_seeded, custom_prompts_seeded, generator_custom_image_prompt FROM automation_settings WHERE id = 1`)
    .get() as { universal_prompt_seeded?: number; custom_prompts_seeded?: number; generator_custom_image_prompt?: string } | undefined;
  if (seedRow && !seedRow.universal_prompt_seeded) {
    if (!String(seedRow.generator_custom_image_prompt || '').trim()) {
      db.prepare(
        `UPDATE automation_settings SET generator_custom_image_prompt = ?, universal_prompt_seeded = 1 WHERE id = 1`
      ).run(clampCustomImagePrompt(UNIVERSAL_PLANNER_IMAGE_PROMPT));
    } else {
      db.prepare(`UPDATE automation_settings SET universal_prompt_seeded = 1 WHERE id = 1`).run();
    }
  }
  if (seedRow && !seedRow.custom_prompts_seeded) {
    const existingCountRow = db.prepare(`SELECT COUNT(*) AS count FROM custom_prompts`).get() as { count: number };
    if (Number(existingCountRow?.count ?? 0) === 0) {
      db.prepare(
        `INSERT INTO custom_prompts (name, prompt_text, is_builtin) VALUES (?, ?, 1)`
      ).run('Universal AI Planner Image Generation Prompt', clampCustomImagePrompt(UNIVERSAL_PLANNER_IMAGE_PROMPT));
    }
    db.prepare(`UPDATE automation_settings SET custom_prompts_seeded = 1 WHERE id = 1`).run();
  }
}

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
  const rawFormat = String(row.pdf_format || 'auto');
  const pdfFormat: PdfPresentationFormat =
    rawFormat === 'hyperlinked_tablet' || rawFormat === 'printable_paper' ? rawFormat : 'auto';
  return {
    id: Number(row.id),
    name: String(row.name),
    etsyUrl: String(row.etsy_url),
    description: String(row.description),
    images: rawImages.map((img) => (img.startsWith('/media/') ? signMediaUrl(img) : img)),
    pdfPages: rawPdfPages.map((img) => (img.startsWith('/media/') ? signMediaUrl(img) : img)),
    pdfFileName: row.pdf_file_name ? String(row.pdf_file_name) : null,
    pdfFormat,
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

export function getActiveProductsOrdered(): EtsyProduct[] {
  const rows = db
    .prepare(`SELECT * FROM products WHERE is_active = 1 ORDER BY id ASC`)
    .all() as Record<string, unknown>[];
  return rows.map(mapProductRow);
}

export function getRotationCycleState(): {
  usedInCycleIds: number[];
  lastRotatedProductId: number | null;
  activeProducts: EtsyProduct[];
} {
  const activeProducts = getActiveProductsOrdered();
  const row = db
    .prepare(`SELECT rotation_cycle_used_ids_json, last_rotated_product_id FROM automation_settings WHERE id = 1`)
    .get() as { rotation_cycle_used_ids_json?: string; last_rotated_product_id?: number | null } | undefined;

  const parsedUsed = safeJsonParse<unknown[]>(row?.rotation_cycle_used_ids_json, [])
    .map((id) => Number(id))
    .filter((id) => Number.isFinite(id) && id > 0);

  let lastRotatedProductId =
    row?.last_rotated_product_id !== null &&
    row?.last_rotated_product_id !== undefined &&
    Number(row.last_rotated_product_id) > 0
      ? Number(row.last_rotated_product_id)
      : null;

  // Bootstrap from existing history once if rotation columns were just added
  if (lastRotatedProductId === null && activeProducts.length > 0) {
    const recent = db
      .prepare(
        `SELECT id FROM products
         WHERE is_active = 1 AND last_promoted_at IS NOT NULL
         ORDER BY last_promoted_at DESC, id DESC
         LIMIT 1`
      )
      .get() as { id?: number } | undefined;
    if (recent?.id) {
      lastRotatedProductId = Number(recent.id);
    }
  }

  return {
    usedInCycleIds: parsedUsed,
    lastRotatedProductId,
    activeProducts,
  };
}

export function recordPdfRotationAdvance(productId: number): {
  usedInCycleIds: number[];
  cycleRepeated: boolean;
} {
  const state = getRotationCycleState();
  const comp = computeNextCycleCandidates(
    state.activeProducts,
    state.usedInCycleIds,
    state.lastRotatedProductId
  );
  const usedBefore = comp ? comp.usedBefore : [];
  const nextUsed = Array.from(new Set([...usedBefore, productId]));
  const cycleRepeated = Boolean(comp?.cycleRepeated);

  db.prepare(
    `UPDATE automation_settings
     SET rotation_cycle_used_ids_json = ?,
         last_rotated_product_id = ?
     WHERE id = 1`
  ).run(JSON.stringify(nextUsed), productId);

  return {
    usedInCycleIds: nextUsed,
    cycleRepeated,
  };
}

export function resetPdfRotationCycle(): void {
  db.prepare(
    `UPDATE automation_settings
     SET rotation_cycle_used_ids_json = '[]',
         last_rotated_product_id = NULL
     WHERE id = 1`
  ).run();
}

export function getRotationQueue(): EtsyProduct[] {
  const state = getRotationCycleState();
  return getOrderedCycleQueue(state.activeProducts, state.usedInCycleIds, state.lastRotatedProductId).queue;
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

const DEFAULT_SPREAD_TIMES_PKT = ['11:00', '16:00', '21:00'];

export function normalizeRunTimesPkt(raw?: unknown): string[] {
  const arr = Array.isArray(raw) ? raw : [];
  return [0, 1, 2].map((idx) => {
    const val = typeof arr[idx] === 'string' ? arr[idx].trim() : '';
    return /^\d{2}:\d{2}$/.test(val) ? val : DEFAULT_SPREAD_TIMES_PKT[idx];
  });
}

function parseSlotRecord(raw: unknown, todayStr: string): number[] {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw) as { dateStr?: string; completedSlots?: unknown[] };
    if (parsed.dateStr !== todayStr || !Array.isArray(parsed.completedSlots)) return [];
    return Array.from(
      new Set(
        parsed.completedSlots
          .map((n) => Number(n))
          .filter((n) => Number.isInteger(n) && n >= 0 && n <= 2)
      )
    );
  } catch {
    return [];
  }
}

export function normalizeScheduledDate(raw?: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return trimmed;
}

function parseDateParts(dateStr: string): { year: number; monthIndex: number; day: number } {
  const [y, m, d] = dateStr.split('-').map(Number);
  return { year: y, monthIndex: m - 1, day: d };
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

export function computeNextScheduledAtForSettings(params: {
  enabled: boolean;
  scheduleTimingMode: ScheduleTimingMode;
  scheduledDate?: string | null;
  scheduleDateMode?: ScheduleDateMode;
  runTimePkt: string;
  runTimesPkt: string[];
  pinsPerDay: 2 | 3;
  lastRunDate: string | null;
  todayCompletedSlots: number[];
}): string | null {
  if (!params.enabled) return null;

  const now = new Date();
  const pktNow = getPktNowParts(now);
  const scheduledDate = params.scheduledDate || null;
  const dateMode: ScheduleDateMode = params.scheduleDateMode === 'single_date' ? 'single_date' : 'daily_from_date';

  if (scheduledDate && dateMode === 'single_date') {
    if (scheduledDate < pktNow.dateStr || params.lastRunDate === scheduledDate) {
      return null;
    }
  }

  const effectiveStartDate = scheduledDate && scheduledDate > pktNow.dateStr ? scheduledDate : pktNow.dateStr;
  const startParts = parseDateParts(effectiveStartDate);

  if (params.scheduleTimingMode !== 'spread_times') {
    const parts = params.runTimePkt.split(':');
    const hour = Number(parts[0] ?? 19);
    const minute = Number(parts[1] ?? 0);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;

    const candidate = new Date(
      Date.UTC(startParts.year, startParts.monthIndex, startParts.day, hour - 5, minute, 0)
    );
    if (effectiveStartDate > pktNow.dateStr) {
      return candidate.toISOString();
    }
    if (params.lastRunDate === pktNow.dateStr || candidate.getTime() <= now.getTime()) {
      if (scheduledDate && dateMode === 'single_date') {
        return null;
      }
      candidate.setUTCDate(candidate.getUTCDate() + 1);
    }
    return candidate.toISOString();
  }

  const completedSet = new Set(params.todayCompletedSlots);
  const activeSlots = params.runTimesPkt.slice(0, params.pinsPerDay);

  const parsedSlots = activeSlots
    .map((timeStr, idx) => {
      const [hStr, mStr] = timeStr.split(':');
      const h = Number(hStr);
      const m = Number(mStr);
      if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
      const startTs = Date.UTC(startParts.year, startParts.monthIndex, startParts.day, h - 5, m, 0);
      return { idx, h, m, startTs };
    })
    .filter((s): s is { idx: number; h: number; m: number; startTs: number } => Boolean(s))
    .sort((a, b) => a.startTs - b.startTs);

  if (parsedSlots.length === 0) return null;

  if (effectiveStartDate > pktNow.dateStr) {
    return new Date(parsedSlots[0].startTs).toISOString();
  }

  const nextRemainingToday = parsedSlots.find(
    (s) => !completedSet.has(s.idx) && s.startTs > now.getTime()
  );
  if (nextRemainingToday) {
    return new Date(nextRemainingToday.startTs).toISOString();
  }

  if (scheduledDate && dateMode === 'single_date') {
    return null;
  }

  const earliest = parsedSlots[0];
  const tomorrow = new Date(Date.UTC(pktNow.year, pktNow.monthIndex, pktNow.day + 1, earliest.h - 5, earliest.m, 0));
  return tomorrow.toISOString();
}

export function getAutomationSettings(): AutomationSettings {
  const row = db.prepare(`SELECT * FROM automation_settings WHERE id = 1`).get() as Record<string, unknown>;
  const enabled = Boolean(row.enabled);
  const pinsPerDay: 2 | 3 = Number(row.pins_per_day) === 3 ? 3 : 2;
  const runTimeUtc = String(row.run_time_utc || '19:00');
  const scheduleTimingMode: ScheduleTimingMode =
    String(row.schedule_timing_mode || '') === 'spread_times' ? 'spread_times' : 'single_batch';
  const scheduledDate = normalizeScheduledDate(row.scheduled_date);
  const scheduleDateMode: ScheduleDateMode =
    String(row.schedule_date_mode || '') === 'single_date' ? 'single_date' : 'daily_from_date';
  const runTimesPkt = normalizeRunTimesPkt(safeJsonParse<unknown[]>(row.run_times_pkt_json as string, DEFAULT_SPREAD_TIMES_PKT));
  const pktNow = getPktNowParts();
  const todayCompletedSlots = parseSlotRecord(row.last_run_slots_json as string | undefined, pktNow.dateStr);
  const lastRunDate = row.last_run_date ? String(row.last_run_date) : null;
  const nextScheduledAt = computeNextScheduledAtForSettings({
    enabled,
    scheduleTimingMode,
    scheduledDate,
    scheduleDateMode,
    runTimePkt: runTimeUtc,
    runTimesPkt,
    pinsPerDay,
    lastRunDate,
    todayCompletedSlots,
  });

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
    pinsPerDay,
    scheduleTimingMode,
    scheduledDate,
    scheduleDateMode,
    runTimeUtc,
    runTimesPkt,
    todayCompletedSlots,
    timezoneLabel: String(row.timezone_label || 'PKT'),
    publishingMode: (row.publishing_mode as PublishingMode) === 'auto' ? 'auto' : 'manual',
    autoPublishConfirmed: Boolean(row.auto_publish_confirmed),
    preferredImageMode,
    boardSelectionMode,
    autoQualityCheck: row.auto_quality_check === undefined ? true : Boolean(row.auto_quality_check),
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
    customImagePrompt: row.custom_image_prompt ? String(row.custom_image_prompt) : '',
    generatorCustomImagePrompt: row.generator_custom_image_prompt ? String(row.generator_custom_image_prompt) : '',
    scheduledProductId:
      row.scheduled_product_id !== null && row.scheduled_product_id !== undefined && Number(row.scheduled_product_id) > 0
        ? Number(row.scheduled_product_id)
        : null,
    rotationCycleUsedIds: safeJsonParse<unknown[]>(row.rotation_cycle_used_ids_json as string, [])
      .map((id) => Number(id))
      .filter((id) => Number.isFinite(id) && id > 0),
    lastRotatedProductId:
      row.last_rotated_product_id !== null &&
      row.last_rotated_product_id !== undefined &&
      Number(row.last_rotated_product_id) > 0
        ? Number(row.last_rotated_product_id)
        : null,
  };
}

export function recordScheduleSlotCompletion(
  slotIndex: number,
  pinsPerDay: 2 | 3,
  summary: string
): AutomationSettings {
  const current = getAutomationSettings();
  const pktNow = getPktNowParts();
  const existing = current.todayCompletedSlots ?? [];
  const completedSlots = Array.from(new Set([...existing, slotIndex])).sort((a, b) => a - b);
  const allDoneToday = completedSlots.length >= pinsPerDay;
  const nextLastRunDate = allDoneToday ? pktNow.dateStr : current.lastRunDate;

  const isSingleDateDone =
    allDoneToday &&
    current.scheduleDateMode === 'single_date' &&
    Boolean(current.scheduledDate) &&
    current.scheduledDate === pktNow.dateStr;
  const nextEnabled = isSingleDateDone ? false : current.enabled;
  const finalSummary = isSingleDateDone
    ? `${summary} (One-time scheduled date ${current.scheduledDate} completed — scheduler paused.)`
    : summary;

  const nextScheduledAt = computeNextScheduledAtForSettings({
    enabled: nextEnabled,
    scheduleTimingMode: current.scheduleTimingMode ?? 'single_batch',
    scheduledDate: current.scheduledDate,
    scheduleDateMode: current.scheduleDateMode,
    runTimePkt: current.runTimeUtc,
    runTimesPkt: current.runTimesPkt ?? DEFAULT_SPREAD_TIMES_PKT,
    pinsPerDay,
    lastRunDate: nextLastRunDate,
    todayCompletedSlots: completedSlots,
  });

  db.prepare(
    `UPDATE automation_settings
     SET enabled = ?,
         last_run_at = datetime('now'),
         last_run_date = ?,
         last_run_summary = ?,
         last_run_slots_json = ?,
         next_scheduled_at = ?
     WHERE id = 1`
  ).run(
    nextEnabled ? 1 : 0,
    nextLastRunDate,
    finalSummary,
    JSON.stringify({ dateStr: pktNow.dateStr, completedSlots }),
    nextScheduledAt
  );

  return getAutomationSettings();
}

export function updateAutomationSettings(patch: Partial<{
  enabled: boolean;
  pinsPerDay: 2 | 3;
  scheduleTimingMode: ScheduleTimingMode;
  scheduledDate: string | null;
  scheduleDateMode: ScheduleDateMode;
  runTimeUtc: string;
  runTimesPkt: string[];
  timezoneLabel: string;
  publishingMode: PublishingMode;
  autoPublishConfirmed: boolean;
  preferredImageMode: ImageSourceMode;
  boardSelectionMode: BoardSelectionMode;
  autoQualityCheck: boolean;
  cloudflareModel: string;
  pollinationsModel: string;
  customImagePrompt: string | null;
  generatorCustomImagePrompt: string | null;
  scheduledProductId: number | null;
}>): AutomationSettings {
  const current = getAutomationSettings();
  const nextEnabled = patch.enabled !== undefined ? patch.enabled : current.enabled;
  const nextPinsPerDay = patch.pinsPerDay === 3 ? 3 : patch.pinsPerDay === 2 ? 2 : current.pinsPerDay;
  const nextTimingMode: ScheduleTimingMode =
    patch.scheduleTimingMode === 'spread_times'
      ? 'spread_times'
      : patch.scheduleTimingMode === 'single_batch'
      ? 'single_batch'
      : current.scheduleTimingMode ?? 'single_batch';
  const nextScheduledDate =
    patch.scheduledDate === null || patch.scheduledDate === ''
      ? null
      : patch.scheduledDate !== undefined
      ? normalizeScheduledDate(patch.scheduledDate)
      : current.scheduledDate ?? null;
  const nextDateMode: ScheduleDateMode =
    patch.scheduleDateMode === 'single_date'
      ? 'single_date'
      : patch.scheduleDateMode === 'daily_from_date'
      ? 'daily_from_date'
      : current.scheduleDateMode ?? 'daily_from_date';
  const nextRunTime = patch.runTimeUtc && /^\d{2}:\d{2}$/.test(patch.runTimeUtc) ? patch.runTimeUtc : current.runTimeUtc;
  const nextRunTimesPkt =
    patch.runTimesPkt !== undefined
      ? normalizeRunTimesPkt(patch.runTimesPkt)
      : normalizeRunTimesPkt(current.runTimesPkt);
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
  const nextCustomImagePrompt =
    patch.customImagePrompt === null
      ? ''
      : typeof patch.customImagePrompt === 'string'
      ? clampCustomImagePrompt(patch.customImagePrompt)
      : current.customImagePrompt ?? '';
  const nextGeneratorCustomImagePrompt =
    patch.generatorCustomImagePrompt === null
      ? ''
      : typeof patch.generatorCustomImagePrompt === 'string'
      ? clampCustomImagePrompt(patch.generatorCustomImagePrompt)
      : current.generatorCustomImagePrompt ?? '';
  const nextScheduledProductId =
    patch.scheduledProductId === null
      ? null
      : typeof patch.scheduledProductId === 'number' && Number.isFinite(patch.scheduledProductId) && patch.scheduledProductId > 0
      ? Math.trunc(patch.scheduledProductId)
      : current.scheduledProductId ?? null;
  const nextAutoQualityCheck =
    patch.autoQualityCheck !== undefined ? Boolean(patch.autoQualityCheck) : (current.autoQualityCheck ?? true);

  const pktNow = getPktNowParts();
  let nextCompletedSlots = (current.todayCompletedSlots ?? []).filter((idx) => idx < nextPinsPerDay);

  const timingEdited =
    patch.scheduleTimingMode !== undefined ||
    patch.runTimesPkt !== undefined ||
    patch.pinsPerDay !== undefined ||
    patch.scheduledDate !== undefined ||
    patch.scheduleDateMode !== undefined ||
    (patch.enabled === true && !current.enabled);

  const singleBatchTimeEdited =
    patch.runTimeUtc !== undefined ||
    patch.scheduleTimingMode !== undefined ||
    patch.scheduledDate !== undefined ||
    patch.scheduleDateMode !== undefined ||
    (patch.enabled === true && !current.enabled);

  let nextLastRunDate = current.lastRunDate;
  if (nextScheduledDate && nextScheduledDate > pktNow.dateStr) {
    nextCompletedSlots = [];
    if (nextLastRunDate === pktNow.dateStr) {
      nextLastRunDate = null;
    }
  } else if (nextTimingMode === 'spread_times' && timingEdited) {
    const kept = new Set<number>(
      patch.runTimesPkt !== undefined || patch.scheduleTimingMode === 'spread_times' ? [] : nextCompletedSlots
    );
    nextRunTimesPkt.slice(0, nextPinsPerDay).forEach((timeStr, idx) => {
      const [hStr, mStr] = timeStr.split(':');
      const slotMinutes = Number(hStr) * 60 + Number(mStr);
      if (Number.isFinite(slotMinutes) && slotMinutes < pktNow.totalMinutes - 10) {
        kept.add(idx);
      }
    });
    nextCompletedSlots = Array.from(kept).sort((a, b) => a - b);
    if (nextCompletedSlots.length < nextPinsPerDay && nextLastRunDate === pktNow.dateStr) {
      nextLastRunDate = null;
    }
  } else if (nextTimingMode === 'single_batch' && singleBatchTimeEdited) {
    const [targetHStr, targetMStr] = nextRunTime.split(':');
    const targetMinutes = Number(targetHStr) * 60 + Number(targetMStr);
    if (Number.isFinite(targetMinutes) && targetMinutes >= pktNow.totalMinutes - 10) {
      nextLastRunDate = null;
      nextCompletedSlots = [];
    }
  }

  const nextScheduledAt = computeNextScheduledAtForSettings({
    enabled: nextEnabled,
    scheduleTimingMode: nextTimingMode,
    scheduledDate: nextScheduledDate,
    scheduleDateMode: nextDateMode,
    runTimePkt: nextRunTime,
    runTimesPkt: nextRunTimesPkt,
    pinsPerDay: nextPinsPerDay,
    lastRunDate: nextLastRunDate,
    todayCompletedSlots: nextCompletedSlots,
  });

  db.prepare(
    `UPDATE automation_settings
     SET enabled = ?,
         pins_per_day = ?,
         schedule_timing_mode = ?,
         scheduled_date = ?,
         schedule_date_mode = ?,
         run_time_utc = ?,
         run_times_pkt_json = ?,
         last_run_date = ?,
         last_run_slots_json = ?,
         timezone_label = ?,
         publishing_mode = ?,
         auto_publish_confirmed = ?,
         preferred_image_mode = ?,
         board_selection_mode = ?,
         auto_quality_check = ?,
         cloudflare_model = ?,
         pollinations_model = ?,
         custom_image_prompt = ?,
         generator_custom_image_prompt = ?,
         scheduled_product_id = ?,
         next_scheduled_at = ?
     WHERE id = 1`
  ).run(
    nextEnabled ? 1 : 0,
    nextPinsPerDay,
    nextTimingMode,
    nextScheduledDate,
    nextDateMode,
    nextRunTime,
    JSON.stringify(nextRunTimesPkt),
    nextLastRunDate,
    JSON.stringify({ dateStr: pktNow.dateStr, completedSlots: nextCompletedSlots }),
    nextTz,
    nextMode,
    nextConfirmed ? 1 : 0,
    nextImageMode,
    nextBoardMode,
    nextAutoQualityCheck ? 1 : 0,
    nextCloudflareModel,
    nextPollinationsModel,
    nextCustomImagePrompt,
    nextGeneratorCustomImagePrompt,
    nextScheduledProductId,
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

  const cycleState = getRotationCycleState();
  const cycleView = getOrderedCycleQueue(
    cycleState.activeProducts,
    cycleState.usedInCycleIds,
    cycleState.lastRotatedProductId
  );
  const rotationQueue = cycleView.queue;
  const settings = getAutomationSettings();
  const authRow = db.prepare(`SELECT access_token, selected_board_name FROM pinterest_auth WHERE id = 1`).get() as {
    access_token: string | null;
    selected_board_name: string | null;
  };

  const scheduledProduct = settings.scheduledProductId ? getProductById(settings.scheduledProductId) : null;
  const nextProduct = scheduledProduct ?? (rotationQueue.length > 0 ? rotationQueue[0] : null);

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
      nextProduct,
    },
    rotationQueue,
    rotationCycleUsedIds: cycleView.usedInCycleIds,
    lastRotatedProductId: cycleState.lastRotatedProductId,
    recentActivity: listHistory(10),
    pinterestConnected: Boolean(authRow?.access_token),
    selectedBoardName: authRow?.selected_board_name || null,
  };
}

function mapCustomPromptRow(row: Record<string, unknown>): CustomImagePromptPreset {
  return {
    id: Number(row.id),
    name: String(row.name),
    promptText: String(row.prompt_text),
    isBuiltin: Boolean(row.is_builtin),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function listCustomPrompts(): CustomImagePromptPreset[] {
  const rows = db
    .prepare(`SELECT * FROM custom_prompts ORDER BY is_builtin DESC, id ASC`)
    .all() as Record<string, unknown>[];
  return rows.map(mapCustomPromptRow);
}

export function createCustomPrompt(name: string, promptText: string): CustomImagePromptPreset {
  const cleanName = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const cleanText = clampCustomImagePrompt(promptText);
  if (!cleanName || !cleanText) {
    throw new Error('Prompt name and text are required.');
  }
  const info = db
    .prepare(`INSERT INTO custom_prompts (name, prompt_text, is_builtin) VALUES (?, ?, 0)`)
    .run(cleanName, cleanText);
  const row = db.prepare(`SELECT * FROM custom_prompts WHERE id = ?`).get(Number(info.lastInsertRowid)) as Record<
    string,
    unknown
  >;
  return mapCustomPromptRow(row);
}

export function updateCustomPrompt(
  id: number,
  patch: { name?: string; promptText?: string }
): CustomImagePromptPreset | null {
  const existing = db.prepare(`SELECT * FROM custom_prompts WHERE id = ?`).get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) return null;

  const nextName =
    patch.name !== undefined
      ? String(patch.name).replace(/\s+/g, ' ').trim().slice(0, 80)
      : String(existing.name);
  const nextText =
    patch.promptText !== undefined ? clampCustomImagePrompt(patch.promptText) : String(existing.prompt_text);

  if (!nextName || !nextText) {
    throw new Error('Prompt name and text cannot be empty.');
  }

  db.prepare(
    `UPDATE custom_prompts SET name = ?, prompt_text = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(nextName, nextText, id);
  const updated = db.prepare(`SELECT * FROM custom_prompts WHERE id = ?`).get(id) as Record<string, unknown>;
  return mapCustomPromptRow(updated);
}

export function deleteCustomPrompt(id: number): boolean {
  const info = db.prepare(`DELETE FROM custom_prompts WHERE id = ?`).run(id);
  return info.changes > 0;
}
