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
      const manifest = await res.json() as { count: number; total_bytes: number; truncated?: boolean; files: Array<{ path: string; publicUrl: string }> };
      if (!manifest.files.length) { setFilesMsg('No files found in storage.'); return; }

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
          if (r.ok) zip.file(f.path, await r.blob());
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

const hStyle: React.CSSProperties = { fontFamily: "'Bebas Neue', Impact, sans-serif", fontSize: '1.6rem', letterSpacing: '.03em', margin: '0 0 .5rem' };
const pStyle: React.CSSProperties = { color: 'var(--muted, #9aa0a6)', fontSize: '.92rem', lineHeight: 1.5, margin: '0 0 1rem' };
const okStyle: React.CSSProperties = { color: 'var(--neon, #00e0a4)', fontSize: '.88rem', marginTop: '.85rem' };
const errStyle: React.CSSProperties = { color: '#ff6b6b', fontSize: '.88rem', marginTop: '.85rem' };
