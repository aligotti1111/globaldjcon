'use client';

// AdminClient — top-level shell for the admin panel.
// Faithful port of vanilla admin.html structure. Manages: tab state,
// stats, the underlying user/claim lists. Each tab is rendered as a
// separate component for readability.
//
// The data is initialized server-side and refreshed client-side via
// server actions. After any mutation we update local state instead of
// re-fetching everything from the DB.

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import styles from './admin.module.css';
import CreateAccountTab from './CreateAccountTab';
import ClaimsTab from './ClaimsTab';
import UsersTab from './UsersTab';
import CompCodesTab from './CompCodesTab';
import DiscountCodesTab from './DiscountCodesTab';
import SiteSalesTab from './SiteSalesTab';
import BookingsTab from './BookingsTab';
import BackupTab from './BackupTab';
import CredsModal from './CredsModal';
import type { AdminUserRow, AdminClaimRow } from './page';
import type { CompCodeRow, DiscountCodeRow, SiteSaleRow } from './actions';

type TabKey = 'create' | 'claims' | 'djs' | 'hosts' | 'venues' | 'promos' | 'bookings' | 'backup';

interface Props {
  initialDjs: AdminUserRow[];
  initialHosts: AdminUserRow[];
  initialVenues: AdminUserRow[];
  initialClaims: AdminClaimRow[];
  initialEmailMap: Record<string, string>;
  /** userId → last_sign_in_at ISO string (from auth.users). Empty = never. */
  initialLastLoginMap: Record<string, string>;
  /** userId → true when the account is currently disabled (banned). */
  initialDisabledMap: Record<string, boolean>;
  /** Platform comp codes (Promotions tab). */
  initialCompCodes: CompCodeRow[];
  /** Paid discount codes (Promotions tab). */
  initialDiscountCodes: DiscountCodeRow[];
  /** Site-wide sales (Promotions tab). */
  initialSiteSales: SiteSaleRow[];
}

export interface CredsModalData {
  user_id: string;
  name: string;
  role: string;
  slug: string | null;
  url: string;
}

export default function AdminClient({
  initialDjs, initialHosts, initialVenues, initialClaims, initialEmailMap, initialLastLoginMap, initialDisabledMap, initialCompCodes, initialDiscountCodes, initialSiteSales,
}: Props) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<TabKey>('djs');

  // User lists, mutable so we can update after create/edit/delete
  const [djs, setDjs] = useState<AdminUserRow[]>(initialDjs);
  const [hosts, setHosts] = useState<AdminUserRow[]>(initialHosts);
  const [venues, setVenues] = useState<AdminUserRow[]>(initialVenues);
  const [claims, setClaims] = useState<AdminClaimRow[]>(initialClaims);
  const [emailMap, setEmailMap] = useState<Record<string, string>>(initialEmailMap);
  const [disabledMap, setDisabledMap] = useState<Record<string, boolean>>(initialDisabledMap);
  const setDisabled = (userId: string, disabled: boolean) =>
    setDisabledMap((prev) => ({ ...prev, [userId]: disabled }));

  // Modal state — managed at the top level so any tab can open them
  const [credsData, setCredsData] = useState<CredsModalData | null>(null);

  // Stats — derived from the lists (no extra fetch)
  const stats = useMemo(() => ({
    djs: djs.length,
    hosts: hosts.length,
    venues: venues.length,
    claims: claims.filter((c) => c.status === 'pending').length,
  }), [djs.length, hosts.length, venues.length, claims]);


  // Mutators called by child components after server actions succeed
  const upsertUser = (user: AdminUserRow) => {
    const setters: Record<string, [AdminUserRow[], React.Dispatch<React.SetStateAction<AdminUserRow[]>>]> = {
      dj: [djs, setDjs],
      host: [hosts, setHosts],
      venue: [venues, setVenues],
    };
    // The user might have changed role — remove from the old list, add to the new one
    for (const [, [list, setList]] of Object.entries(setters)) {
      if (list.find((u) => u.id === user.id)) {
        setList((prev) => prev.filter((u) => u.id !== user.id));
      }
    }
    const target = setters[user.role];
    if (target) {
      target[1]((prev) => [...prev, user].sort((a, b) =>
        (a.name || '').localeCompare(b.name || '')
      ));
    }
  };

  const removeUser = (id: string) => {
    setDjs((prev) => prev.filter((u) => u.id !== id));
    setHosts((prev) => prev.filter((u) => u.id !== id));
    setVenues((prev) => prev.filter((u) => u.id !== id));
  };

  const refreshClaims = (next: AdminClaimRow[]) => setClaims(next);

  const updateEmail = (userId: string, email: string) => {
    setEmailMap((prev) => ({ ...prev, [userId]: email }));
  };

  async function logout() {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push('/');
  }

  return (
    <div className={styles.adminBody}>
      {/* Admin header */}
      <div className={styles.adminHeader}>
        <div className={styles.adminBranding}>
          <div className={styles.adminWordmark}>Global DJ Connect</div>
          <div className={styles.adminBadge}>Admin Panel</div>
        </div>
        <div className={styles.adminActions}>
          <Link href="/" className={`${styles.btn} ${styles.btnPrimary}`}>
            View Directory
          </Link>
          <button onClick={logout} className={`${styles.btn} ${styles.btnGhost}`}>
            Sign Out
          </button>
        </div>
      </div>

      <div className={styles.contentBody}>
        {/* Stat bar */}
        <div className={styles.statBar}>
          <div className={styles.statCard}>
            <div className={styles.statNumber}>{stats.djs}</div>
            <div className={styles.statLabel}>DJ Accounts</div>
          </div>
          <div className={styles.statCard}>
            <div className={styles.statNumber}>{stats.hosts}</div>
            <div className={styles.statLabel}>Host Accounts</div>
          </div>
          <div className={styles.statCard}>
            <div className={styles.statNumber}>{stats.venues}</div>
            <div className={styles.statLabel}>Venue Accounts</div>
          </div>
          <div className={`${styles.statCard} ${stats.claims > 0 ? styles.statCardAlert : ''}`}>
            <div className={styles.statNumber}>{stats.claims}</div>
            <div className={styles.statLabel}>Pending Claims</div>
          </div>
        </div>

        {/* Tabs */}
        <div className={styles.adminTabs}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '.25rem',
              borderTop: '1px solid var(--border)',
              borderLeft: '1px solid var(--border)',
              borderRight: '1px solid var(--border)',
              borderBottom: 'none',
              borderRadius: '10px 10px 0 0',
              padding: '.15rem .55rem .3rem',
            }}
          >
            <span
              style={{
                fontSize: '.62rem',
                letterSpacing: '.08em',
                textTransform: 'uppercase',
                color: 'var(--muted)',
                marginRight: '.15rem',
              }}
            >
              Accounts
            </span>
            <TabBtn active={activeTab === 'djs'} onClick={() => setActiveTab('djs')}>
              🎧 DJs
            </TabBtn>
            <TabBtn active={activeTab === 'hosts'} onClick={() => setActiveTab('hosts')}>
              🎉 Hosts
            </TabBtn>
            <TabBtn active={activeTab === 'venues'} onClick={() => setActiveTab('venues')}>
              🏛 Venues
            </TabBtn>
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '.25rem', marginLeft: '.85rem' }}>
            <TabBtn active={activeTab === 'create'} onClick={() => setActiveTab('create')}>
              ➕ Create Account
            </TabBtn>
            <TabBtn active={activeTab === 'claims'} onClick={() => setActiveTab('claims')}>
              📋 Pending Claims
              {stats.claims > 0 && <span className={styles.pill}>{stats.claims}</span>}
            </TabBtn>
            <TabBtn active={activeTab === 'promos'} onClick={() => setActiveTab('promos')}>
              🏷 Promotions
            </TabBtn>
            <TabBtn active={activeTab === 'bookings'} onClick={() => setActiveTab('bookings')}>
              📅 Bookings
            </TabBtn>
            <TabBtn active={activeTab === 'backup'} onClick={() => setActiveTab('backup')}>
              💾 Backup
            </TabBtn>
          </div>
        </div>

        {/* Tab content */}
        {activeTab === 'create' && (
          <CreateAccountTab
            onCreated={(creds) => setCredsData(creds)}
            onUserAdded={() => router.refresh()}
          />
        )}
        {activeTab === 'claims' && (
          <ClaimsTab claims={claims} onUpdated={refreshClaims} />
        )}
        {activeTab === 'promos' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
            <PromoCard
              title="Comp Codes"
              subtitle="Grant free access — a plan for N months. No card, no billing."
            >
              <CompCodesTab initialCodes={initialCompCodes} />
            </PromoCard>
            <PromoCard
              title="Discount Codes"
              subtitle="A percentage off a paid subscription at checkout (a real Stripe coupon)."
            >
              <DiscountCodesTab initialCodes={initialDiscountCodes} />
            </PromoCard>
            <PromoCard
              title="Site-wide Sales"
              subtitle="A sale applied to every plan for a set window — no code needed."
            >
              <SiteSalesTab initialSales={initialSiteSales} />
            </PromoCard>
          </div>
        )}
        {activeTab === 'bookings' && <BookingsTab />}
        {activeTab === 'backup' && <BackupTab />}
        {activeTab === 'djs' && (
          <UsersTab
            role="dj"
            users={djs}
            emailMap={emailMap}
            lastLoginMap={initialLastLoginMap}
            disabledMap={disabledMap}
            onToggleDisabled={setDisabled}
            onEmailUpdate={updateEmail}
            onDelete={removeUser}
            onUpdate={(u) => upsertUser(u)}
          />
        )}
        {activeTab === 'hosts' && (
          <UsersTab
            role="host"
            users={hosts}
            emailMap={emailMap}
            lastLoginMap={initialLastLoginMap}
            disabledMap={disabledMap}
            onToggleDisabled={setDisabled}
            onEmailUpdate={updateEmail}
            onDelete={removeUser}
            onUpdate={(u) => upsertUser(u)}
          />
        )}
        {activeTab === 'venues' && (
          <UsersTab
            role="venue"
            users={venues}
            emailMap={emailMap}
            lastLoginMap={initialLastLoginMap}
            disabledMap={disabledMap}
            onToggleDisabled={setDisabled}
            onEmailUpdate={updateEmail}
            onDelete={removeUser}
            onUpdate={(u) => upsertUser(u)}
          />
        )}
      </div>

      {/* Modals */}
      {credsData && (
        <CredsModal data={credsData} onClose={() => setCredsData(null)} />
      )}
    </div>
  );
}

// A titled, bordered panel that wraps one promotions tool (Comp Codes /
// Discount Codes / Site Sales) so the three read as clearly separate cards
// instead of one long run of similar-looking purple sections.
function PromoCard({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <section
      style={{
        border: '1px solid rgba(255,255,255,.12)',
        borderRadius: 14,
        background: 'rgba(255,255,255,.02)',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 2,
          padding: '.9rem 1.15rem',
          background: 'rgba(124,92,255,.12)',
          borderBottom: '1px solid rgba(255,255,255,.12)',
          borderLeft: '3px solid var(--admin, #7c5cff)',
        }}
      >
        <span style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: '1.35rem', letterSpacing: '.04em', color: 'var(--admin, #b9a6ff)', lineHeight: 1 }}>
          {title}
        </span>
        <span style={{ fontSize: '.78rem', color: 'var(--muted, #9a9ab0)', lineHeight: 1.4 }}>{subtitle}</span>
      </div>
      <div style={{ padding: '1.15rem 1.15rem 1.35rem' }}>{children}</div>
    </section>
  );
}

function TabBtn({
  active, onClick, children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`${styles.tabBtn} ${active ? styles.tabBtnActive : ''}`}
    >
      {children}
    </button>
  );
}
