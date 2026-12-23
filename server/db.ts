import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import type {
  AutomationSettings,
  BoardSelectionMode,
  DashboardSummary,
  EtsyProduct,
  GeneratedPin,
  HistoryEntry,
  ImageSourceMode,
  PdfPresentationFormat,
  PhotoBoardMatchingMode,
  PhotoPinFramingMode,
  PhotoPinStatus,
  PhotoRotationCampaign,
  PhotoRotationOrder,
  PinStatus,
  PublishingMode,
  ScheduleDateMode,
  ScheduleTimingMode,
  ScheduledPhotoPin,
} from '../src/types.ts';
import {
  clampCustomImagePrompt,
  LEGACY_UNIVERSAL_PLANNER_IMAGE_PROMPT,
  UNIVERSAL_PLANNER_IMAGE_PROMPT,
} from '../src/promptLimits.ts';
import {
  DEFAULT_TIMEZONE,
  getNowPartsInZone,
  resolveIanaTimeZone,
  zonedWallTimeToUtcDate,
} from '../src/timezones.ts';
import { getEffectiveCronKey, signMediaUrl } from './auth.ts';
import { buildOrderedActiveProducts, computeNextCycleCandidates, getOrderedCycleQueue } from './pdfRotationGuard.ts';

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

interface DbStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
}

interface AppDatabase {
  pragma(source: string): unknown;
  exec(source: string): unknown;
  transaction<T extends (...args: unknown[]) => unknown>(fn: T): T;
  prepare(sql: string): DbStatement;
}

// MOCKED fallback — in-memory store used only if native better-sqlite3 cannot load
function nowSql(): string {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

function splitSqlAssignments(setClause: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < setClause.length; i++) {
    const ch = setClause[i];
    if (ch === "'" && setClause[i - 1] !== '\\') {
      inQuotes = !inQuotes;
    }
    if (ch === ',' && !inQuotes) {
      if (current.trim()) parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function applySetAssignments(row: Record<string, unknown>, setClause: string, params: unknown[]): number {
  let paramIdx = 0;
  for (const assignment of splitSqlAssignments(setClause)) {
    const eqIdx = assignment.indexOf('=');
    if (eqIdx === -1) continue;
    const col = assignment.slice(0, eqIdx).trim();
    const expr = assignment.slice(eqIdx + 1).trim();
    if (expr === '?') {
      row[col] = params[paramIdx++];
    } else if (/^null$/i.test(expr)) {
      row[col] = null;
    } else if (/^datetime\('now'\)$/i.test(expr)) {
      row[col] = nowSql();
    } else if (/^promotion_count\s*\+\s*1$/i.test(expr)) {
      row[col] = Number(row[col] ?? 0) + 1;
    } else if (expr.startsWith("'") && expr.endsWith("'")) {
      row[col] = expr.slice(1, -1);
    } else if (/^-?\d+(\.\d+)?$/.test(expr)) {
      row[col] = Number(expr);
    }
  }
  return paramIdx;
}

function createInMemoryDb(): AppDatabase {
  console.warn('[AI Studio] SQLite unavailable — using in-memory store (data resets on container sleep)');
  let nextProductId = 1;
  let nextPinId = 1;
  let nextHistoryId = 1;
  let nextPhotoPinId = 1;
  let nextPhotoRotationId = 1;

  const products: Record<string, unknown>[] = [];
  const pins: Record<string, unknown>[] = [];
  const pinHistory: Record<string, unknown>[] = [];
  const scheduledPhotoPins: Record<string, unknown>[] = [];
  const photoRotationCampaigns: Record<string, unknown>[] = [];
  const oauthStates = new Map<string, { state: string; redirect_uri: string; created_at_ms: number }>();

  const automationSettings: Record<string, unknown> = {
    id: 1,
    enabled: 0,
    pins_per_day: 2,
    run_time_utc: '19:00',
    timezone_label: 'PKT',
    publishing_mode: 'manual',
    auto_publish_confirmed: 0,
    preferred_image_mode: 'editorial_composite',
    last_run_at: null,
    last_run_date: null,
    last_run_summary: null,
    next_scheduled_at: null,
    cron_key: null,
    board_selection_mode: 'smart',
    cloudflare_model: '',
    pollinations_model: '',
    scheduled_product_id: null,
    auto_quality_check: 1,
    rotation_cycle_used_ids_json: '[]',
    last_rotated_product_id: null,
    rotation_order_ids_json: '[]',
    schedule_timing_mode: 'single_batch',
    run_times_pkt_json: '["11:00","16:00","21:00"]',
    last_run_slots_json: '{}',
    scheduled_date: null,
    schedule_date_mode: 'daily_from_date',
    custom_image_prompt: clampCustomImagePrompt(UNIVERSAL_PLANNER_IMAGE_PROMPT),
    generator_custom_image_prompt: clampCustomImagePrompt(UNIVERSAL_PLANNER_IMAGE_PROMPT),
    universal_prompt_seeded: 1,
    universal_prompt_v2_seeded: 1,
    universal_prompt_v3_seeded: 1,
    universal_prompt_v4_seeded: 1,
    universal_prompt_v5_seeded: 1,
  };

  const adminAuth: Record<string, unknown> = {
    id: 1,
    password_hash: null,
    password_salt: null,
    created_at: nowSql(),
    updated_at: null,
  };

  const pinterestAuth: Record<string, unknown> = {
    id: 1,
    access_token: null,
    refresh_token: null,
    expires_at: null,
    token_type: null,
    scope: null,
    username: null,
    account_type: null,
    profile_image: null,
    selected_board_id: null,
    selected_board_name: null,
    last_error: null,
    updated_at: null,
  };

  return {
    pragma: () => undefined,
    exec: () => undefined,
    transaction<T extends (...args: unknown[]) => unknown>(fn: T): T {
      return ((...args: unknown[]) => fn(...args)) as T;
    },
    prepare(rawSql: string): DbStatement {
      const sql = rawSql.replace(/\s+/g, ' ').trim();
      return {
        get(...params: unknown[]) {
          if (/^SELECT password_hash, password_salt FROM admin_auth WHERE id = 1$/i.test(sql)) {
            return { password_hash: adminAuth.password_hash, password_salt: adminAuth.password_salt };
          }
          if (/^SELECT password_hash FROM admin_auth WHERE id = 1$/i.test(sql)) {
            return { password_hash: adminAuth.password_hash };
          }
          if (/^SELECT cron_key FROM automation_settings WHERE id = 1$/i.test(sql)) {
            return { cron_key: automationSettings.cron_key };
          }
          if (/^SELECT universal_prompt_seeded, generator_custom_image_prompt FROM automation_settings WHERE id = 1$/i.test(sql)) {
            return {
              universal_prompt_seeded: automationSettings.universal_prompt_seeded,
              generator_custom_image_prompt: automationSettings.generator_custom_image_prompt,
            };
          }
          if (/^SELECT universal_prompt_v2_seeded, generator_custom_image_prompt FROM automation_settings WHERE id = 1$/i.test(sql)) {
            return {
              universal_prompt_v2_seeded: automationSettings.universal_prompt_v2_seeded,
              generator_custom_image_prompt: automationSettings.generator_custom_image_prompt,
            };
          }
          if (/^SELECT run_time_utc, timezone_label FROM automation_settings WHERE id = 1$/i.test(sql)) {
            return {
              run_time_utc: automationSettings.run_time_utc,
              timezone_label: automationSettings.timezone_label,
            };
          }
          if (/^SELECT rotation_cycle_used_ids_json, last_rotated_product_id, rotation_order_ids_json FROM automation_settings WHERE id = 1$/i.test(sql)) {
            return {
              rotation_cycle_used_ids_json: automationSettings.rotation_cycle_used_ids_json,
              last_rotated_product_id: automationSettings.last_rotated_product_id,
              rotation_order_ids_json: automationSettings.rotation_order_ids_json,
            };
          }
          if (/^SELECT \* FROM automation_settings WHERE id = 1$/i.test(sql)) {
            return { ...automationSettings };
          }
          if (/^SELECT access_token, selected_board_name FROM pinterest_auth WHERE id = 1$/i.test(sql)) {
            return {
              access_token: pinterestAuth.access_token,
              selected_board_name: pinterestAuth.selected_board_name,
            };
          }
          if (/^SELECT \* FROM pinterest_auth WHERE id = 1$/i.test(sql)) {
            return { ...pinterestAuth };
          }
          if (/^SELECT state, redirect_uri FROM oauth_states WHERE state = \?/i.test(sql)) {
            const state = String(params[0] ?? '');
            const entry = oauthStates.get(state);
            if (!entry || Date.now() - entry.created_at_ms > 15 * 60 * 1000) return undefined;
            return { state: entry.state, redirect_uri: entry.redirect_uri };
          }
          if (/^SELECT \* FROM products WHERE id = \?$/i.test(sql)) {
            const id = Number(params[0]);
            const row = products.find((p) => Number(p.id) === id);
            return row ? { ...row } : undefined;
          }
          if (/^SELECT id FROM products WHERE is_active = 1 AND last_promoted_at IS NOT NULL/i.test(sql)) {
            const active = products
              .filter((p) => Number(p.is_active) === 1 && p.last_promoted_at)
              .sort(
                (a, b) =>
                  String(b.last_promoted_at).localeCompare(String(a.last_promoted_at)) ||
                  Number(b.id) - Number(a.id)
              );
            return active[0] ? { id: active[0].id } : undefined;
          }
          if (/^SELECT \* FROM pins WHERE id = \?$/i.test(sql)) {
            const id = Number(params[0]);
            const row = pins.find((p) => Number(p.id) === id);
            return row ? { ...row } : undefined;
          }
          if (/^SELECT COUNT\(\*\) AS count FROM products WHERE is_active = 1$/i.test(sql)) {
            return { count: products.filter((p) => Number(p.is_active) === 1).length };
          }
          if (/^SELECT COUNT\(\*\) AS count FROM products WHERE promotion_count > 0$/i.test(sql)) {
            return { count: products.filter((p) => Number(p.promotion_count ?? 0) > 0).length };
          }
          if (/^SELECT COUNT\(\*\) AS count FROM products$/i.test(sql)) {
            return { count: products.length };
          }
          if (/^SELECT COUNT\(\*\) AS count FROM pins WHERE status = 'published'$/i.test(sql)) {
            return { count: pins.filter((p) => p.status === 'published').length };
          }
          if (/^SELECT COUNT\(\*\) AS count FROM pins WHERE status = 'pending_approval'$/i.test(sql)) {
            return { count: pins.filter((p) => p.status === 'pending_approval').length };
          }
          if (/^SELECT COUNT\(\*\) AS count FROM pins$/i.test(sql)) {
            return { count: pins.length };
          }
          if (/^SELECT COUNT\(\*\) AS count FROM scheduled_photo_pins WHERE status = 'published'$/i.test(sql)) {
            return { count: scheduledPhotoPins.filter((p) => p.status === 'published').length };
          }
          if (/^SELECT COUNT\(\*\) AS count FROM scheduled_photo_pins$/i.test(sql)) {
            return { count: scheduledPhotoPins.length };
          }
          if (/^SELECT \* FROM scheduled_photo_pins WHERE id = \?$/i.test(sql)) {
            const id = Number(params[0]);
            const row = scheduledPhotoPins.find((p) => Number(p.id) === id);
            return row ? { ...row } : undefined;
          }
          if (/^SELECT \* FROM photo_rotation_campaigns WHERE id = \?$/i.test(sql)) {
            const id = Number(params[0]);
            const row = photoRotationCampaigns.find((c) => Number(c.id) === id);
            return row ? { ...row } : undefined;
          }
          return null;
        },
        all(...params: unknown[]) {
          if (/^SELECT \* FROM products ORDER BY created_at DESC, id DESC$/i.test(sql)) {
            return [...products]
              .sort(
                (a, b) =>
                  String(b.created_at).localeCompare(String(a.created_at)) || Number(b.id) - Number(a.id)
              )
              .map((r) => ({ ...r }));
          }
          if (/^SELECT \* FROM products WHERE is_active = 1 ORDER BY id ASC$/i.test(sql)) {
            return products
              .filter((p) => Number(p.is_active) === 1)
              .sort((a, b) => Number(a.id) - Number(b.id))
              .map((r) => ({ ...r }));
          }
          if (/^SELECT seo_title, concept_name, content_hash, source_page_label FROM pins WHERE product_id = \?/i.test(sql)) {
            const productId = Number(params[0]);
            return pins
              .filter((p) => Number(p.product_id) === productId)
              .sort((a, b) => Number(b.id) - Number(a.id))
              .slice(0, 80)
              .map((p) => ({
                seo_title: p.seo_title,
                concept_name: p.concept_name,
                content_hash: p.content_hash,
                source_page_label: p.source_page_label,
              }));
          }
          if (/^SELECT \* FROM pins\b/i.test(sql)) {
            let idx = 0;
            let filtered = [...pins];
            if (sql.includes('status = ?')) {
              const status = String(params[idx++] ?? '');
              filtered = filtered.filter((p) => p.status === status);
            }
            if (sql.includes('product_id = ?')) {
              const pid = Number(params[idx++]);
              filtered = filtered.filter((p) => Number(p.product_id) === pid);
            }
            return filtered
              .sort(
                (a, b) =>
                  String(b.created_at).localeCompare(String(a.created_at)) || Number(b.id) - Number(a.id)
              )
              .map((r) => ({ ...r }));
          }
          if (/^SELECT id FROM pins WHERE status IN \(/i.test(sql)) {
            const statuses = new Set(params.map(String));
            return pins
              .filter((p) => statuses.has(String(p.status)))
              .sort((a, b) => Number(a.id) - Number(b.id))
              .map((p) => ({ id: p.id }));
          }
          if (/^SELECT \* FROM pin_history ORDER BY created_at DESC, id DESC LIMIT \?$/i.test(sql)) {
            const limit = Number(params[0] ?? 100);
            return [...pinHistory]
              .sort(
                (a, b) =>
                  String(b.created_at).localeCompare(String(a.created_at)) || Number(b.id) - Number(a.id)
              )
              .slice(0, limit)
              .map((r) => ({ ...r }));
          }
          if (/^SELECT \* FROM scheduled_photo_pins WHERE status = 'scheduled' AND scheduled_at_utc IS NOT NULL AND scheduled_at_utc <= \?/i.test(sql)) {
            const nowIso = String(params[0] ?? '');
            return scheduledPhotoPins
              .filter((p) => p.status === 'scheduled' && p.scheduled_at_utc && String(p.scheduled_at_utc) <= nowIso)
              .sort((a, b) => String(a.scheduled_at_utc).localeCompare(String(b.scheduled_at_utc)) || Number(a.id) - Number(b.id))
              .map((r) => ({ ...r }));
          }
          if (/^SELECT \* FROM scheduled_photo_pins\b/i.test(sql)) {
            let filtered = [...scheduledPhotoPins];
            if (sql.includes('status = ?')) {
              const status = String(params[0] ?? '');
              filtered = filtered.filter((p) => p.status === status);
            }
            return filtered
              .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || Number(b.id) - Number(a.id))
              .map((r) => ({ ...r }));
          }
          if (/^SELECT DISTINCT seo_title FROM scheduled_photo_pins\b/i.test(sql)) {
            const seen = new Set<string>();
            return [...scheduledPhotoPins]
              .sort((a, b) => Number(b.id) - Number(a.id))
              .filter((r) => {
                const t = String(r.seo_title || '').trim();
                if (!t || seen.has(t)) return false;
                seen.add(t);
                return true;
              })
              .map((r) => ({ seo_title: r.seo_title }));
          }
          if (/^SELECT DISTINCT seo_title FROM pins\b/i.test(sql)) {
            const seen = new Set<string>();
            return [...pins]
              .sort((a, b) => Number(b.id) - Number(a.id))
              .filter((r) => {
                const t = String(r.seo_title || '').trim();
                if (!t || seen.has(t)) return false;
                seen.add(t);
                return true;
              })
              .map((r) => ({ seo_title: r.seo_title }));
          }
          if (/^SELECT DISTINCT seo_title FROM pin_history\b/i.test(sql)) {
            const seen = new Set<string>();
            return [...pinHistory]
              .sort((a, b) => Number(b.id) - Number(a.id))
              .filter((r) => {
                const t = String(r.seo_title || '').trim();
                if (!t || seen.has(t)) return false;
                seen.add(t);
                return true;
              })
              .map((r) => ({ seo_title: r.seo_title }));
          }
          if (/^SELECT \* FROM photo_rotation_campaigns WHERE enabled = 1\b/i.test(sql)) {
            return [...photoRotationCampaigns]
              .filter((c) => Number(c.enabled) === 1)
              .sort((a, b) => Number(a.id) - Number(b.id))
              .map((r) => ({ ...r }));
          }
          if (/^SELECT \* FROM photo_rotation_campaigns\b/i.test(sql)) {
            return [...photoRotationCampaigns]
              .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || Number(b.id) - Number(a.id))
              .map((r) => ({ ...r }));
          }
          return [];
        },
        run(...params: unknown[]) {
          if (/^INSERT OR IGNORE INTO (?:automation_settings|pinterest_auth)/i.test(sql)) {
            return { changes: 0, lastInsertRowid: 0 };
          }
          if (/^INSERT INTO admin_auth/i.test(sql)) {
            adminAuth.password_hash = params[0] ?? null;
            adminAuth.password_salt = params[1] ?? null;
            adminAuth.updated_at = nowSql();
            return { changes: 1, lastInsertRowid: 1 };
          }
          if (/^INSERT INTO oauth_states/i.test(sql)) {
            const state = String(params[0] ?? '');
            const redirectUri = String(params[1] ?? '');
            oauthStates.set(state, { state, redirect_uri: redirectUri, created_at_ms: Date.now() });
            return { changes: 1, lastInsertRowid: 0 };
          }
          if (/^DELETE FROM oauth_states WHERE datetime\(created_at\)/i.test(sql)) {
            const cutoff = Date.now() - 15 * 60 * 1000;
            let changes = 0;
            for (const [k, v] of oauthStates.entries()) {
              if (v.created_at_ms < cutoff) {
                oauthStates.delete(k);
                changes++;
              }
            }
            return { changes, lastInsertRowid: 0 };
          }
          if (/^DELETE FROM oauth_states WHERE state = \?$/i.test(sql)) {
            const deleted = oauthStates.delete(String(params[0] ?? ''));
            return { changes: deleted ? 1 : 0, lastInsertRowid: 0 };
          }
          if (/^INSERT INTO products\b/i.test(sql)) {
            const id = nextProductId++;
            const now = nowSql();
            products.push({
              id,
              name: params[0],
              etsy_url: params[1],
              description: params[2],
              images_json: params[3],
              pdf_pages_json: params[4],
              pdf_file_name: params[5],
              pdf_format: params[6],
              target_audience: params[7],
              keywords_json: params[8],
              board_id: params[9],
              board_name: params[10],
              is_active: params[11],
              promotion_count: 0,
              last_promoted_at: null,
              created_at: now,
              updated_at: now,
            });
            return { changes: 1, lastInsertRowid: id };
          }
          if (/^DELETE FROM products WHERE id = \?$/i.test(sql)) {
            const id = Number(params[0]);
            const before = products.length;
            for (let i = products.length - 1; i >= 0; i--) {
              if (Number(products[i].id) === id) products.splice(i, 1);
            }
            for (let i = pins.length - 1; i >= 0; i--) {
              if (Number(pins[i].product_id) === id) pins.splice(i, 1);
            }
            return { changes: before - products.length, lastInsertRowid: 0 };
          }
          if (/^INSERT INTO pins\b/i.test(sql)) {
            const id = nextPinId++;
            pins.push({
              id,
              product_id: params[0],
              product_name: params[1],
              etsy_url: params[2],
              concept_index: params[3],
              concept_name: params[4],
              concept_angle: params[5],
              visual_prompt: params[6],
              headline_overlay: params[7],
              subheadline_overlay: params[8],
              seo_title: params[9],
              seo_description: params[10],
              keywords_json: params[11],
              hashtags_json: params[12],
              content_hash: params[13],
              image_path: params[14],
              image_mode: params[15],
              source_page_label: params[16],
              style_name: params[17],
              status: params[18],
              board_id: params[19],
              board_name: params[20],
              generation_batch_id: params[21],
              selling_points_json: params[22],
              pinterest_pin_id: null,
              pinterest_url: null,
              publish_error: null,
              created_at: nowSql(),
              published_at: null,
            });
            return { changes: 1, lastInsertRowid: id };
          }
          if (/^DELETE FROM pins WHERE id = \?$/i.test(sql)) {
            const id = Number(params[0]);
            const before = pins.length;
            for (let i = pins.length - 1; i >= 0; i--) {
              if (Number(pins[i].id) === id) pins.splice(i, 1);
            }
            return { changes: before - pins.length, lastInsertRowid: 0 };
          }
          if (/^INSERT INTO pin_history\b/i.test(sql)) {
            const id = nextHistoryId++;
            pinHistory.push({
              id,
              pin_id: params[0],
              product_id: params[1],
              product_name: params[2],
              design_concept: params[3],
              seo_title: params[4],
              event_type: params[5],
              details: params[6],
              pinterest_url: params[7],
              created_at: nowSql(),
            });
            return { changes: 1, lastInsertRowid: id };
          }
          if (/^INSERT INTO scheduled_photo_pins\b/i.test(sql)) {
            const id = nextPhotoPinId++;
            scheduledPhotoPins.push({
              id,
              campaign_id: params[0],
              linked_product_id: params[1],
              product_name: params[2],
              product_summary: params[3],
              target_audience: params[4],
              etsy_url: params[5],
              source_images_json: params[6],
              primary_image_url: params[7],
              pin_image_path: params[8],
              framing_mode: params[9],
              headline_overlay: params[10],
              seo_title: params[11],
              seo_description: params[12],
              keywords_json: params[13],
              hashtags_json: params[14],
              board_id: params[15],
              board_name: params[16],
              scheduled_date: params[17],
              scheduled_time: params[18],
              timezone_label: params[19],
              scheduled_at_utc: params[20],
              status: params[21],
              pinterest_pin_id: null,
              pinterest_url: null,
              publish_error: null,
              created_at: nowSql(),
              published_at: null,
            });
            return { changes: 1, lastInsertRowid: id };
          }
          if (/^DELETE FROM scheduled_photo_pins WHERE id = \?$/i.test(sql)) {
            const id = Number(params[0]);
            const before = scheduledPhotoPins.length;
            for (let i = scheduledPhotoPins.length - 1; i >= 0; i--) {
              if (Number(scheduledPhotoPins[i].id) === id) scheduledPhotoPins.splice(i, 1);
            }
            return { changes: before - scheduledPhotoPins.length, lastInsertRowid: 0 };
          }
          if (/^UPDATE scheduled_photo_pins SET status = 'publishing' WHERE id = \? AND status = 'scheduled'$/i.test(sql)) {
            const id = Number(params[0]);
            const row = scheduledPhotoPins.find((p) => Number(p.id) === id && p.status === 'scheduled');
            if (!row) return { changes: 0, lastInsertRowid: 0 };
            row.status = 'publishing';
            return { changes: 1, lastInsertRowid: 0 };
          }
          if (/^INSERT INTO photo_rotation_campaigns\b/i.test(sql)) {
            const id = nextPhotoRotationId++;
            photoRotationCampaigns.push({
              id,
              linked_product_id: params[0],
              product_name: params[1],
              etsy_url: params[2],
              notes: params[3],
              images_json: params[4],
              framing_mode: params[5],
              board_id: params[6],
              board_name: params[7],
              board_matching_mode: params[8],
              rotation_order: params[9],
              daily_time: params[10],
              timezone_label: params[11],
              start_date: params[12],
              enabled: params[13],
              auto_publish: params[14],
              used_photo_indices_json: '[]',
              last_photo_index: null,
              cycle_number: 1,
              total_runs: 0,
              last_run_date: null,
              last_run_at: null,
              last_run_summary: null,
              next_scheduled_at: params[15],
              created_at: nowSql(),
              updated_at: nowSql(),
            });
            return { changes: 1, lastInsertRowid: id };
          }
          if (/^DELETE FROM photo_rotation_campaigns WHERE id = \?$/i.test(sql)) {
            const id = Number(params[0]);
            const before = photoRotationCampaigns.length;
            for (let i = photoRotationCampaigns.length - 1; i >= 0; i--) {
              if (Number(photoRotationCampaigns[i].id) === id) photoRotationCampaigns.splice(i, 1);
            }
            return { changes: before - photoRotationCampaigns.length, lastInsertRowid: 0 };
          }
          const updateMatch = sql.match(/^UPDATE (\w+) SET (.+?) WHERE (.+)$/i);
          if (updateMatch) {
            const [, table, setClause, whereClause] = updateMatch;
            if (table === 'automation_settings' && /id = 1/i.test(whereClause)) {
              applySetAssignments(automationSettings, setClause, params);
              return { changes: 1, lastInsertRowid: 0 };
            }
            if (table === 'pinterest_auth' && /id = 1/i.test(whereClause)) {
              applySetAssignments(pinterestAuth, setClause, params);
              return { changes: 1, lastInsertRowid: 0 };
            }
            if (table === 'products' && /id = \?/i.test(whereClause)) {
              const targetId = Number(params[params.length - 1]);
              const row = products.find((p) => Number(p.id) === targetId);
              if (!row) return { changes: 0, lastInsertRowid: 0 };
              applySetAssignments(row, setClause, params);
              return { changes: 1, lastInsertRowid: 0 };
            }
            if (table === 'pins' && /id = \?/i.test(whereClause)) {
              const targetId = Number(params[params.length - 1]);
              const row = pins.find((p) => Number(p.id) === targetId);
              if (!row) return { changes: 0, lastInsertRowid: 0 };
              applySetAssignments(row, setClause, params);
              return { changes: 1, lastInsertRowid: 0 };
            }
            if (table === 'scheduled_photo_pins' && /id = \?/i.test(whereClause)) {
              const targetId = Number(params[params.length - 1]);
              const row = scheduledPhotoPins.find((p) => Number(p.id) === targetId);
              if (!row) return { changes: 0, lastInsertRowid: 0 };
              applySetAssignments(row, setClause, params);
              return { changes: 1, lastInsertRowid: 0 };
            }
            if (table === 'photo_rotation_campaigns' && /id = \?/i.test(whereClause)) {
              const targetId = Number(params[params.length - 1]);
              const row = photoRotationCampaigns.find((c) => Number(c.id) === targetId);
              if (!row) return { changes: 0, lastInsertRowid: 0 };
              applySetAssignments(row, setClause, params);
              return { changes: 1, lastInsertRowid: 0 };
            }
          }
          return { changes: 0, lastInsertRowid: 0 };
        },
      };
    },
  };
}

function initSqliteDb(): AppDatabase | null {
  try {
    const require = createRequire(import.meta.url);
    const BetterSqlite3 = require('better-sqlite3') as new (filename: string) => AppDatabase;
    const sqlite = new BetterSqlite3(DB_PATH);
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');

    sqlite.exec(`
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

      CREATE TABLE IF NOT EXISTS scheduled_photo_pins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        campaign_id TEXT NOT NULL,
        linked_product_id INTEGER,
        product_name TEXT NOT NULL,
        product_summary TEXT NOT NULL DEFAULT '',
        target_audience TEXT NOT NULL DEFAULT '',
        etsy_url TEXT NOT NULL DEFAULT '',
        source_images_json TEXT NOT NULL DEFAULT '[]',
        primary_image_url TEXT NOT NULL,
        pin_image_path TEXT NOT NULL,
        framing_mode TEXT NOT NULL DEFAULT 'contain_blur',
        headline_overlay TEXT NOT NULL DEFAULT '',
        seo_title TEXT NOT NULL,
        seo_description TEXT NOT NULL,
        keywords_json TEXT NOT NULL DEFAULT '[]',
        hashtags_json TEXT NOT NULL DEFAULT '[]',
        board_id TEXT,
        board_name TEXT,
        scheduled_date TEXT NOT NULL,
        scheduled_time TEXT NOT NULL DEFAULT '19:00',
        timezone_label TEXT NOT NULL DEFAULT 'Asia/Karachi',
        scheduled_at_utc TEXT,
        status TEXT NOT NULL DEFAULT 'draft',
        pinterest_pin_id TEXT,
        pinterest_url TEXT,
        publish_error TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        published_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_scheduled_photo_pins_status ON scheduled_photo_pins(status);
      CREATE INDEX IF NOT EXISTS idx_scheduled_photo_pins_due ON scheduled_photo_pins(status, scheduled_at_utc);

      CREATE TABLE IF NOT EXISTS photo_rotation_campaigns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        linked_product_id INTEGER,
        product_name TEXT NOT NULL DEFAULT '',
        etsy_url TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        images_json TEXT NOT NULL DEFAULT '[]',
        framing_mode TEXT NOT NULL DEFAULT 'contain_blur',
        board_id TEXT,
        board_name TEXT,
        board_matching_mode TEXT NOT NULL DEFAULT 'selected',
        rotation_order TEXT NOT NULL DEFAULT 'sequential',
        daily_time TEXT NOT NULL DEFAULT '19:00',
        timezone_label TEXT NOT NULL DEFAULT 'Asia/Karachi',
        start_date TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        auto_publish INTEGER NOT NULL DEFAULT 1,
        used_photo_indices_json TEXT NOT NULL DEFAULT '[]',
        last_photo_index INTEGER,
        cycle_number INTEGER NOT NULL DEFAULT 1,
        total_runs INTEGER NOT NULL DEFAULT 0,
        last_run_date TEXT,
        last_run_at TEXT,
        last_run_summary TEXT,
        next_scheduled_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_photo_rotation_enabled ON photo_rotation_campaigns(enabled);
    `);

    const alterStatements = [
      `ALTER TABLE automation_settings ADD COLUMN cron_key TEXT`,
      `ALTER TABLE products ADD COLUMN pdf_pages_json TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE products ADD COLUMN pdf_file_name TEXT`,
      `ALTER TABLE pins ADD COLUMN source_page_label TEXT`,
      `ALTER TABLE pins ADD COLUMN style_name TEXT`,
      `ALTER TABLE products ADD COLUMN board_id TEXT`,
      `ALTER TABLE products ADD COLUMN board_name TEXT`,
      `ALTER TABLE automation_settings ADD COLUMN board_selection_mode TEXT NOT NULL DEFAULT 'smart'`,
      `ALTER TABLE automation_settings ADD COLUMN cloudflare_model TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE automation_settings ADD COLUMN pollinations_model TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE automation_settings ADD COLUMN scheduled_product_id INTEGER`,
      `ALTER TABLE automation_settings ADD COLUMN auto_quality_check INTEGER NOT NULL DEFAULT 1`,
      `ALTER TABLE automation_settings ADD COLUMN rotation_cycle_used_ids_json TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE automation_settings ADD COLUMN last_rotated_product_id INTEGER`,
      `ALTER TABLE automation_settings ADD COLUMN rotation_order_ids_json TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE automation_settings ADD COLUMN schedule_timing_mode TEXT NOT NULL DEFAULT 'single_batch'`,
      `ALTER TABLE automation_settings ADD COLUMN run_times_pkt_json TEXT NOT NULL DEFAULT '["11:00","16:00","21:00"]'`,
      `ALTER TABLE automation_settings ADD COLUMN last_run_slots_json TEXT NOT NULL DEFAULT '{}'`,
      `ALTER TABLE automation_settings ADD COLUMN scheduled_date TEXT`,
      `ALTER TABLE automation_settings ADD COLUMN schedule_date_mode TEXT NOT NULL DEFAULT 'daily_from_date'`,
      `ALTER TABLE products ADD COLUMN pdf_format TEXT NOT NULL DEFAULT 'auto'`,
      `ALTER TABLE automation_settings ADD COLUMN custom_image_prompt TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE automation_settings ADD COLUMN generator_custom_image_prompt TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE automation_settings ADD COLUMN universal_prompt_seeded INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE automation_settings ADD COLUMN universal_prompt_v2_seeded INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE automation_settings ADD COLUMN universal_prompt_v3_seeded INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE automation_settings ADD COLUMN universal_prompt_v4_seeded INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE automation_settings ADD COLUMN universal_prompt_v5_seeded INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE scheduled_photo_pins ADD COLUMN linked_product_id INTEGER`,
    ];

    for (const stmt of alterStatements) {
      try {
        sqlite.exec(stmt);
      } catch {
        // Column already exists
      }
    }

    sqlite
      .prepare(
        `INSERT OR IGNORE INTO automation_settings (id, enabled, pins_per_day, run_time_utc, timezone_label, publishing_mode, auto_publish_confirmed, preferred_image_mode)
         VALUES (1, 0, 2, '19:00', 'PKT', 'manual', 0, 'editorial_composite')`
      )
      .run();

    const seedRow = sqlite
      .prepare(`SELECT universal_prompt_seeded, generator_custom_image_prompt FROM automation_settings WHERE id = 1`)
      .get() as { universal_prompt_seeded?: number; generator_custom_image_prompt?: string } | undefined;
    if (seedRow && !seedRow.universal_prompt_seeded) {
      if (!String(seedRow.generator_custom_image_prompt || '').trim()) {
        sqlite
          .prepare(`UPDATE automation_settings SET generator_custom_image_prompt = ?, universal_prompt_seeded = 1 WHERE id = 1`)
          .run(clampCustomImagePrompt(UNIVERSAL_PLANNER_IMAGE_PROMPT));
      } else {
        sqlite.prepare(`UPDATE automation_settings SET universal_prompt_seeded = 1 WHERE id = 1`).run();
      }
    }

    const seedV2Row = sqlite
      .prepare(`SELECT universal_prompt_v2_seeded, generator_custom_image_prompt FROM automation_settings WHERE id = 1`)
      .get() as { universal_prompt_v2_seeded?: number; generator_custom_image_prompt?: string } | undefined;
    if (seedV2Row && !seedV2Row.universal_prompt_v2_seeded) {
      const currentPrompt = String(seedV2Row.generator_custom_image_prompt || '').trim();
      if (!currentPrompt || currentPrompt === LEGACY_UNIVERSAL_PLANNER_IMAGE_PROMPT.trim()) {
        sqlite
          .prepare(
            `UPDATE automation_settings
             SET generator_custom_image_prompt = ?, universal_prompt_seeded = 1, universal_prompt_v2_seeded = 1
             WHERE id = 1`
          )
          .run(clampCustomImagePrompt(UNIVERSAL_PLANNER_IMAGE_PROMPT));
      } else {
        sqlite.prepare(`UPDATE automation_settings SET universal_prompt_v2_seeded = 1 WHERE id = 1`).run();
      }
    }

    const seedV3Row = sqlite
      .prepare(
        `SELECT universal_prompt_v3_seeded, generator_custom_image_prompt, custom_image_prompt
         FROM automation_settings WHERE id = 1`
      )
      .get() as {
        universal_prompt_v3_seeded?: number;
        generator_custom_image_prompt?: string;
        custom_image_prompt?: string;
      } | undefined;
    if (seedV3Row && !seedV3Row.universal_prompt_v3_seeded) {
      const normalizePromptText = (txt: string) => txt.replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
      const legacyNorm = normalizePromptText(LEGACY_UNIVERSAL_PLANNER_IMAGE_PROMPT);
      const isLegacyOrEmpty = (txt: string) => {
        const norm = normalizePromptText(txt);
        if (!norm) return true;
        if (norm === legacyNorm) return true;
        return /^Universal AI Planner Image Generation Prompt\b/i.test(norm) && !/\bSTYLE\s*A:/i.test(norm);
      };
      const isLegacyOnly = (txt: string) => {
        const norm = normalizePromptText(txt);
        if (!norm) return false;
        if (norm === legacyNorm) return true;
        return /^Universal AI Planner Image Generation Prompt\b/i.test(norm) && !/\bSTYLE\s*A:/i.test(norm);
      };

      const nextUniversal = clampCustomImagePrompt(UNIVERSAL_PLANNER_IMAGE_PROMPT);
      const nextGen = isLegacyOrEmpty(String(seedV3Row.generator_custom_image_prompt || ''))
        ? nextUniversal
        : String(seedV3Row.generator_custom_image_prompt || '');
      const nextDaily = isLegacyOnly(String(seedV3Row.custom_image_prompt || ''))
        ? nextUniversal
        : String(seedV3Row.custom_image_prompt || '');

      sqlite
        .prepare(
          `UPDATE automation_settings
           SET generator_custom_image_prompt = ?,
               custom_image_prompt = ?,
               universal_prompt_seeded = 1,
               universal_prompt_v2_seeded = 1,
               universal_prompt_v3_seeded = 1
           WHERE id = 1`
        )
        .run(nextGen, nextDaily);
    }

    const seedV4Row = sqlite
      .prepare(
        `SELECT universal_prompt_v4_seeded, generator_custom_image_prompt, custom_image_prompt
         FROM automation_settings WHERE id = 1`
      )
      .get() as {
        universal_prompt_v4_seeded?: number;
        generator_custom_image_prompt?: string;
        custom_image_prompt?: string;
      } | undefined;
    if (seedV4Row && !seedV4Row.universal_prompt_v4_seeded) {
      const normalizePromptText = (txt: string) => txt.replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
      const legacyNorm = normalizePromptText(LEGACY_UNIVERSAL_PLANNER_IMAGE_PROMPT);
      const isLegacyOrEmpty = (txt: string) => {
        const norm = normalizePromptText(txt);
        if (!norm) return true;
        if (norm === legacyNorm) return true;
        return /^Universal AI Planner Image Generation Prompt\b/i.test(norm) && !/\bSTYLE\s*A:/i.test(norm);
      };

      const nextUniversal = clampCustomImagePrompt(UNIVERSAL_PLANNER_IMAGE_PROMPT);
      const nextGen = isLegacyOrEmpty(String(seedV4Row.generator_custom_image_prompt || ''))
        ? nextUniversal
        : String(seedV4Row.generator_custom_image_prompt || '');
      const nextDaily = isLegacyOrEmpty(String(seedV4Row.custom_image_prompt || ''))
        ? nextUniversal
        : String(seedV4Row.custom_image_prompt || '');

      sqlite
        .prepare(
          `UPDATE automation_settings
           SET generator_custom_image_prompt = ?,
               custom_image_prompt = ?,
               universal_prompt_seeded = 1,
               universal_prompt_v2_seeded = 1,
               universal_prompt_v3_seeded = 1,
               universal_prompt_v4_seeded = 1
           WHERE id = 1`
        )
        .run(nextGen, nextDaily);
    }

    const seedV5Row = sqlite
      .prepare(
        `SELECT universal_prompt_v5_seeded, generator_custom_image_prompt, custom_image_prompt
         FROM automation_settings WHERE id = 1`
      )
      .get() as {
        universal_prompt_v5_seeded?: number;
        generator_custom_image_prompt?: string;
        custom_image_prompt?: string;
      } | undefined;
    if (seedV5Row && !seedV5Row.universal_prompt_v5_seeded) {
      const normalizePromptText = (txt: string) => txt.replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
      const legacyNorm = normalizePromptText(LEGACY_UNIVERSAL_PLANNER_IMAGE_PROMPT);
      const shouldUpgradeToV5 = (txt: string) => {
        const norm = normalizePromptText(txt);
        if (!norm) return true;
        if (norm === legacyNorm) return true;
        if (/^Universal AI Planner Image Generation Prompt\b/i.test(norm) && !/\bSTYLE\s*A:/i.test(norm)) return true;
        // Upgrade unedited shipped v4 universal prompt cleanly so Style D is also saved in settings UI
        return (
          norm.startsWith('UNIVERSAL AI PLANNER MOCKUP & ETSY PROMOTIONAL IMAGE GENERATOR') &&
          !/\bSTYLE\s*D:/i.test(norm)
        );
      };

      const nextUniversal = clampCustomImagePrompt(UNIVERSAL_PLANNER_IMAGE_PROMPT);
      const nextGen = shouldUpgradeToV5(String(seedV5Row.generator_custom_image_prompt || ''))
        ? nextUniversal
        : String(seedV5Row.generator_custom_image_prompt || '');
      const nextDaily = shouldUpgradeToV5(String(seedV5Row.custom_image_prompt || ''))
        ? nextUniversal
        : String(seedV5Row.custom_image_prompt || '');

      sqlite
        .prepare(
          `UPDATE automation_settings
           SET generator_custom_image_prompt = ?,
               custom_image_prompt = ?,
               universal_prompt_seeded = 1,
               universal_prompt_v2_seeded = 1,
               universal_prompt_v3_seeded = 1,
               universal_prompt_v4_seeded = 1,
               universal_prompt_v5_seeded = 1
           WHERE id = 1`
        )
        .run(nextGen, nextDaily);
    }

    const row = sqlite
      .prepare(`SELECT run_time_utc, timezone_label FROM automation_settings WHERE id = 1`)
      .get() as { run_time_utc?: string; timezone_label?: string } | undefined;
    if (row && String(row.timezone_label || 'UTC').toUpperCase() === 'UTC') {
      const parts = String(row.run_time_utc || '14:00').split(':');
      const utcH = Number(parts[0] ?? 14);
      const utcM = Number(parts[1] ?? 0);
      const pktTotalMin = (((Number.isFinite(utcH) ? utcH : 14) * 60 + (Number.isFinite(utcM) ? utcM : 0) + 300) % 1440 + 1440) % 1440;
      const pktTime = `${String(Math.floor(pktTotalMin / 60)).padStart(2, '0')}:${String(pktTotalMin % 60).padStart(2, '0')}`;
      sqlite.prepare(`UPDATE automation_settings SET run_time_utc = ?, timezone_label = 'PKT' WHERE id = 1`).run(pktTime);
    }

    sqlite.prepare(`INSERT OR IGNORE INTO pinterest_auth (id) VALUES (1)`).run();
    return sqlite;
  } catch (err) {
    console.warn('[db] better-sqlite3 unavailable:', err instanceof Error ? err.message : err);
    return null;
  }
}

export const db: AppDatabase = initSqliteDb() ?? createInMemoryDb();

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
  rotationOrderIds: number[];
  activeProducts: EtsyProduct[];
} {
  const activeProducts = getActiveProductsOrdered();
  const row = db
    .prepare(
      `SELECT rotation_cycle_used_ids_json, last_rotated_product_id, rotation_order_ids_json FROM automation_settings WHERE id = 1`
    )
    .get() as
    | {
        rotation_cycle_used_ids_json?: string;
        last_rotated_product_id?: number | null;
        rotation_order_ids_json?: string;
      }
    | undefined;

  const parsedUsed = safeJsonParse<unknown[]>(row?.rotation_cycle_used_ids_json, [])
    .map((id) => Number(id))
    .filter((id) => Number.isFinite(id) && id > 0);

  const parsedOrder = Array.from(
    new Set(
      safeJsonParse<unknown[]>(row?.rotation_order_ids_json, [])
        .map((id) => Number(id))
        .filter((id) => Number.isFinite(id) && id > 0)
    )
  );

  let lastRotatedProductId =
    row?.last_rotated_product_id !== null &&
    row?.last_rotated_product_id !== undefined &&
    Number(row.last_rotated_product_id) > 0
      ? Number(row.last_rotated_product_id)
      : null;

  // Bootstrap from existing history once only if neither custom order nor cycle progress was set
  if (lastRotatedProductId === null && parsedOrder.length === 0 && activeProducts.length > 0) {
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
    rotationOrderIds: parsedOrder,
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
    state.lastRotatedProductId,
    state.rotationOrderIds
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

export function setPdfRotationPlan(input: {
  orderIds?: number[];
  startProductId?: number | null;
}): {
  rotationOrderIds: number[];
  lastRotatedProductId: number | null;
  usedInCycleIds: number[];
  nextProduct: EtsyProduct | null;
} {
  const state = getRotationCycleState();
  const activeIdSet = new Set(state.activeProducts.map((p) => p.id));

  const nextOrderIds =
    input.orderIds !== undefined
      ? Array.from(
          new Set(
            input.orderIds
              .map((id) => Number(id))
              .filter((id) => Number.isFinite(id) && id > 0 && activeIdSet.has(id))
          )
        )
      : state.rotationOrderIds.filter((id) => activeIdSet.has(id));

  const orderedActive = buildOrderedActiveProducts(state.activeProducts, nextOrderIds);
  let nextUsed = state.usedInCycleIds.filter((id) => activeIdSet.has(id));
  let nextLastId = state.lastRotatedProductId;

  if (input.startProductId !== undefined) {
    const startId = input.startProductId ? Number(input.startProductId) : null;
    if (startId && activeIdSet.has(startId) && orderedActive.length > 0) {
      const startIdx = orderedActive.findIndex((p) => p.id === startId);
      nextUsed = [];
      if (orderedActive.length > 1 && startIdx >= 0) {
        const prevIdx = startIdx === 0 ? orderedActive.length - 1 : startIdx - 1;
        nextLastId = orderedActive[prevIdx].id;
      } else {
        nextLastId = null;
      }
    } else if (startId === null) {
      nextUsed = [];
      nextLastId = orderedActive.length > 1 ? orderedActive[orderedActive.length - 1].id : null;
    }
  }

  db.prepare(
    `UPDATE automation_settings
     SET rotation_order_ids_json = ?,
         rotation_cycle_used_ids_json = ?,
         last_rotated_product_id = ?
     WHERE id = 1`
  ).run(JSON.stringify(nextOrderIds), JSON.stringify(nextUsed), nextLastId);

  const queueView = getOrderedCycleQueue(state.activeProducts, nextUsed, nextLastId, nextOrderIds);
  return {
    rotationOrderIds: nextOrderIds,
    lastRotatedProductId: nextLastId,
    usedInCycleIds: nextUsed,
    nextProduct: queueView.queue[0] ?? null,
  };
}

export function resetPdfRotationCycle(): void {
  const state = getRotationCycleState();
  const orderedActive = buildOrderedActiveProducts(state.activeProducts, state.rotationOrderIds);
  const prevOfFirst = orderedActive.length > 1 ? orderedActive[orderedActive.length - 1].id : null;
  db.prepare(
    `UPDATE automation_settings
     SET rotation_cycle_used_ids_json = '[]',
         last_rotated_product_id = ?
     WHERE id = 1`
  ).run(prevOfFirst);
}

export function getRotationQueue(): EtsyProduct[] {
  const state = getRotationCycleState();
  return getOrderedCycleQueue(
    state.activeProducts,
    state.usedInCycleIds,
    state.lastRotatedProductId,
    state.rotationOrderIds
  ).queue;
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

export function getPktNowParts(now = new Date(), timeZone: string = DEFAULT_TIMEZONE): {
  dateStr: string;
  year: number;
  monthIndex: number;
  day: number;
  hours: number;
  minutes: number;
  totalMinutes: number;
} {
  return getNowPartsInZone(timeZone, now);
}

const DEFAULT_SPREAD_TIMES_PKT = ['11:00', '16:00', '21:00', '13:30', '18:30'];

export function normalizePinsPerDay(raw: unknown, fallback: 1 | 2 | 3 | 4 | 5 = 2): 1 | 2 | 3 | 4 | 5 {
  const n = Number(raw);
  if (n === 1 || n === 2 || n === 3 || n === 4 || n === 5) return n;
  return fallback;
}

export function normalizeRunTimesPkt(raw?: unknown): string[] {
  const arr = Array.isArray(raw) ? raw : [];
  return [0, 1, 2, 3, 4].map((idx) => {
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
          .filter((n) => Number.isInteger(n) && n >= 0 && n <= 4)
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

export function computeNextScheduledAt(
  runTimePkt: string,
  lastRunDate: string | null,
  enabled: boolean,
  timeZone: string = DEFAULT_TIMEZONE
): string | null {
  if (!enabled) return null;
  const parts = runTimePkt.split(':');
  const hour = Number(parts[0] ?? 19);
  const minute = Number(parts[1] ?? 0);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;

  const resolvedTz = resolveIanaTimeZone(timeZone);
  const now = new Date();
  const zoneNow = getNowPartsInZone(resolvedTz, now);
  let candidate = zonedWallTimeToUtcDate(zoneNow.year, zoneNow.monthIndex, zoneNow.day, hour, minute, resolvedTz);

  if (lastRunDate === zoneNow.dateStr || candidate.getTime() <= now.getTime()) {
    const tomorrowBase = new Date(Date.UTC(zoneNow.year, zoneNow.monthIndex, zoneNow.day + 1, 12, 0, 0));
    candidate = zonedWallTimeToUtcDate(
      tomorrowBase.getUTCFullYear(),
      tomorrowBase.getUTCMonth(),
      tomorrowBase.getUTCDate(),
      hour,
      minute,
      resolvedTz
    );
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
  pinsPerDay: 1 | 2 | 3 | 4 | 5;
  lastRunDate: string | null;
  todayCompletedSlots: number[];
  timeZone?: string | null;
}): string | null {
  if (!params.enabled) return null;

  const resolvedTz = resolveIanaTimeZone(params.timeZone);
  const now = new Date();
  const zoneNow = getNowPartsInZone(resolvedTz, now);
  const scheduledDate = params.scheduledDate || null;
  const dateMode: ScheduleDateMode = params.scheduleDateMode === 'single_date' ? 'single_date' : 'daily_from_date';

  if (scheduledDate && dateMode === 'single_date') {
    if (scheduledDate < zoneNow.dateStr || params.lastRunDate === scheduledDate) {
      return null;
    }
  }

  const effectiveStartDate = scheduledDate && scheduledDate > zoneNow.dateStr ? scheduledDate : zoneNow.dateStr;
  const startParts = parseDateParts(effectiveStartDate);

  if (params.scheduleTimingMode !== 'spread_times') {
    const parts = params.runTimePkt.split(':');
    const hour = Number(parts[0] ?? 19);
    const minute = Number(parts[1] ?? 0);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;

    let candidate = zonedWallTimeToUtcDate(
      startParts.year,
      startParts.monthIndex,
      startParts.day,
      hour,
      minute,
      resolvedTz
    );
    if (effectiveStartDate > zoneNow.dateStr) {
      return candidate.toISOString();
    }
    if (params.lastRunDate === zoneNow.dateStr || candidate.getTime() <= now.getTime()) {
      if (scheduledDate && dateMode === 'single_date') {
        return null;
      }
      const nextDay = new Date(Date.UTC(startParts.year, startParts.monthIndex, startParts.day + 1, 12, 0, 0));
      candidate = zonedWallTimeToUtcDate(
        nextDay.getUTCFullYear(),
        nextDay.getUTCMonth(),
        nextDay.getUTCDate(),
        hour,
        minute,
        resolvedTz
      );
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
      const startTs = zonedWallTimeToUtcDate(startParts.year, startParts.monthIndex, startParts.day, h, m, resolvedTz).getTime();
      return { idx, h, m, startTs };
    })
    .filter((s): s is { idx: number; h: number; m: number; startTs: number } => Boolean(s))
    .sort((a, b) => a.startTs - b.startTs);

  if (parsedSlots.length === 0) return null;

  if (effectiveStartDate > zoneNow.dateStr) {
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
  const tomorrowBase = new Date(Date.UTC(zoneNow.year, zoneNow.monthIndex, zoneNow.day + 1, 12, 0, 0));
  return zonedWallTimeToUtcDate(
    tomorrowBase.getUTCFullYear(),
    tomorrowBase.getUTCMonth(),
    tomorrowBase.getUTCDate(),
    earliest.h,
    earliest.m,
    resolvedTz
  ).toISOString();
}

export function getAutomationSettings(): AutomationSettings {
  const row = db.prepare(`SELECT * FROM automation_settings WHERE id = 1`).get() as Record<string, unknown>;
  const enabled = Boolean(row.enabled);
  const pinsPerDay = normalizePinsPerDay(row.pins_per_day, 2);
  const runTimeUtc = String(row.run_time_utc || '19:00');
  const timezoneLabel = resolveIanaTimeZone(row.timezone_label ? String(row.timezone_label) : DEFAULT_TIMEZONE);
  const scheduleTimingMode: ScheduleTimingMode =
    String(row.schedule_timing_mode || '') === 'spread_times' ? 'spread_times' : 'single_batch';
  const scheduledDate = normalizeScheduledDate(row.scheduled_date);
  const scheduleDateMode: ScheduleDateMode =
    String(row.schedule_date_mode || '') === 'single_date' ? 'single_date' : 'daily_from_date';
  const runTimesPkt = normalizeRunTimesPkt(safeJsonParse<unknown[]>(row.run_times_pkt_json as string, DEFAULT_SPREAD_TIMES_PKT));
  const zoneNow = getNowPartsInZone(timezoneLabel);
  const todayCompletedSlots = parseSlotRecord(row.last_run_slots_json as string | undefined, zoneNow.dateStr);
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
    timeZone: timezoneLabel,
  });

  const rawPreferred = String(row.preferred_image_mode || '');
  const preferredImageMode: ImageSourceMode =
    rawPreferred === 'original_photo'
      ? 'original_photo'
      : rawPreferred === 'cloudflare_ai'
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
    timezoneLabel,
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
    rotationOrderIds: safeJsonParse<unknown[]>(row.rotation_order_ids_json as string, [])
      .map((id) => Number(id))
      .filter((id) => Number.isFinite(id) && id > 0),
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
  pinsPerDay: 1 | 2 | 3 | 4 | 5,
  summary: string
): AutomationSettings {
  const current = getAutomationSettings();
  const resolvedTz = resolveIanaTimeZone(current.timezoneLabel);
  const zoneNow = getNowPartsInZone(resolvedTz);
  const existing = current.todayCompletedSlots ?? [];
  const completedSlots = Array.from(new Set([...existing, slotIndex])).sort((a, b) => a - b);
  const allDoneToday = completedSlots.length >= pinsPerDay;
  const nextLastRunDate = allDoneToday ? zoneNow.dateStr : current.lastRunDate;

  const isSingleDateDone =
    allDoneToday &&
    current.scheduleDateMode === 'single_date' &&
    Boolean(current.scheduledDate) &&
    current.scheduledDate === zoneNow.dateStr;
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
    timeZone: resolvedTz,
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
    JSON.stringify({ dateStr: zoneNow.dateStr, completedSlots }),
    nextScheduledAt
  );

  return getAutomationSettings();
}

export function updateAutomationSettings(patch: Partial<{
  enabled: boolean;
  pinsPerDay: 1 | 2 | 3 | 4 | 5;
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
  const nextPinsPerDay =
    patch.pinsPerDay !== undefined
      ? normalizePinsPerDay(patch.pinsPerDay, current.pinsPerDay)
      : current.pinsPerDay;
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
  const nextTz =
    patch.timezoneLabel !== undefined
      ? resolveIanaTimeZone(patch.timezoneLabel)
      : resolveIanaTimeZone(current.timezoneLabel);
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
    patch.preferredImageMode === 'original_photo'
      ? 'original_photo'
      : patch.preferredImageMode === 'editorial_composite'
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

  const tzChanged = patch.timezoneLabel !== undefined && nextTz !== resolveIanaTimeZone(current.timezoneLabel);
  const zoneNow = getNowPartsInZone(nextTz);
  let nextCompletedSlots = (current.todayCompletedSlots ?? []).filter((idx) => idx < nextPinsPerDay);

  const timingEdited =
    patch.scheduleTimingMode !== undefined ||
    patch.runTimesPkt !== undefined ||
    patch.pinsPerDay !== undefined ||
    patch.scheduledDate !== undefined ||
    patch.scheduleDateMode !== undefined ||
    tzChanged ||
    (patch.enabled === true && !current.enabled);

  const singleBatchTimeEdited =
    patch.runTimeUtc !== undefined ||
    patch.scheduleTimingMode !== undefined ||
    patch.scheduledDate !== undefined ||
    patch.scheduleDateMode !== undefined ||
    tzChanged ||
    (patch.enabled === true && !current.enabled);

  let nextLastRunDate = current.lastRunDate;
  if (nextScheduledDate && nextScheduledDate > zoneNow.dateStr) {
    nextCompletedSlots = [];
    if (nextLastRunDate === zoneNow.dateStr) {
      nextLastRunDate = null;
    }
  } else if (nextTimingMode === 'spread_times' && timingEdited) {
    const kept = new Set<number>(
      patch.runTimesPkt !== undefined || patch.scheduleTimingMode === 'spread_times' || tzChanged
        ? []
        : nextCompletedSlots
    );
    nextRunTimesPkt.slice(0, nextPinsPerDay).forEach((timeStr, idx) => {
      const [hStr, mStr] = timeStr.split(':');
      const slotMinutes = Number(hStr) * 60 + Number(mStr);
      if (Number.isFinite(slotMinutes) && slotMinutes < zoneNow.totalMinutes - 10) {
        kept.add(idx);
      }
    });
    nextCompletedSlots = Array.from(kept).sort((a, b) => a - b);
    if (nextCompletedSlots.length < nextPinsPerDay && nextLastRunDate === zoneNow.dateStr) {
      nextLastRunDate = null;
    }
  } else if (nextTimingMode === 'single_batch' && singleBatchTimeEdited) {
    const [targetHStr, targetMStr] = nextRunTime.split(':');
    const targetMinutes = Number(targetHStr) * 60 + Number(targetMStr);
    if (Number.isFinite(targetMinutes) && targetMinutes >= zoneNow.totalMinutes - 10) {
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
    timeZone: nextTz,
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
    JSON.stringify({ dateStr: zoneNow.dateStr, completedSlots: nextCompletedSlots }),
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
  const totalPhotoPinsRow = db.prepare(`SELECT COUNT(*) AS count FROM scheduled_photo_pins`).get() as { count: number };
  const publishedPhotoPinsRow = db
    .prepare(`SELECT COUNT(*) AS count FROM scheduled_photo_pins WHERE status = 'published'`)
    .get() as { count: number };

  const cycleState = getRotationCycleState();
  const cycleView = getOrderedCycleQueue(
    cycleState.activeProducts,
    cycleState.usedInCycleIds,
    cycleState.lastRotatedProductId,
    cycleState.rotationOrderIds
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
    totalPinsCreated: Number(totalPinsRow.count) + Number(totalPhotoPinsRow?.count ?? 0),
    pinsPublished: Number(publishedPinsRow.count) + Number(publishedPhotoPinsRow?.count ?? 0),
    pinsAwaitingApproval: Number(awaitingPinsRow.count),
    productsPromoted: Number(promotedProductsRow.count),
    nextScheduledPromotion: {
      nextRunAt: settings.nextScheduledAt,
      enabled: settings.enabled,
      pinsPerDay: settings.pinsPerDay,
      publishingMode: settings.publishingMode,
      timezoneLabel: settings.timezoneLabel,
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

export function computePhotoPinScheduledAtUtc(
  scheduledDate: string,
  scheduledTime: string,
  timeZone: string = DEFAULT_TIMEZONE
): string | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(scheduledDate || '').trim());
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(String(scheduledTime || '').trim());
  if (!dateMatch || !timeMatch) return null;
  const year = Number(dateMatch[1]);
  const monthIndex = Number(dateMatch[2]) - 1;
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  if (
    !Number.isFinite(year) ||
    !Number.isFinite(monthIndex) ||
    monthIndex < 0 ||
    monthIndex > 11 ||
    !Number.isFinite(day) ||
    day < 1 ||
    day > 31 ||
    !Number.isFinite(hour) ||
    hour < 0 ||
    hour > 23 ||
    !Number.isFinite(minute) ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }
  return zonedWallTimeToUtcDate(year, monthIndex, day, hour, minute, resolveIanaTimeZone(timeZone)).toISOString();
}

export function mapScheduledPhotoPinRow(row: Record<string, unknown>): ScheduledPhotoPin {
  const rawSources = safeJsonParse<string[]>(row.source_images_json as string, []);
  const framing = String(row.framing_mode || 'contain_blur');
  const framingMode: PhotoPinFramingMode =
    framing === 'cover_crop' || framing === 'headline_card' ? framing : 'contain_blur';
  const rawStatus = String(row.status || 'draft');
  const status: PhotoPinStatus =
    rawStatus === 'scheduled' ||
    rawStatus === 'publishing' ||
    rawStatus === 'published' ||
    rawStatus === 'failed'
      ? rawStatus
      : 'draft';

  const rawPrimary = String(row.primary_image_url || '');
  return {
    id: Number(row.id),
    campaignId: String(row.campaign_id),
    linkedProductId:
      row.linked_product_id !== null && row.linked_product_id !== undefined && Number(row.linked_product_id) > 0
        ? Number(row.linked_product_id)
        : null,
    productName: String(row.product_name),
    productSummary: String(row.product_summary ?? ''),
    targetAudience: String(row.target_audience ?? ''),
    etsyUrl: String(row.etsy_url ?? ''),
    sourceImages: rawSources.map((img) => (img.startsWith('/media/') ? signMediaUrl(img) : img)),
    primaryImageUrl: rawPrimary.startsWith('/media/') ? signMediaUrl(rawPrimary) : rawPrimary,
    pinImagePath: signMediaUrl(String(row.pin_image_path)),
    framingMode,
    headlineOverlay: String(row.headline_overlay ?? ''),
    seoTitle: String(row.seo_title ?? ''),
    seoDescription: String(row.seo_description ?? ''),
    keywords: safeJsonParse<string[]>(row.keywords_json as string, []),
    hashtags: safeJsonParse<string[]>(row.hashtags_json as string, []),
    boardId: row.board_id ? String(row.board_id) : null,
    boardName: row.board_name ? String(row.board_name) : null,
    scheduledDate: String(row.scheduled_date ?? ''),
    scheduledTime: String(row.scheduled_time ?? '19:00'),
    timezoneLabel: resolveIanaTimeZone(String(row.timezone_label || DEFAULT_TIMEZONE)),
    scheduledAtUtc: row.scheduled_at_utc ? String(row.scheduled_at_utc) : null,
    status,
    pinterestPinId: row.pinterest_pin_id ? String(row.pinterest_pin_id) : null,
    pinterestUrl: row.pinterest_url ? String(row.pinterest_url) : null,
    publishError: row.publish_error ? String(row.publish_error) : null,
    createdAt: String(row.created_at),
    publishedAt: row.published_at ? String(row.published_at) : null,
  };
}

export function listScheduledPhotoPins(status?: string): ScheduledPhotoPin[] {
  const rows =
    status && status !== 'all'
      ? (db
          .prepare(`SELECT * FROM scheduled_photo_pins WHERE status = ? ORDER BY created_at DESC, id DESC`)
          .all(status) as Record<string, unknown>[])
      : (db
          .prepare(`SELECT * FROM scheduled_photo_pins ORDER BY created_at DESC, id DESC`)
          .all() as Record<string, unknown>[]);
  return rows.map(mapScheduledPhotoPinRow);
}

export function getScheduledPhotoPinById(id: number): ScheduledPhotoPin | null {
  const row = db.prepare(`SELECT * FROM scheduled_photo_pins WHERE id = ?`).get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapScheduledPhotoPinRow(row) : null;
}

export function createScheduledPhotoPin(input: {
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
  status: PhotoPinStatus;
}): ScheduledPhotoPin {
  const resolvedTz = resolveIanaTimeZone(input.timezoneLabel);
  const scheduledAtUtc = computePhotoPinScheduledAtUtc(input.scheduledDate, input.scheduledTime, resolvedTz);
  const cleanSources = input.sourceImages.map((img) => (img.startsWith('/media/') ? img.split('?')[0] : img));
  const cleanPrimary = input.primaryImageUrl.startsWith('/media/')
    ? input.primaryImageUrl.split('?')[0]
    : input.primaryImageUrl;
  const cleanPinImage = input.pinImagePath.startsWith('/media/')
    ? input.pinImagePath.split('?')[0]
    : input.pinImagePath;

  const info = db
    .prepare(
      `INSERT INTO scheduled_photo_pins (
        campaign_id, linked_product_id, product_name, product_summary, target_audience, etsy_url,
        source_images_json, primary_image_url, pin_image_path, framing_mode, headline_overlay,
        seo_title, seo_description, keywords_json, hashtags_json,
        board_id, board_name, scheduled_date, scheduled_time, timezone_label, scheduled_at_utc, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.campaignId,
      input.linkedProductId ?? null,
      input.productName.trim(),
      input.productSummary.trim(),
      input.targetAudience.trim(),
      input.etsyUrl.trim(),
      JSON.stringify(cleanSources),
      cleanPrimary,
      cleanPinImage,
      input.framingMode,
      input.headlineOverlay.trim(),
      input.seoTitle.trim(),
      input.seoDescription.trim(),
      JSON.stringify(input.keywords),
      JSON.stringify(input.hashtags),
      input.boardId,
      input.boardName,
      input.scheduledDate,
      input.scheduledTime,
      resolvedTz,
      scheduledAtUtc,
      input.status
    );

  return getScheduledPhotoPinById(Number(info.lastInsertRowid))!;
}

export function updateScheduledPhotoPin(
  id: number,
  patch: Partial<{
    linkedProductId: number | null;
    productName: string;
    etsyUrl: string;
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
    status: PhotoPinStatus;
    publishError: string | null;
  }>
): ScheduledPhotoPin | null {
  const existing = getScheduledPhotoPinById(id);
  if (!existing) return null;

  const nextDate = patch.scheduledDate ?? existing.scheduledDate;
  const nextTime = patch.scheduledTime ?? existing.scheduledTime;
  const nextTz = resolveIanaTimeZone(patch.timezoneLabel ?? existing.timezoneLabel);
  const nextAtUtc = computePhotoPinScheduledAtUtc(nextDate, nextTime, nextTz);
  const nextPinPath = patch.pinImagePath
    ? patch.pinImagePath.startsWith('/media/')
      ? patch.pinImagePath.split('?')[0]
      : patch.pinImagePath
    : existing.pinImagePath.startsWith('/media/')
    ? existing.pinImagePath.split('?')[0]
    : existing.pinImagePath;

  db.prepare(
    `UPDATE scheduled_photo_pins
     SET linked_product_id = ?,
         product_name = ?,
         etsy_url = ?,
         pin_image_path = ?,
         framing_mode = ?,
         headline_overlay = ?,
         seo_title = ?,
         seo_description = ?,
         keywords_json = ?,
         hashtags_json = ?,
         board_id = ?,
         board_name = ?,
         scheduled_date = ?,
         scheduled_time = ?,
         timezone_label = ?,
         scheduled_at_utc = ?,
         status = ?,
         publish_error = ?
     WHERE id = ?`
  ).run(
    patch.linkedProductId !== undefined ? patch.linkedProductId : existing.linkedProductId ?? null,
    (patch.productName ?? existing.productName).trim(),
    (patch.etsyUrl ?? existing.etsyUrl).trim(),
    nextPinPath,
    patch.framingMode ?? existing.framingMode,
    (patch.headlineOverlay ?? existing.headlineOverlay).trim(),
    (patch.seoTitle ?? existing.seoTitle).trim().slice(0, 100),
    (patch.seoDescription ?? existing.seoDescription).trim(),
    JSON.stringify(patch.keywords ?? existing.keywords),
    JSON.stringify(patch.hashtags ?? existing.hashtags),
    patch.boardId !== undefined ? patch.boardId : existing.boardId,
    patch.boardName !== undefined ? patch.boardName : existing.boardName,
    nextDate,
    nextTime,
    nextTz,
    nextAtUtc,
    patch.status ?? existing.status,
    patch.publishError !== undefined ? patch.publishError : existing.publishError,
    id
  );

  return getScheduledPhotoPinById(id);
}

export function deleteScheduledPhotoPin(id: number): boolean {
  const res = db.prepare(`DELETE FROM scheduled_photo_pins WHERE id = ?`).run(id);
  return res.changes > 0;
}

export function listDueScheduledPhotoPins(nowIsoUtc: string = new Date().toISOString()): ScheduledPhotoPin[] {
  const rows = db
    .prepare(
      `SELECT * FROM scheduled_photo_pins
       WHERE status = 'scheduled' AND scheduled_at_utc IS NOT NULL AND scheduled_at_utc <= ?
       ORDER BY scheduled_at_utc ASC, id ASC`
    )
    .all(nowIsoUtc) as Record<string, unknown>[];
  return rows.map(mapScheduledPhotoPinRow);
}

export function claimScheduledPhotoPinForPublishing(id: number): boolean {
  const res = db
    .prepare(`UPDATE scheduled_photo_pins SET status = 'publishing' WHERE id = ? AND status = 'scheduled'`)
    .run(id);
  return res.changes > 0;
}

export function listAllExistingPinTitles(limit = 500): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const addRow = (rawTitle: unknown) => {
    const clean = String(rawTitle ?? '').trim();
    if (!clean) return;
    const key = clean.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  try {
    const photoRows = db
      .prepare(`SELECT DISTINCT seo_title FROM scheduled_photo_pins WHERE seo_title IS NOT NULL ORDER BY id DESC LIMIT ?`)
      .all(limit) as Array<{ seo_title?: string }>;
    photoRows.forEach((r) => addRow(r.seo_title));
  } catch {
    // Ignore if table not initialized
  }

  try {
    const pinRows = db
      .prepare(`SELECT DISTINCT seo_title FROM pins WHERE seo_title IS NOT NULL ORDER BY id DESC LIMIT ?`)
      .all(limit) as Array<{ seo_title?: string }>;
    pinRows.forEach((r) => addRow(r.seo_title));
  } catch {
    // Ignore
  }

  try {
    const histRows = db
      .prepare(`SELECT DISTINCT seo_title FROM pin_history WHERE seo_title IS NOT NULL ORDER BY id DESC LIMIT ?`)
      .all(limit) as Array<{ seo_title?: string }>;
    histRows.forEach((r) => addRow(r.seo_title));
  } catch {
    // Ignore
  }

  return out;
}

function addDaysToYmd(ymd: string, days: number): string {
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return ymd;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return d.toISOString().slice(0, 10);
}

export function computeNextPhotoRotationRunUtc(params: {
  enabled: boolean;
  startDate: string;
  dailyTime: string;
  timezoneLabel: string;
  lastRunDate: string | null;
  now?: Date;
}): string | null {
  if (!params.enabled) return null;
  const resolvedTz = resolveIanaTimeZone(params.timezoneLabel);
  const now = params.now ?? new Date();
  const nowParts = getNowPartsInZone(resolvedTz, now);

  const timeMatch = String(params.dailyTime || '19:00').trim().match(/^(\d{2}):(\d{2})$/);
  const targetHour = timeMatch ? Number(timeMatch[1]) : 19;
  const targetMin = timeMatch ? Number(timeMatch[2]) : 0;
  const targetTotalMinutes = targetHour * 60 + targetMin;

  let targetDate = nowParts.dateStr;
  if (params.startDate && params.startDate > nowParts.dateStr) {
    targetDate = params.startDate;
  } else if (params.lastRunDate === nowParts.dateStr || nowParts.totalMinutes >= targetTotalMinutes) {
    targetDate = addDaysToYmd(nowParts.dateStr, 1);
  }

  return computePhotoPinScheduledAtUtc(targetDate, `${String(targetHour).padStart(2, '0')}:${String(targetMin).padStart(2, '0')}`, resolvedTz);
}

export function mapPhotoRotationCampaignRow(row: Record<string, unknown>): PhotoRotationCampaign {
  const rawImages = safeJsonParse<string[]>(row.images_json as string, []);
  const framing = String(row.framing_mode || 'contain_blur');
  const framingMode: PhotoPinFramingMode =
    framing === 'cover_crop' || framing === 'headline_card' ? framing : 'contain_blur';
  const boardMatchingMode: PhotoBoardMatchingMode =
    String(row.board_matching_mode || 'selected') === 'auto_match' ? 'auto_match' : 'selected';
  const rotationOrder: PhotoRotationOrder =
    String(row.rotation_order || 'sequential') === 'random' ? 'random' : 'sequential';
  const usedRaw = safeJsonParse<number[]>(row.used_photo_indices_json as string, []);
  const usedPhotoIndices = Array.isArray(usedRaw)
    ? usedRaw.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0 && n < rawImages.length)
    : [];

  return {
    id: Number(row.id),
    linkedProductId:
      row.linked_product_id !== null && row.linked_product_id !== undefined && Number(row.linked_product_id) > 0
        ? Number(row.linked_product_id)
        : null,
    productName: String(row.product_name ?? ''),
    etsyUrl: String(row.etsy_url ?? ''),
    notes: String(row.notes ?? ''),
    images: rawImages.map((img) => (img.startsWith('/media/') ? signMediaUrl(img) : img)),
    framingMode,
    boardId: row.board_id ? String(row.board_id) : null,
    boardName: row.board_name ? String(row.board_name) : null,
    boardMatchingMode,
    rotationOrder,
    dailyTime: String(row.daily_time ?? '19:00'),
    timezoneLabel: resolveIanaTimeZone(String(row.timezone_label || DEFAULT_TIMEZONE)),
    startDate: String(row.start_date ?? ''),
    enabled: Number(row.enabled) === 1,
    autoPublish: Number(row.auto_publish) === 1,
    usedPhotoIndices,
    lastPhotoIndex:
      row.last_photo_index !== null && row.last_photo_index !== undefined && Number(row.last_photo_index) >= 0
        ? Number(row.last_photo_index)
        : null,
    cycleNumber: Math.max(1, Number(row.cycle_number || 1)),
    totalRuns: Math.max(0, Number(row.total_runs || 0)),
    lastRunDate: row.last_run_date ? String(row.last_run_date) : null,
    lastRunAt: row.last_run_at ? String(row.last_run_at) : null,
    lastRunSummary: row.last_run_summary ? String(row.last_run_summary) : null,
    nextScheduledAt: row.next_scheduled_at ? String(row.next_scheduled_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at ?? row.created_at),
  };
}

export function listPhotoRotationCampaigns(): PhotoRotationCampaign[] {
  const rows = db
    .prepare(`SELECT * FROM photo_rotation_campaigns ORDER BY created_at DESC, id DESC`)
    .all() as Record<string, unknown>[];
  return rows.map(mapPhotoRotationCampaignRow);
}

export function getPhotoRotationCampaignById(id: number): PhotoRotationCampaign | null {
  const row = db.prepare(`SELECT * FROM photo_rotation_campaigns WHERE id = ?`).get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapPhotoRotationCampaignRow(row) : null;
}

export function createPhotoRotationCampaign(input: {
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
}): PhotoRotationCampaign {
  const resolvedTz = resolveIanaTimeZone(input.timezoneLabel);
  const cleanImages = input.images
    .map((img) => (img.startsWith('/media/') ? img.split('?')[0] : img.trim()))
    .filter(Boolean)
    .slice(0, 30);
  const nextAt = computeNextPhotoRotationRunUtc({
    enabled: input.enabled,
    startDate: input.startDate,
    dailyTime: input.dailyTime,
    timezoneLabel: resolvedTz,
    lastRunDate: null,
  });

  const info = db
    .prepare(
      `INSERT INTO photo_rotation_campaigns (
        linked_product_id, product_name, etsy_url, notes, images_json,
        framing_mode, board_id, board_name, board_matching_mode,
        rotation_order, daily_time, timezone_label, start_date,
        enabled, auto_publish, next_scheduled_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.linkedProductId,
      input.productName.trim(),
      input.etsyUrl.trim(),
      input.notes.trim(),
      JSON.stringify(cleanImages),
      input.framingMode,
      input.boardId,
      input.boardName,
      input.boardMatchingMode,
      input.rotationOrder,
      input.dailyTime,
      resolvedTz,
      input.startDate,
      input.enabled ? 1 : 0,
      input.autoPublish ? 1 : 0,
      nextAt
    );

  return getPhotoRotationCampaignById(Number(info.lastInsertRowid))!;
}

export function updatePhotoRotationCampaign(
  id: number,
  patch: Partial<{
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
  }>
): PhotoRotationCampaign | null {
  const existing = getPhotoRotationCampaignById(id);
  if (!existing) return null;

  const nextTz = resolveIanaTimeZone(patch.timezoneLabel ?? existing.timezoneLabel);
  const nextDailyTime = patch.dailyTime ?? existing.dailyTime;
  const nextStartDate = patch.startDate ?? existing.startDate;
  const nextEnabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;
  const rawNextImages = patch.images ?? existing.images;
  const cleanImages = rawNextImages
    .map((img) => (img.startsWith('/media/') ? img.split('?')[0] : img.trim()))
    .filter(Boolean)
    .slice(0, 30);

  const clampedUsed = existing.usedPhotoIndices.filter((i) => i >= 0 && i < cleanImages.length);
  const nextLastIdx =
    existing.lastPhotoIndex !== null && existing.lastPhotoIndex < cleanImages.length
      ? existing.lastPhotoIndex
      : null;

  const nextAt = computeNextPhotoRotationRunUtc({
    enabled: nextEnabled,
    startDate: nextStartDate,
    dailyTime: nextDailyTime,
    timezoneLabel: nextTz,
    lastRunDate: existing.lastRunDate,
  });

  db.prepare(
    `UPDATE photo_rotation_campaigns
     SET linked_product_id = ?,
         product_name = ?,
         etsy_url = ?,
         notes = ?,
         images_json = ?,
         framing_mode = ?,
         board_id = ?,
         board_name = ?,
         board_matching_mode = ?,
         rotation_order = ?,
         daily_time = ?,
         timezone_label = ?,
         start_date = ?,
         enabled = ?,
         auto_publish = ?,
         used_photo_indices_json = ?,
         last_photo_index = ?,
         next_scheduled_at = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    patch.linkedProductId !== undefined ? patch.linkedProductId : existing.linkedProductId,
    (patch.productName ?? existing.productName).trim(),
    (patch.etsyUrl ?? existing.etsyUrl).trim(),
    (patch.notes ?? existing.notes).trim(),
    JSON.stringify(cleanImages),
    patch.framingMode ?? existing.framingMode,
    patch.boardId !== undefined ? patch.boardId : existing.boardId,
    patch.boardName !== undefined ? patch.boardName : existing.boardName,
    patch.boardMatchingMode ?? existing.boardMatchingMode,
    patch.rotationOrder ?? existing.rotationOrder,
    nextDailyTime,
    nextTz,
    nextStartDate,
    nextEnabled ? 1 : 0,
    (patch.autoPublish !== undefined ? patch.autoPublish : existing.autoPublish) ? 1 : 0,
    JSON.stringify(clampedUsed),
    nextLastIdx,
    nextAt,
    id
  );

  return getPhotoRotationCampaignById(id);
}

export function deletePhotoRotationCampaign(id: number): boolean {
  const res = db.prepare(`DELETE FROM photo_rotation_campaigns WHERE id = ?`).run(id);
  return res.changes > 0;
}

export function pickNextPhotoIndexForRotation(campaign: PhotoRotationCampaign): {
  chosenIndex: number;
  cycleReset: boolean;
  nextUsedIndices: number[];
  nextCycleNumber: number;
} {
  const total = campaign.images.length;
  if (total <= 0) {
    throw new Error('This photo rotation campaign has no photos left.');
  }
  if (total === 1) {
    const cycleReset = campaign.usedPhotoIndices.includes(0);
    return {
      chosenIndex: 0,
      cycleReset,
      nextUsedIndices: [0],
      nextCycleNumber: cycleReset ? campaign.cycleNumber + 1 : campaign.cycleNumber,
    };
  }

  const usedSet = new Set(campaign.usedPhotoIndices.filter((i) => i >= 0 && i < total));
  let candidates: number[] = [];
  for (let i = 0; i < total; i++) {
    if (!usedSet.has(i)) candidates.push(i);
  }

  let cycleReset = false;
  let nextCycleNumber = campaign.cycleNumber;
  if (candidates.length === 0) {
    cycleReset = true;
    nextCycleNumber = campaign.cycleNumber + 1;
    usedSet.clear();
    for (let i = 0; i < total; i++) {
      if (i !== campaign.lastPhotoIndex) {
        candidates.push(i);
      }
    }
    if (candidates.length === 0) {
      candidates = Array.from({ length: total }, (_, i) => i);
    }
  }

  const chosenIndex =
    campaign.rotationOrder === 'random'
      ? candidates[crypto.randomInt(0, candidates.length)]
      : candidates[0];

  const nextUsedIndices = cycleReset ? [chosenIndex] : Array.from(new Set([...usedSet, chosenIndex]));
  return { chosenIndex, cycleReset, nextUsedIndices, nextCycleNumber };
}

export function recordPhotoRotationRun(params: {
  id: number;
  chosenIndex: number;
  nextUsedIndices: number[];
  nextCycleNumber: number;
  runDate: string | null;
  summary: string;
}): PhotoRotationCampaign | null {
  const existing = getPhotoRotationCampaignById(params.id);
  if (!existing) return null;

  const effectiveRunDate = params.runDate ?? existing.lastRunDate;
  const nextAt = computeNextPhotoRotationRunUtc({
    enabled: existing.enabled,
    startDate: existing.startDate,
    dailyTime: existing.dailyTime,
    timezoneLabel: existing.timezoneLabel,
    lastRunDate: effectiveRunDate,
  });

  db.prepare(
    `UPDATE photo_rotation_campaigns
     SET used_photo_indices_json = ?,
         last_photo_index = ?,
         cycle_number = ?,
         total_runs = ?,
         last_run_date = ?,
         last_run_at = datetime('now'),
         last_run_summary = ?,
         next_scheduled_at = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    JSON.stringify(params.nextUsedIndices),
    params.chosenIndex,
    params.nextCycleNumber,
    existing.totalRuns + 1,
    effectiveRunDate,
    params.summary,
    nextAt,
    params.id
  );

  return getPhotoRotationCampaignById(params.id);
}

export function resetPhotoRotationCampaignCycle(id: number): PhotoRotationCampaign | null {
  const existing = getPhotoRotationCampaignById(id);
  if (!existing) return null;

  db.prepare(
    `UPDATE photo_rotation_campaigns
     SET used_photo_indices_json = '[]',
         last_photo_index = NULL,
         cycle_number = 1,
         last_run_summary = 'Cycle reset — next run will start fresh from photo 1.',
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(id);

  return getPhotoRotationCampaignById(id);
}

export function listDuePhotoRotationCampaigns(now: Date = new Date()): PhotoRotationCampaign[] {
  const rows = db
    .prepare(`SELECT * FROM photo_rotation_campaigns WHERE enabled = 1 ORDER BY id ASC`)
    .all() as Record<string, unknown>[];
  const campaigns = rows.map(mapPhotoRotationCampaignRow);

  return campaigns.filter((c) => {
    if (!c.enabled || c.images.length === 0) return false;
    const tz = resolveIanaTimeZone(c.timezoneLabel);
    const zoneNow = getNowPartsInZone(tz, now);
    if (c.startDate && zoneNow.dateStr < c.startDate) return false;
    if (c.lastRunDate === zoneNow.dateStr) return false;

    const match = String(c.dailyTime || '19:00').trim().match(/^(\d{2}):(\d{2})$/);
    if (!match) return false;
    const targetMinutes = Number(match[1]) * 60 + Number(match[2]);
    return zoneNow.totalMinutes >= targetMinutes;
  });
}

