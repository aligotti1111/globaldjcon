'use client';

// UsersTab — list of users for one role (dj/host/venue) with search,
// edit/delete/quick-verify/view buttons.
// Faithful port of vanilla adm-users.js renderUserList + filterList +
// quickVerify + deleteUser.

import { useState, useMemo } from 'react';
import styles from './admin.module.css';
import { setUserDisabledAction, updateUserAction, reactivateUserAction } from './actions';
import type { AdminUserRow } from './page';
import EditUserModal from './EditUserModal';

interface Props {
  role: 'dj' | 'host' | 'venue';
  users: AdminUserRow[];
  emailMap: Record<string, string>;
  /** userId → last_sign_in_at ISO string (from auth.users). Empty = never. */
  lastLoginMap: Record<string, string>;
  /** userId → true when the account is currently disabled (banned). */
  disabledMap: Record<string, boolean>;
  /** Flip a row's disabled state in the parent after a successful toggle. */
  onToggleDisabled: (id: string, disabled: boolean) => void;
  /** Kept for compatibility; no longer opens a modal (editing is inline). */
  onEdit?: (id: string) => void;
  /** Kept for compatibility; deletion was replaced by disable/enable. */
  onDelete?: (id: string) => void;
  onUpdate: (user: AdminUserRow) => void;
  /** Update the cached email for a row after an inline email change. */
  onEmailUpdate?: (id: string, email: string) => void;
}

export default function UsersTab({ role, users, emailMap, lastLoginMap, disabledMap, onToggleDisabled, onUpdate, onEmailUpdate }: Props) {
  const [search, setSearch] = useState('');
  // Which row is expanded for inline editing (null = all collapsed).
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // "Deleted only" filter — show just accounts the user self-deleted.
  const [deletedOnly, setDeletedOnly] = useState(false);
  // Pagination: show 50 accounts per page. Searching or toggling a filter
  // jumps back to the first page (handled in those change handlers).
  const PAGE_SIZE = 50;
  const [page, setPage] = useState(0);

  const deletedCount = useMemo(
    () => users.filter((u) => !!u.deletion_requested_at).length,
    [users],
  );

  const filtered = useMemo(() => {
    let base = users;
    if (deletedOnly) base = base.filter((u) => !!u.deletion_requested_at);
    const q = search.trim().toLowerCase();
    if (!q) return base;
    // Phone: compare on digits only, so "9175551234", "(917) 555-1234" and
    // "917-555-1234" all match regardless of how either side is formatted.
    const qDigits = q.replace(/\D/g, '');
    return base.filter((u) => {
      const name = role === 'venue' ? (u.venue_name || u.name || '') : (u.name || '');
      const email = emailMap[u.id] || '';
      const slug = u.slug || '';
      const phone = u.phone || '';
      const id = (u.id || '').toLowerCase();
      return name.toLowerCase().includes(q)
        || email.toLowerCase().includes(q)
        || slug.toLowerCase().includes(q)
        || phone.toLowerCase().includes(q)
        // Match the account ID — lets you paste a UUID (or the short id from a
        // backup folder name, e.g. "fbe900") to find whose account it is.
        || id.includes(q)
        || (qDigits.length >= 3 && phone.replace(/\D/g, '').includes(qDigits));
    });
  }, [users, search, emailMap, role, deletedOnly]);

  // Slice the filtered list into the current page of 50. Clamp the page so a
  // shrinking list (after a search) never lands past the last page.
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const paged = filtered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);
  const rangeStart = filtered.length === 0 ? 0 : safePage * PAGE_SIZE + 1;
  const rangeEnd = Math.min(filtered.length, safePage * PAGE_SIZE + PAGE_SIZE);

  async function quickVerify(u: AdminUserRow) {
    const displayName = u.name || 'this user';
    if (!window.confirm(`Mark ${displayName} as email-verified?\n\nThis bypasses the email confirmation step. Use only when you've confirmed the account belongs to a real person.`)) return;
    try {
      const result = await updateUserAction({
        user_id: u.id,
        updates: { email_verified: true },
      });
      if (result.success && result.user) {
        onUpdate(result.user as unknown as AdminUserRow);
      } else {
        alert('✗ ' + (result.error || 'Verify failed'));
      }
    } catch (e) {
      alert('✗ ' + (e as Error).message);
    }
  }

  async function toggleDisabled(u: AdminUserRow) {
    const displayName = u.name || 'this user';
    const currentlyDisabled = !!disabledMap[u.id];
    const next = !currentlyDisabled;
    const msg = next
      ? `Disable ${displayName}? They will not be able to sign in. Their data is kept and you can re-enable anytime.`
      : `Enable ${displayName}? They will be able to sign in again.`;
    if (!window.confirm(msg)) return;
    try {
      const result = await setUserDisabledAction(u.id, next);
      if (result.success) {
        onToggleDisabled(u.id, next);
      } else {
        alert('✗ ' + (result.error || 'Update failed'));
      }
    } catch (e) {
      alert('✗ ' + (e as Error).message);
    }
  }

  async function reactivate(u: AdminUserRow) {
    const displayName = u.name || 'this user';
    if (!window.confirm(`Reactivate ${displayName}?\n\nThis undoes their account deletion: they'll be able to sign in again and their profile goes back online.`)) return;
    try {
      const result = await reactivateUserAction(u.id);
      if (result.success) {
        // Clear the deleted flag + disabled state in the parent's caches,
        // then collapse the expanded editor.
        onUpdate({ ...u, deletion_requested_at: null } as AdminUserRow);
        onToggleDisabled(u.id, false);
        setExpandedId(null);
      } else {
        alert('✗ ' + (result.error || 'Reactivate failed'));
      }
    } catch (e) {
      alert('✗ ' + (e as Error).message);
    }
  }

  const heading = role === 'dj' ? 'DJ Accounts'
    : role === 'host' ? 'Party Host Accounts'
    : 'Venue Accounts';
  const placeholder = role === 'dj' ? 'No dj accounts yet.'
    : role === 'host' ? 'No host accounts yet.'
    : 'No venue accounts yet.';
  const countLabel = `${users.length} ${users.length === 1 ? 'account' : 'accounts'}`;

  return (
    <div>
      <div className={styles.usersHeaderBar}>
        <div className={styles.formSectionLabel} style={{ margin: 0 }}>{heading}</div>
        <div className={styles.usersHeaderRight} style={{ display: 'flex', alignItems: 'center', gap: '.6rem' }}>
          {deletedCount > 0 && (
            <button
              type="button"
              onClick={() => { setDeletedOnly((v) => !v); setPage(0); }}
              className={`${styles.btn} ${styles.btnOutline} ${styles.btnSmall}`}
              style={deletedOnly
                ? { borderColor: '#ff5a5a', color: '#fff', background: '#ff5a5a' }
                : { borderColor: '#ff5a5a', color: '#ff5a5a' }}
              title="Show only accounts the user deleted"
            >
              {deletedOnly ? 'Show all' : `Deleted (${deletedCount})`}
            </button>
          )}
          <span className={styles.usersCount}>{countLabel}</span>
        </div>
      </div>
      <input
        type="search"
        className={`${styles.formInput} ${styles.adminSearch}`}
        placeholder="Search by email, name, phone, or slug..."
        value={search}
        onChange={(e) => { setSearch(e.target.value); setPage(0); }}
      />

      {filtered.length === 0 ? (
        <div className={styles.emptyAdmin}>
          {search ? `No matches for "${search}"` : placeholder}
        </div>
      ) : (
        <div className={styles.adminList}>
          {/* Column headers — aligned to the row columns below. */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '.75rem',
              padding: '.2rem 1rem .4rem',
            }}
          >
            {(() => {
              const hStyle: React.CSSProperties = {
                fontFamily: "'Space Mono', monospace",
                fontSize: '.58rem',
                letterSpacing: '.08em',
                textTransform: 'uppercase',
                color: 'var(--muted)',
              };
              return (
                <>
                  <div style={{ ...hStyle, flex: 1.2, minWidth: 130 }}>Name</div>
                  <div style={{ ...hStyle, flex: 1, minWidth: 100 }}>Email</div>
                  <div style={{ ...hStyle, flex: 1, minWidth: 100 }}>Created</div>
                  <div style={{ ...hStyle, flex: 1, minWidth: 100 }}>Last Login</div>
                  <div style={{ ...hStyle, flex: 1, minWidth: 90 }}>Plan</div>
                  <div style={{ ...hStyle, flex: 1, minWidth: 100 }}>Expiration Date</div>
                  <div style={{ ...hStyle, flex: '0 0 240px', textAlign: 'right' }}>Actions</div>
                </>
              );
            })()}
          </div>
          {paged.map((u) => {
            const name = role === 'venue' ? (u.venue_name || u.name) : u.name;
            const email = emailMap[u.id] || '';
            const isUnclaimed = !u.claimed;
            const needsVerify = u.email_verified !== true;
            const createdLabel = u.created_at
              ? new Date(u.created_at).toLocaleDateString()
              : '—';
            const lastLoginRaw = lastLoginMap[u.id];
            const lastLoginLabel = lastLoginRaw
              ? new Date(lastLoginRaw).toLocaleDateString()
              : 'Never';
            const accessLabel = accessUntil(u);
            const planName = planTypeLabel(u);
            const expanded = expandedId === u.id;
            const isDeleted = !!u.deletion_requested_at;
            const toggle = () => setExpandedId(expanded ? null : u.id);

            return (
              <div key={u.id}>
              <div
                className={styles.adminRow}
                onClick={toggle}
                style={{
                  cursor: 'pointer',
                  borderBottom: expanded ? 'none' : undefined,
                  // Deleted accounts read red and sit on a faint red wash.
                  ...(isDeleted ? { background: 'rgba(255,80,80,0.07)' } : {}),
                }}
              >
                <div
                  className={styles.arName}
                  onClick={(e) => e.stopPropagation()}
                  style={isDeleted ? { color: '#ff5a5a' } : undefined}
                >
                  {u.slug ? (
                    <a
                      href={`/${u.slug}`}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: 'inherit', textDecoration: 'underline', textUnderlineOffset: '2px' }}
                      title="Open profile in a new tab"
                    >
                      {name || 'Unnamed'}
                    </a>
                  ) : (
                    name || 'Unnamed'
                  )}
                  {isDeleted && (
                    <span
                      style={{ marginLeft: '.4rem', fontFamily: "'Space Mono', monospace", fontSize: '.52rem', letterSpacing: '.08em', textTransform: 'uppercase', color: '#fff', background: '#ff5a5a', borderRadius: 4, padding: '.12rem .4rem', verticalAlign: 'middle' }}
                      title={`User deleted their account on ${new Date(u.deletion_requested_at as string).toLocaleDateString()}`}
                    >
                      Deleted
                    </span>
                  )}
                  {isUnclaimed && (
                    <span className={styles.unclaimedBadge} style={{ marginLeft: '.4rem' }}>Unclaimed</span>
                  )}
                </div>
                <div
                  className={styles.arDetail}
                  style={{ color: email ? 'var(--white)' : '#6b6b88', fontStyle: email ? 'normal' : 'italic' }}
                  title={email}
                >
                  {email || 'no email'}
                </div>
                <div className={styles.arDetail} title="Account created">{createdLabel}</div>
                <div
                  className={styles.arDetail}
                  title="Last sign-in"
                  style={{ color: lastLoginRaw ? 'var(--white)' : '#6b6b88', fontStyle: lastLoginRaw ? 'normal' : 'italic' }}
                >
                  {lastLoginLabel}
                </div>
                <div
                  className={styles.arDetail}
                  title="Current plan (subscription or free access)"
                  style={{ color: planName === 'Free' ? '#6b6b88' : 'var(--white)' }}
                >
                  {planName}
                </div>
                <div
                  className={styles.arDetail}
                  title="Expiration date (subscription or free access)"
                  style={{ color: accessLabel === '—' ? '#6b6b88' : 'var(--white)' }}
                >
                  {accessLabel}
                </div>

                <div style={{ display: 'flex', gap: '.4rem', flex: '0 0 240px', justifyContent: 'flex-end', flexWrap: 'wrap' }} onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  onClick={toggle}
                  className={`${styles.btn} ${styles.btnAdmin} ${styles.btnSmall}`}
                >
                  {expanded ? 'Close' : 'Edit'}
                </button>
                {needsVerify && (
                  <button
                    type="button"
                    onClick={() => quickVerify(u)}
                    className={`${styles.btn} ${styles.btnOutline} ${styles.btnSmall}`}
                    style={{ borderColor: '#ffb347', color: '#ffb347' }}
                  >
                    Verify
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => toggleDisabled(u)}
                  className={`${styles.btn} ${styles.btnOutline} ${styles.btnSmall}`}
                  style={disabledMap[u.id]
                    ? { borderColor: 'var(--neon, #00e0a4)', color: 'var(--neon, #00e0a4)' }
                    : { borderColor: '#ff8b8b', color: '#ff8b8b' }}
                >
                  {disabledMap[u.id] ? 'Enable' : 'Disable'}
                </button>
                </div>
              </div>
              {expanded && (
                <EditUserModal
                  inline
                  user={u}
                  email={email}
                  showReactivate={isDeleted}
                  onReactivate={() => reactivate(u)}
                  onClose={() => setExpandedId(null)}
                  onSaved={(savedUser, newEmail) => {
                    onUpdate(savedUser);
                    if (newEmail && onEmailUpdate) onEmailUpdate(savedUser.id, newEmail);
                    setExpandedId(null);
                  }}
                />
              )}
              </div>
            );
          })}

          {/* Pager — only when the filtered list spans more than one page. */}
          {pageCount > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '.75rem', padding: '.8rem 1rem .2rem', flexWrap: 'wrap' }}>
              <span style={{ fontFamily: "'Space Mono', monospace", fontSize: '.6rem', letterSpacing: '.06em', textTransform: 'uppercase', color: 'var(--muted)' }}>
                {rangeStart}–{rangeEnd} of {filtered.length}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '.4rem' }}>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  disabled={safePage === 0}
                  className={`${styles.btn} ${styles.btnOutline} ${styles.btnSmall}`}
                  style={{ opacity: safePage === 0 ? 0.4 : 1, cursor: safePage === 0 ? 'default' : 'pointer' }}
                >
                  ‹ Prev
                </button>
                <span style={{ fontSize: '.72rem', color: 'var(--white)', minWidth: 72, textAlign: 'center' }}>
                  Page {safePage + 1} / {pageCount}
                </span>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                  disabled={safePage >= pageCount - 1}
                  className={`${styles.btn} ${styles.btnOutline} ${styles.btnSmall}`}
                  style={{ opacity: safePage >= pageCount - 1 ? 0.4 : 1, cursor: safePage >= pageCount - 1 ? 'default' : 'pointer' }}
                >
                  Next ›
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Effective plan for a row: the higher of an active paid subscription tier and
// an unexpired comp tier. Falls back to 'Free' when neither is active.
function planTypeLabel(u: AdminUserRow): string {
  const now = Date.now();
  let tier = 0;
  if ((u.sub_status === 'active' || u.sub_status === 'grace') && (u.sub_tier ?? 0) > 0) {
    tier = Math.max(tier, u.sub_tier ?? 0);
  }
  if ((u.comp_tier ?? 0) > 0 && u.comp_expires_at && new Date(u.comp_expires_at).getTime() > now) {
    tier = Math.max(tier, u.comp_tier ?? 0);
  }
  switch (tier) {
    case 4: return 'Enterprise';
    case 3: return 'Premium Pro';
    case 2: return 'Pro';
    case 1: return 'Starter';
    default: return 'Free';
  }
}

// Access-until date for a row: the later of an active subscription's period
// end and an unexpired comp. Renders '—' when the account has no active access.
function accessUntil(u: AdminUserRow): string {
  const now = Date.now();
  const dates: number[] = [];
  if ((u.sub_status === 'active' || u.sub_status === 'grace') && u.sub_period_end) {
    const t = new Date(u.sub_period_end).getTime();
    if (!isNaN(t) && t > now) dates.push(t);
  }
  if (u.comp_tier && u.comp_expires_at) {
    const t = new Date(u.comp_expires_at).getTime();
    if (!isNaN(t) && t > now) dates.push(t);
  }
  if (dates.length === 0) return '—';
  return new Date(Math.max(...dates)).toLocaleDateString();
}
