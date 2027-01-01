// lib/backup — shared backup/restore plumbing used by the admin download
// route, the weekly-email cron, and the restore importer.
//
// BACKUP_TABLES is the single source of truth for which tables are part of a
// backup, AND the order matters: parents first (users → bookings → the
// booking_* children), so a restore that inserts in this order satisfies
// foreign keys when loading into a fresh database.
//
// A backup is a plain JSON object:
//   { meta: {...}, tables: { <table>: [ ...rows ] } }
// This is DATA only — it does not include Supabase Storage files (logos,
// PDFs, images, videos), auth passwords, or RLS policies. See the admin
// "Files export" for the bucket, and Supabase PITR for everything else.

import { createAdminClient } from '@/lib/supabase/admin';

export const BACKUP_FORMAT = 'gdc-json-backup-v1';

// Order is dependency-safe for restore (parents before children).
export const BACKUP_TABLES = [
  'users',
  'bookings',
  'booking_payments',
  'booking_planners',
  'booking_riders',
  'booking_guestlists',
  'booking_change_requests',
  'contracts',
  'messages',
  'team_members',
  'team_activity_log',
  'planners',
  'discount_codes',
  'comp_codes',
  'code_redemptions',
  'comp_code_redemptions',
  'site_sales',
  'profile_claims',
] as const;

export type BackupTable = (typeof BACKUP_TABLES)[number];

export interface BackupPayload {
  meta: {
    app: string;
    generated_at: string;
    format: string;
    table_counts: Record<string, number>;
    skipped?: Record<string, string>;
    note: string;
  };
  tables: Record<string, unknown[]>;
}

const PAGE = 1000; // Supabase caps a single select at 1000 rows — page through.

// Minimal structural typing for the dynamic-table reads/writes (the generated
// per-table typings can't cover a name chosen at runtime).
type AdminLike = {
  from: (t: string) => {
    select: (c: string) => {
      order: (c: string, o: { ascending: boolean }) => { range: (a: number, b: number) => Promise<{ data: unknown[] | null; error: unknown }> };
      range: (a: number, b: number) => Promise<{ data: unknown[] | null; error: unknown }>;
    };
    upsert: (rows: unknown[]) => Promise<{ error: unknown }>;
  };
};

/** Read every backup table into one JSON payload. */
export async function buildBackup(): Promise<BackupPayload> {
  const admin = createAdminClient() as unknown as AdminLike;
  const tables: Record<string, unknown[]> = {};
  const counts: Record<string, number> = {};
  const errors: Record<string, string> = {};

  for (const table of BACKUP_TABLES) {
    try {
      const rows: unknown[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await admin
          .from(table)
          .select('*')
          .order('created_at', { ascending: true })
          .range(from, from + PAGE - 1);
        if (error) {
          // Some tables may not have created_at — retry without the order.
          const retry = await admin.from(table).select('*').range(from, from + PAGE - 1);
          if (retry.error) throw retry.error;
          const batch = retry.data || [];
          rows.push(...batch);
          if (batch.length < PAGE) break;
          continue;
        }
        const batch = data || [];
        rows.push(...batch);
        if (batch.length < PAGE) break;
      }
      tables[table] = rows;
      counts[table] = rows.length;
    } catch (e) {
      errors[table] = e instanceof Error ? e.message : String(e);
    }
  }

  return {
    meta: {
      app: 'Global DJ Connect',
      generated_at: new Date().toISOString(),
      format: BACKUP_FORMAT,
      table_counts: counts,
      ...(Object.keys(errors).length ? { skipped: errors } : {}),
      note: 'Data export only. Does not include Supabase Storage files (logos, PDFs, images, videos), auth passwords, or RLS policies.',
    },
    tables,
  };
}

export interface RestoreResult {
  restored: Record<string, number>;
  errors: Record<string, string>;
}

/**
 * Load a backup payload back into the database by UPSERTING each table's rows
 * (conflict on primary key). Upsert — never delete — so restoring into a live
 * database tops it up rather than wiping rows the file doesn't know about; the
 * intended use is a fresh/empty database. Tables are written in BACKUP_TABLES
 * order so foreign keys resolve. One table's failure is recorded and the rest
 * continue.
 */
export async function restoreBackup(payload: BackupPayload): Promise<RestoreResult> {
  const admin = createAdminClient() as unknown as AdminLike;
  const restored: Record<string, number> = {};
  const errors: Record<string, string> = {};
  const CHUNK = 500;

  for (const table of BACKUP_TABLES) {
    const rows = payload.tables?.[table];
    if (!Array.isArray(rows) || rows.length === 0) continue;
    try {
      let done = 0;
      for (let i = 0; i < rows.length; i += CHUNK) {
        const chunk = rows.slice(i, i + CHUNK);
        const { error } = await admin.from(table).upsert(chunk);
        if (error) throw error;
        done += chunk.length;
      }
      restored[table] = done;
    } catch (e) {
      errors[table] = e instanceof Error ? e.message : String(e);
    }
  }

  return { restored, errors };
}

/** Validate that an uploaded object looks like one of our backups. */
export function isBackupPayload(v: unknown): v is BackupPayload {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  const meta = o.meta as Record<string, unknown> | undefined;
  return !!meta && meta.format === BACKUP_FORMAT && !!o.tables && typeof o.tables === 'object';
}
