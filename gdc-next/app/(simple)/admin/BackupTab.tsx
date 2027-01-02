'use client';

// Admin → Backup tab. Three tools:
//   1. Download a JSON copy of the core business tables (data export).
//   2. Download every uploaded FILE in the storage bucket (logos, PDFs, images,
//      videos) as one zip — built in the browser from a server-provided
//      manifest, so the heavy bytes never pass through a serverless function.
//   3. Restore a backup JSON back into the database (upsert; type-to-confirm).
// A weekly emailed copy of (1) is sent automatically by a scheduled job.

import { useRef, useState } from 'react';
import styles from './admin.module.css';

export default function BackupTab() {
  // ── Download JSON ───────────────────────────────────────────────────────
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function download() {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const res = await fetch('/api/admin/backup', { cache: 'no-store' });
      if (!res.ok) throw new Error(res.status === 403 ? 'Not authorized.' : `Backup failed (${res.status}).`);
      const blob = await res.blob();
      const cd = res.headers.get('Content-Disposition') || '';
      const name = cd.match(/filename="([^"]+)"/)?.[1] || `gdc-backup-${new Date().toISOString().slice(0, 10)}.json`;
      triggerDownload(blob, name);
      setMsg(`Downloaded ${name} (${(blob.size / (1024 * 1024)).toFixed(2)} MB).`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Something went wrong.');
    } finally { setBusy(false); }
  }

  // ── Download files (client-side zip) ────────────────────────────────────
  const [filesBusy, setFilesBusy] = useState(false);
  const [filesMsg, setFilesMsg] = useState<string | null>(null);
  const [filesErr, setFilesErr] = useState<string | null>(null);
  const [filesProg, setFilesProg] = useState<string | null>(null);

  async function downloadFiles() {
    setFilesBusy(true); setFilesErr(null); setFilesMsg(null); setFilesProg(null);
    try {
      const res = await fetch('/api/admin/storage-manifest', { cache: 'no-store' });
      if (!res.ok) throw new Error(res.status === 403 ? 'Not authorized.' : `Couldn\u2019t list files (${res.status}).`);
      const manifest = await res.json() as {
        count: number; total_bytes: number; truncated?: boolean;
        accounts?: Record<string, { name: string | null; email: string | null; role: string | null }>;
        files: Array<{ path: string; publicUrl: string }>;
      };
      if (!manifest.files.length) { setFilesMsg('No files found in storage.'); return; }

      // Rename each top-level folder (an account UUID) to a readable label so
      // you can tell whose files are whose. "anthony-ligo__host__3f15f2/…".
      const accounts = manifest.accounts || {};
      const labelFor = (id: string): string => {
        const a = accounts[id];
        if (!a) return id; // not an account folder (leave as-is) — an orphan
        const nameSlug = (a.name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'account';
        // Keep the email readable in the folder name: "@" → "_at_", drop only
        // characters a file system wouldn't allow.
        const emailSlug = (a.email || '').trim().toLowerCase().replace(/@/g, '_at_').replace(/[^a-z0-9._+-]/g, '') || 'no-email';
        return `${nameSlug}__${emailSlug}__${a.role || 'user'}__${id.slice(0, 6)}`;
      };
      const zipPath = (path: string): string => {
        const slash = path.indexOf('/');
        if (slash < 0) return path;
        const head = path.slice(0, slash);
        return `${labelFor(head)}/${path.slice(slash + 1)}`;
      };

      const approxMb = (manifest.total_bytes / (1024 * 1024)).toFixed(0);
      if (!confirm(`Download ${manifest.count} files (~${approxMb} MB) and zip them in your browser? This can take a while for large buckets.`)) {
        setFilesBusy(false); return;
      }

      const JSZip = (await import('jszip')).default;
      const zip = new JSZip();
      let done = 0;
      for (const f of manifest.files) {
        try {
          const r = await fetch(f.publicUrl, { cache: 'no-store' });
          if (r.ok) zip.file(zipPath(f.path), await r.blob());
        } catch { /* skip a file that won't fetch */ }
        done++;
        if (done % 5 === 0 || done === manifest.files.length) {
          setFilesProg(`Fetched ${done} / ${manifest.files.length}\u2026`);
          await new Promise((res2) => setTimeout(res2, 0)); // let the UI paint
        }
      }
      setFilesProg('Building zip\u2026');
      const blob = await zip.generateAsync({ type: 'blob' });
      const name = `gdc-files-${new Date().toISOString().slice(0, 10)}.zip`;
      triggerDownload(blob, name);
      setFilesMsg(`Downloaded ${name} (${(blob.size / (1024 * 1024)).toFixed(1)} MB, ${manifest.count} files)${manifest.truncated ? ' — note: list was capped, some files may be missing.' : '.'}`);
    } catch (e) {
      setFilesErr(e instanceof Error ? e.message : 'Something went wrong.');
    } finally { setFilesBusy(false); setFilesProg(null); }
  }

  // ── Restore from file ───────────────────────────────────────────────────
  const fileRef = useRef<HTMLInputElement>(null);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [confirmText, setConfirmText] = useState('');
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreMsg, setRestoreMsg] = useState<string | null>(null);
  const [restoreErr, setRestoreErr] = useState<string | null>(null);

  async function doRestore() {
    if (!restoreFile) { setRestoreErr('Choose a backup file first.'); return; }
    if (confirmText !== 'RESTORE') { setRestoreErr('Type RESTORE to confirm.'); return; }
    if (!confirm('Restore this backup into the live database? Existing rows with the same ID will be overwritten. This cannot be undone.')) return;
    setRestoreBusy(true); setRestoreErr(null); setRestoreMsg(null);
    try {
      const text = await restoreFile.text();
      let backup: unknown;
      try { backup = JSON.parse(text); } catch { throw new Error('That file isn\u2019t valid JSON.'); }
      const res = await fetch('/api/admin/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: 'RESTORE', backup }),
      });
      const j = await res.json();
      if (!res.ok && res.status !== 207) throw new Error(j?.error || `Restore failed (${res.status}).`);
      const total = Object.values(j.restored || {}).reduce((n: number, v) => n + (v as number), 0);
      const errs = j.errors ? ` Some tables had errors: ${Object.keys(j.errors).join(', ')}.` : '';
      setRestoreMsg(`Restored ${total.toLocaleString()} rows across ${Object.keys(j.restored || {}).length} tables.${errs}`);
      setConfirmText(''); setRestoreFile(null); if (fileRef.current) fileRef.current.value = '';
    } catch (e) {
      setRestoreErr(e instanceof Error ? e.message : 'Something went wrong.');
    } finally { setRestoreBusy(false); }
  }

  // ── Restore a single account ────────────────────────────────────────────
  const acctFileRef = useRef<HTMLInputElement>(null);
  const [acctBackup, setAcctBackup] = useState<BackupFile | null>(null);
  const [acctSearch, setAcctSearch] = useState('');
  const [acctPicked, setAcctPicked] = useState<BackupUser | null>(null);
  const [acctBusy, setAcctBusy] = useState(false);
  const [acctMsg, setAcctMsg] = useState<string | null>(null);
  const [acctErr, setAcctErr] = useState<string | null>(null);

  async function onAcctFile(e: React.ChangeEvent<HTMLInputElement>) {
    setAcctBackup(null); setAcctPicked(null); setAcctMsg(null); setAcctErr(null); setAcctSearch('');
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as BackupFile;
      if (parsed?.meta?.format !== 'gdc-json-backup-v1' || !parsed.tables?.users) {
        throw new Error('Not a recognized Global DJ Connect backup.');
      }
      setAcctBackup(parsed);
    } catch (e2) {
      setAcctErr(e2 instanceof Error ? e2.message : 'Could not read that file.');
    }
  }

  // Build a subset backup: the picked account plus every row anywhere in the
  // file that references that account's id OR one of its bookings' ids. Keeps
  // the same format/meta so the existing restore endpoint accepts it, and
  // naturally excludes global tables (discount codes, site sales) that don't
  // reference a specific user.
  function buildAccountSubset(backup: BackupFile, userId: string): { tables: Record<string, unknown[]>; counts: Record<string, number> } {
    const out: Record<string, unknown[]> = {};
    const rowRefs = (row: unknown, ids: Set<string>): boolean => {
      if (!row || typeof row !== 'object') return false;
      for (const v of Object.values(row as Record<string, unknown>)) {
        if (typeof v === 'string' && ids.has(v)) return true;
      }
      return false;
    };
    // The account row itself.
    const userRow = (backup.tables.users || []).find((u) => (u as { id?: string }).id === userId);
    out.users = userRow ? [userRow] : [];
    // Its bookings → collect their ids.
    const bookingIds = new Set<string>();
    const idSet = new Set<string>([userId]);
    const bookings = (backup.tables.bookings || []).filter((b) => rowRefs(b, idSet));
    for (const b of bookings) { const id = (b as { id?: string }).id; if (id) bookingIds.add(id); }
    out.bookings = bookings;
    // Every other table: rows referencing the user id or one of those bookings.
    const linkIds = new Set<string>([userId, ...bookingIds]);
    for (const table of Object.keys(backup.tables)) {
      if (table === 'users' || table === 'bookings') continue;
      out[table] = (backup.tables[table] || []).filter((r) => rowRefs(r, linkIds));
    }
    const counts: Record<string, number> = {};
    for (const [t, rows] of Object.entries(out)) if (rows.length) counts[t] = rows.length;
    return { tables: out, counts };
  }

  const acctList: BackupUser[] = acctBackup
    ? (acctBackup.tables.users as BackupUser[] || []).filter((u) => {
        const q = acctSearch.trim().toLowerCase();
        if (!q) return true;
        return [u.name, u.email, u.contact_email, u.slug, u.id].some((v) => (v || '').toLowerCase().includes(q));
      }).slice(0, 25)
    : [];

  async function doAccountRestore() {
    if (!acctBackup || !acctPicked) return;
    const { tables, counts } = buildAccountSubset(acctBackup, acctPicked.id);
    const total = Object.values(counts).reduce((n, v) => n + v, 0);
    const label = acctPicked.name || acctPicked.email || acctPicked.id;
    if (!confirm(`Restore "${label}" and ${total} related rows (${Object.keys(counts).join(', ')})? Existing rows with the same ID are overwritten. This can't be undone.`)) return;
    setAcctBusy(true); setAcctErr(null); setAcctMsg(null);
    try {
      const subset = { meta: acctBackup.meta, tables };
      const res = await fetch('/api/admin/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: 'RESTORE', backup: subset }),
      });
      const j = await res.json();
      if (!res.ok && res.status !== 207) throw new Error(j?.error || `Restore failed (${res.status}).`);
      const restored = Object.values(j.restored || {}).reduce((n: number, v) => n + (v as number), 0);
      const errs = j.errors ? ` Some tables had errors: ${Object.keys(j.errors).join(', ')}.` : '';
      setAcctMsg(`Restored "${label}" — ${restored.toLocaleString()} rows across ${Object.keys(j.restored || {}).length} tables.${errs}`);
    } catch (e) {
      setAcctErr(e instanceof Error ? e.message : 'Something went wrong.');
    } finally { setAcctBusy(false); }
  }

  return (
    <div style={{ maxWidth: 680 }}>
      {/* 1 — Download JSON */}
      <h2 style={hStyle}>Download a backup</h2>
      <p style={pStyle}>
        Saves a JSON copy of your core data — bookings, payments, users, planners,
        riders, guest lists, contracts, messages, discount &amp; comp codes, and
        site sales. A copy is also emailed to you automatically every Monday.
      </p>
      <button type="button" onClick={download} disabled={busy} className={styles.btn} style={{ opacity: busy ? 0.6 : 1 }}>
        {busy ? 'Preparing backup…' : '💾 Download backup (JSON)'}
      </button>
      {msg && <p style={okStyle}>{msg}</p>}
      {err && <p style={errStyle}>{err}</p>}

      {/* 2 — Download files */}
      <h2 style={{ ...hStyle, marginTop: '2rem' }}>Download uploaded files</h2>
      <p style={pStyle}>
        Zips every uploaded file in storage — logos, rider PDFs, gallery images,
        and package/add-on photos &amp; videos. Built in your browser, so a big
        library can take a while and use memory. This is the piece the JSON
        backup doesn&apos;t cover.
      </p>
      <button type="button" onClick={downloadFiles} disabled={filesBusy} className={styles.btn} style={{ opacity: filesBusy ? 0.6 : 1 }}>
        {filesBusy ? 'Working…' : '🗂️ Download all files (ZIP)'}
      </button>
      {filesProg && <p style={{ ...pStyle, marginTop: '.6rem', marginBottom: 0 }}>{filesProg}</p>}
      {filesMsg && <p style={okStyle}>{filesMsg}</p>}
      {filesErr && <p style={errStyle}>{filesErr}</p>}

      {/* 3 — Restore */}
      <h2 style={{ ...hStyle, marginTop: '2rem', color: '#ffb4b4' }}>Restore from a backup file</h2>
      <div style={{ padding: '.9rem 1rem', border: '1px solid rgba(255,90,90,.4)', borderRadius: 8, background: 'rgba(255,90,90,.06)' }}>
        <p style={{ ...pStyle, marginBottom: '.75rem' }}>
          Loads a backup JSON back into the database. Rows are added or updated by
          ID — existing rows with the same ID are <strong>overwritten</strong>. Intended
          for restoring into a fresh database. It does not delete rows the file
          doesn&apos;t contain, and it can&apos;t be undone. Files and passwords are not
          restored by this.
        </p>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          onChange={(e) => { setRestoreFile(e.target.files?.[0] || null); setRestoreErr(null); setRestoreMsg(null); }}
          style={{ display: 'block', marginBottom: '.75rem', color: 'var(--muted,#9aa0a6)', fontSize: '.85rem' }}
        />
        <label style={{ display: 'block', fontSize: '.8rem', color: 'var(--muted,#9aa0a6)', marginBottom: '.35rem' }}>
          Type <strong style={{ color: '#ffb4b4' }}>RESTORE</strong> to enable the button:
        </label>
        <input
          type="text"
          value={confirmText}
          onChange={(e) => setConfirmText(e.target.value)}
          placeholder="RESTORE"
          style={{ width: 160, padding: '.5rem .7rem', borderRadius: 8, border: '1px solid rgba(255,255,255,.18)', background: 'rgba(0,0,0,.25)', color: '#fff', marginBottom: '.75rem', letterSpacing: '.1em' }}
        />
        <div>
          <button
            type="button"
            onClick={doRestore}
            disabled={restoreBusy || confirmText !== 'RESTORE' || !restoreFile}
            className={styles.btn}
            style={{ opacity: (restoreBusy || confirmText !== 'RESTORE' || !restoreFile) ? 0.5 : 1, background: '#c0392b', borderColor: '#c0392b' }}
          >
            {restoreBusy ? 'Restoring…' : '⚠️ Restore from file'}
          </button>
        </div>
        {restoreMsg && <p style={okStyle}>{restoreMsg}</p>}
        {restoreErr && <p style={errStyle}>{restoreErr}</p>}
      </div>

      {/* 3b — Restore a single account */}
      <h2 style={{ ...hStyle, marginTop: '2rem' }}>Restore a single account</h2>
      <p style={pStyle}>
        Pick an account from a backup file and restore just that account and
        everything tied to it — its bookings, payments, contracts, planners,
        riders, guest lists, messages, and team links. Other accounts are left
        untouched. Same overwrite-by-ID rule as a full restore.
      </p>
      <input
        ref={acctFileRef}
        type="file"
        accept="application/json,.json"
        onChange={onAcctFile}
        style={{ display: 'block', marginBottom: '.75rem', color: 'var(--muted,#9aa0a6)', fontSize: '.85rem' }}
      />
      {acctBackup && (
        <>
          <input
            type="text"
            value={acctSearch}
            onChange={(e) => setAcctSearch(e.target.value)}
            placeholder="Search by name, email, or slug…"
            style={{ width: '100%', maxWidth: 360, padding: '.5rem .7rem', borderRadius: 8, border: '1px solid rgba(255,255,255,.18)', background: 'rgba(0,0,0,.25)', color: '#fff', marginBottom: '.6rem' }}
          />
          <div style={{ maxHeight: 260, overflowY: 'auto', border: '1px solid rgba(255,255,255,.12)', borderRadius: 8 }}>
            {acctList.length === 0 && <div style={{ padding: '.7rem', color: 'var(--muted,#9aa0a6)', fontSize: '.85rem' }}>No matches.</div>}
            {acctList.map((u) => {
              const picked = acctPicked?.id === u.id;
              return (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => { setAcctPicked(u); setAcctMsg(null); setAcctErr(null); }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left', padding: '.55rem .7rem',
                    background: picked ? 'rgba(0,224,164,.14)' : 'transparent',
                    border: 'none', borderBottom: '1px solid rgba(255,255,255,.06)',
                    color: '#fff', cursor: 'pointer', fontSize: '.85rem',
                  }}
                >
                  <strong>{u.name || '(no name)'}</strong>
                  <span style={{ color: 'var(--muted,#9aa0a6)' }}> · {u.email || u.contact_email || '—'} · {u.role || '—'}</span>
                </button>
              );
            })}
          </div>
          {acctPicked && (
            <button
              type="button"
              onClick={doAccountRestore}
              disabled={acctBusy}
              className={styles.btn}
              style={{ marginTop: '.85rem', opacity: acctBusy ? 0.5 : 1, background: '#c0392b', borderColor: '#c0392b' }}
            >
              {acctBusy ? 'Restoring…' : `⚠️ Restore "${acctPicked.name || acctPicked.email || acctPicked.id}"`}
            </button>
          )}
        </>
      )}
      {acctMsg && <p style={okStyle}>{acctMsg}</p>}
      {acctErr && <p style={errStyle}>{acctErr}</p>}

      {/* Good to know */}
      <div style={{ marginTop: '1.5rem', padding: '.9rem 1rem', border: '1px solid var(--border, rgba(255,255,255,.14))', borderRadius: 8, background: 'rgba(255,255,255,.03)' }}>
        <div style={{ fontSize: '.72rem', fontWeight: 800, letterSpacing: '.1em', textTransform: 'uppercase', color: 'var(--muted, #9aa0a6)', marginBottom: '.4rem' }}>Good to know</div>
        <p style={{ color: 'var(--muted, #9aa0a6)', fontSize: '.82rem', lineHeight: 1.5, margin: 0 }}>
          The JSON backup is data only — it does <strong>not</strong> include login passwords
          or database policies. The Files export covers uploaded media. For true
          point-in-time recovery of everything at once, keep Supabase&apos;s own
          backups / PITR on — these tools are a copy you control, on top of that.
        </p>
      </div>
    </div>
  );
}

function triggerDownload(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}

interface BackupUser { id: string; name?: string | null; email?: string | null; contact_email?: string | null; slug?: string | null; role?: string | null }
interface BackupFile { meta: { format?: string; [k: string]: unknown }; tables: Record<string, unknown[]> }

const hStyle: React.CSSProperties = { fontFamily: "'Bebas Neue', Impact, sans-serif", fontSize: '1.6rem', letterSpacing: '.03em', margin: '0 0 .5rem' };
const pStyle: React.CSSProperties = { color: 'var(--muted, #9aa0a6)', fontSize: '.92rem', lineHeight: 1.5, margin: '0 0 1rem' };
const okStyle: React.CSSProperties = { color: 'var(--neon, #00e0a4)', fontSize: '.88rem', marginTop: '.85rem' };
const errStyle: React.CSSProperties = { color: '#ff6b6b', fontSize: '.88rem', marginTop: '.85rem' };
