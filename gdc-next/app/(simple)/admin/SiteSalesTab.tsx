'use client';

// SiteSalesTab — admin "Promotions": SITE-WIDE SALES (auto-applied, no code).
//   • percent → a % off paid plans at checkout (Stripe coupon), applied to
//     everyone; bigger of it and a personal code wins.
//   • free    → new DJ signups during the window get free access (a plan for N
//     months), no card; they drop to Free when it ends.
// Scheduled by a date window + an on/off toggle.

import { useState } from 'react';
import styles from './admin.module.css';
import {
  createSiteSaleAction,
  editSiteSaleAction,
  deactivateSiteSaleAction,
  deleteSiteSaleAction,
  listCodeRedemptionsAction,
  type SiteSaleRow,
  type CodeRedemption,
} from './actions';
import { TIER_LABELS } from '@/lib/access';

const PERCENTS = Array.from({ length: 99 }, (_, i) => i + 1);
const TIER_OPTIONS = [1, 2, 3, 4] as const;

export default function SiteSalesTab({ initialSales }: { initialSales: SiteSaleRow[] }) {
  const [sales, setSales] = useState<SiteSaleRow[]>(initialSales);
  const [kind, setKind] = useState<'percent' | 'free'>('percent');
  const [percent, setPercent] = useState(20);
  const [appliesTo, setAppliesTo] = useState<'monthly' | 'yearly' | 'both'>('monthly');
  const [tier, setTier] = useState(2);
  const [months, setMonths] = useState(1);
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [fb, setFb] = useState<{ msg: string; ok: boolean } | null>(null);
  // When set, the form edits an existing sale instead of creating one. The
  // sale KIND is fixed while editing (a different kind is a different sale).
  const [editingId, setEditingId] = useState<string | null>(null);
  // Expanded row + per-sale cache of who redeemed it (loaded on first open).
  const [openId, setOpenId] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [reds, setReds] = useState<Record<string, CodeRedemption[]>>({});

  async function toggleRow(id: string) {
    if (openId === id) { setOpenId(null); return; }
    setOpenId(id);
    if (!reds[id]) {
      setLoadingId(id);
      try {
        const res = await listCodeRedemptionsAction('sale', id);
        setReds((prev) => ({ ...prev, [id]: res.redemptions || [] }));
      } catch {
        setReds((prev) => ({ ...prev, [id]: [] }));
      } finally {
        setLoadingId(null);
      }
    }
  }

  function resetForm() {
    setStartsAt(''); setEndsAt(''); setNote(''); setPercent(20); setAppliesTo('monthly'); setTier(2); setMonths(1);
    setKind('percent'); setEditingId(null);
  }

  function startEdit(s: SiteSaleRow) {
    setFb(null);
    setEditingId(s.id);
    setKind(s.kind);
    if (s.kind === 'percent') {
      setPercent(s.percent_off ?? 20);
      setAppliesTo((s.applies_to as 'monthly' | 'yearly' | 'both') ?? 'monthly');
    } else {
      setTier(s.grant_tier ?? 2);
      setMonths(s.grant_months ?? 1);
    }
    setStartsAt(s.starts_at ? s.starts_at.slice(0, 10) : '');
    setEndsAt(s.ends_at ? s.ends_at.slice(0, 10) : '');
  }

  async function submit() {
    setFb(null);
    setBusy(true);
    try {
      if (editingId) {
        const res = await editSiteSaleAction(editingId, {
          percent_off: kind === 'percent' ? percent : null,
          applies_to: kind === 'percent' ? appliesTo : null,
          grant_tier: kind === 'free' ? tier : null,
          grant_months: kind === 'free' ? months : null,
          starts_at: startsAt || null,
          ends_at: endsAt || null,
        });
        if (res.success && res.sale) {
          setSales((prev) => prev.map((x) => (x.id === editingId ? (res.sale as SiteSaleRow) : x)));
          resetForm();
          setFb({ msg: '✓ Sale updated', ok: true });
        } else {
          setFb({ msg: '✗ ' + (res.error || 'Update failed'), ok: false });
        }
      } else {
        const res = await createSiteSaleAction({
          kind,
          percent_off: kind === 'percent' ? percent : null,
          applies_to: kind === 'percent' ? appliesTo : null,
          grant_tier: kind === 'free' ? tier : null,
          grant_months: kind === 'free' ? months : null,
          starts_at: startsAt || null,
          ends_at: endsAt || null,
          note: note || null,
        });
        if (res.success && res.sale) {
          setSales((prev) => [res.sale as SiteSaleRow, ...prev]);
          resetForm();
          setFb({ msg: '✓ Sale created', ok: true });
        } else {
          setFb({ msg: '✗ ' + (res.error || 'Create failed'), ok: false });
        }
      }
    } catch (e) {
      setFb({ msg: '✗ ' + (e as Error).message, ok: false });
    } finally {
      setBusy(false);
    }
  }

  async function remove(s: SiteSaleRow) {
    if (!confirm('Delete this site-wide sale? This removes it (and its Stripe coupon) and can’t be undone.')) return;
    try {
      const res = await deleteSiteSaleAction(s.id);
      if (res.success) {
        setSales((prev) => prev.filter((x) => x.id !== s.id));
        if (editingId === s.id) resetForm();
      } else {
        alert('✗ ' + (res.error || 'Delete failed'));
      }
    } catch (e) {
      alert('✗ ' + (e as Error).message);
    }
  }

  async function toggle(s: SiteSaleRow) {
    const next = !s.active;
    try {
      const res = await deactivateSiteSaleAction(s.id, next);
      if (res.success) setSales((prev) => prev.map((x) => (x.id === s.id ? { ...x, active: next } : x)));
      else alert('✗ ' + (res.error || 'Update failed'));
    } catch (e) {
      alert('✗ ' + (e as Error).message);
    }
  }

  const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : '—');

  return (
    <div>
      <div className={styles.formSectionLabel}>{editingId ? 'Edit Site-Wide Sale' : 'Create Site-Wide Sale'}</div>
      <p className={styles.formHint} style={{ marginTop: '-.25rem', marginBottom: '.7rem' }}>
        A site-wide sale applies automatically to everyone during its date window — no code needed. A <b>% off</b> sale
        discounts paid plans at checkout; a <b>free</b> sale gives new DJ signups free access (no card) that drops to Free when it ends.
      </p>

      <div className={styles.formGrid} style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))' }}>
        <div className={styles.formGroup}>
          <label className={styles.formLabel}>Sale type{editingId ? ' (can’t be changed)' : ''}</label>
          <select className={styles.formSelect} value={kind} disabled={!!editingId} onChange={(e) => setKind(e.target.value as 'percent' | 'free')} style={{ opacity: editingId ? 0.6 : 1 }}>
            <option value="percent">% off paid plans</option>
            <option value="free">Free for new signups (no card)</option>
          </select>
        </div>

        {kind === 'percent' ? (
          <>
            <div className={styles.formGroup}>
              <label className={styles.formLabel}>Percent off</label>
              <select className={styles.formSelect} value={percent} onChange={(e) => setPercent(Number(e.target.value))}>
                {PERCENTS.map((p) => <option key={p} value={p}>{p}% off</option>)}
              </select>
            </div>
            <div className={styles.formGroup}>
              <label className={styles.formLabel}>Applies to</label>
              <select className={styles.formSelect} value={appliesTo} onChange={(e) => setAppliesTo(e.target.value as 'monthly' | 'yearly' | 'both')}>
                <option value="monthly">First month (monthly plans)</option>
                <option value="yearly">First year (yearly plans)</option>
                <option value="both">Every payment (forever)</option>
              </select>
            </div>
          </>
        ) : (
          <>
            <div className={styles.formGroup}>
              <label className={styles.formLabel}>Plan granted free</label>
              <select className={styles.formSelect} value={tier} onChange={(e) => setTier(Number(e.target.value))}>
                {TIER_OPTIONS.map((t) => <option key={t} value={t}>{TIER_LABELS[t]}</option>)}
              </select>
            </div>
            <div className={styles.formGroup}>
              <label className={styles.formLabel}>Months free</label>
              <input className={styles.formInput} type="number" min={1} max={60} value={months} onChange={(e) => setMonths(Number(e.target.value))} />
            </div>
          </>
        )}

        <div className={styles.formGroup}>
          <label className={styles.formLabel}>Starts (blank = now)</label>
          <input className={styles.formInput} type="date" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
        </div>
        <div className={styles.formGroup}>
          <label className={styles.formLabel}>Ends (blank = no end)</label>
          <input className={styles.formInput} type="date" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '.75rem', marginTop: '.6rem' }}>
        <button type="button" onClick={submit} disabled={busy} className={`${styles.btn} ${styles.btnAdmin}`}>
          {busy ? 'Saving…' : editingId ? 'Save Changes' : 'Create Sale'}
        </button>
        {editingId && (
          <button type="button" onClick={resetForm} disabled={busy} className={`${styles.btn} ${styles.btnOutline}`}>
            Cancel
          </button>
        )}
        {fb && <span className={`${styles.formFb} ${fb.ok ? styles.formFbOk : styles.formFbErr}`}>{fb.msg}</span>}
      </div>

      {/* Existing sales */}
      <div className={styles.usersHeaderBar} style={{ marginTop: '1.5rem' }}>
        <div className={styles.formSectionLabel} style={{ margin: 0 }}>Site-Wide Sales</div>
        <div className={styles.usersHeaderRight}>
          <span className={styles.usersCount}>{sales.length} {sales.length === 1 ? 'sale' : 'sales'}</span>
        </div>
      </div>

      {sales.length === 0 ? (
        <div className={styles.emptyAdmin}>No site-wide sales yet.</div>
      ) : (
        <div className={styles.adminList}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '.75rem', padding: '.2rem 1rem .4rem' }}>
            {(() => {
              const h: React.CSSProperties = { fontFamily: "'Space Mono', monospace", fontSize: '.58rem', letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--muted)' };
              return (
                <>
                  <div style={{ ...h, flex: 1.2, minWidth: 130 }}>Sale</div>
                  <div style={{ ...h, flex: 1, minWidth: 100 }}>Applies</div>
                  <div style={{ ...h, flex: 1, minWidth: 100 }}>Window</div>
                  <div style={{ ...h, flex: '0 0 250px', textAlign: 'right' }}>Actions</div>
                </>
              );
            })()}
          </div>
          {sales.map((s) => {
            const isOpen = openId === s.id;
            const rowReds = reds[s.id];
            return (
            <div key={s.id}>
            <div
              className={styles.adminRow}
              onClick={() => toggleRow(s.id)}
              style={{ cursor: 'pointer' }}
              title="Click to see who used this sale"
            >
              <div className={styles.arName}>
                <span style={{ display: 'inline-block', width: '.8rem', color: 'var(--muted)', fontSize: '.7rem' }}>
                  {isOpen ? '▾' : '▸'}
                </span>
                {s.kind === 'percent'
                  ? `${s.percent_off}% off`
                  : `${TIER_LABELS[s.grant_tier as 1 | 2 | 3 | 4] ?? `Tier ${s.grant_tier}`} free · ${s.grant_months} mo`}
                {!s.active && (
                  <span style={{ marginLeft: '.4rem', fontSize: '.55rem', fontWeight: 700, letterSpacing: '.06em', textTransform: 'uppercase', color: '#ff8b8b', border: '1px solid #ff8b8b', borderRadius: 4, padding: '1px 5px' }}>
                    Off
                  </span>
                )}
                {s.note && <span style={{ marginLeft: '.4rem', color: 'var(--muted)', fontSize: '.75rem' }}>· {s.note}</span>}
              </div>
              <div className={styles.arDetail}>
                {s.kind === 'free'
                  ? 'New signups'
                  : s.applies_to === 'monthly' ? 'First month'
                  : s.applies_to === 'yearly' ? 'First year'
                  : 'Every payment'}
              </div>
              <div className={styles.arDetail}>{fmtDate(s.starts_at)} → {fmtDate(s.ends_at)}</div>
              <div style={{ display: 'flex', gap: '.4rem', flexWrap: 'nowrap', flex: '0 0 250px', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); startEdit(s); }}
                  className={`${styles.btn} ${styles.btnOutline} ${styles.btnSmall}`}
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); toggle(s); }}
                  className={`${styles.btn} ${styles.btnOutline} ${styles.btnSmall}`}
                  style={s.active ? { borderColor: '#ff8b8b', color: '#ff8b8b' } : { borderColor: 'var(--neon, #00e0a4)', color: 'var(--neon, #00e0a4)' }}
                >
                  {s.active ? 'Deactivate' : 'Activate'}
                </button>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); remove(s); }}
                  className={`${styles.btn} ${styles.btnOutline} ${styles.btnSmall}`}
                  style={{ borderColor: '#ff6b6b', color: '#ff6b6b' }}
                >
                  Delete
                </button>
              </div>
            </div>

            {isOpen && (
              <div style={{ padding: '.5rem 1rem .9rem 2rem', borderBottom: '1px solid rgba(255,255,255,.06)' }}>
                {loadingId === s.id || rowReds === undefined ? (
                  <div style={{ color: 'var(--muted)', fontSize: '.8rem', padding: '.3rem 0' }}>Loading…</div>
                ) : rowReds.length === 0 ? (
                  <div style={{ color: 'var(--muted)', fontSize: '.8rem', padding: '.3rem 0' }}>No one has used this sale yet.</div>
                ) : (
                  <>
                    <div style={{ fontFamily: "'Space Mono', monospace", fontSize: '.58rem', letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--muted)', marginBottom: '.35rem' }}>
                      {rowReds.length} {rowReds.length === 1 ? 'account' : 'accounts'} used it
                    </div>
                    {rowReds.map((r) => (
                      <div
                        key={r.user_id}
                        style={{ display: 'flex', alignItems: 'baseline', gap: '.6rem', padding: '.28rem 0', borderTop: '1px solid rgba(255,255,255,.04)', fontSize: '.82rem' }}
                      >
                        <div style={{ flex: 1.4, minWidth: 140, color: 'var(--white)' }}>
                          {r.slug ? (
                            <a href={`/${r.slug}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} style={{ color: 'var(--white)' }}>
                              {r.name || 'Unnamed'}
                            </a>
                          ) : (
                            r.name || 'Unnamed'
                          )}
                        </div>
                        <div style={{ flex: 1.6, minWidth: 160, color: 'var(--muted)' }}>{r.email || '—'}</div>
                        <div style={{ flex: '0 0 100px', textAlign: 'right', color: 'var(--muted)' }}>
                          {new Date(r.redeemed_at).toLocaleDateString()}
                        </div>
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}
            </div>
          );
          })}
        </div>
      )}
    </div>
  );
}
