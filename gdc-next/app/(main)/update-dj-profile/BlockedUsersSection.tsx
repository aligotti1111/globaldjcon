'use client';

// Blocked Users — moved here from the old /account-settings page, which DJs no
// longer see (their account settings IS this profile). Self-contained: it reads
// the current DJ's blocked_users + no_request_users, hydrates the names, and
// unblocks / re-allows in place.
//
// Two lists:
//   • blocked_users     — full block (no requests AND no messages).
//   • no_request_users  — requests turned off only (messaging + any confirmed
//                         booking stay intact). Set when a DJ tried to block a
//                         host they still have an upcoming booking with.

import { useEffect, useState, type CSSProperties } from 'react';
import { createClient } from '@/lib/supabase/client';
import styles from './updateDjProfile.module.css';

interface Person {
  id: string;
  name: string;
}

export default function BlockedUsersSection({ hideLabel = false }: { hideLabel?: boolean }) {
  const [userId, setUserId] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<Person[]>([]);
  const [restricted, setRestricted] = useState<Person[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const supabase = createClient();
        const { data: { user } } = await supabase.auth.getUser();
        if (!user || !active) { setLoaded(true); return; }
        setUserId(user.id);
        const { data } = await supabase
          .from('users')
          .select('blocked_users, no_request_users')
          .eq('id', user.id)
          .maybeSingle();
        const row = data as { blocked_users?: string[] | null; no_request_users?: string[] | null } | null;
        const blockedIds = row?.blocked_users || [];
        const restrictedIds = row?.no_request_users || [];
        const allIds = [...new Set([...blockedIds, ...restrictedIds])];
        if (allIds.length === 0) { if (active) setLoaded(true); return; }
        const { data: rows } = await supabase.from('users').select('id, name').in('id', allIds);
        const nameById = new Map(
          ((rows as { id: string; name: string | null }[] | null) || []).map((r) => [r.id, r.name || 'Unknown User']),
        );
        const hydrate = (ids: string[]): Person[] =>
          ids.map((id) => ({ id, name: nameById.get(id) || 'Unknown User' }));
        if (active) {
          setBlocked(hydrate(blockedIds));
          setRestricted(hydrate(restrictedIds));
          setLoaded(true);
        }
      } catch {
        if (active) setLoaded(true);
      }
    })();
    return () => { active = false; };
  }, []);

  async function unblock(id: string) {
    if (!userId) return;
    setBusyId(id);
    setMsg(null);
    try {
      const supabase = createClient();
      const next = blocked.filter((b) => b.id !== id).map((b) => b.id);
      const { error } = await supabase
        .from('users')
        .update({ blocked_users: next } as unknown as never)
        .eq('id', userId);
      if (error) throw error;
      setBlocked((prev) => prev.filter((b) => b.id !== id));
      setMsg('✓ Unblocked.');
    } catch {
      setMsg('Could not unblock — try again.');
    } finally {
      setBusyId(null);
    }
  }

  async function allowRequests(id: string) {
    if (!userId) return;
    setBusyId(id);
    setMsg(null);
    try {
      const supabase = createClient();
      const next = restricted.filter((b) => b.id !== id).map((b) => b.id);
      const { error } = await supabase
        .from('users')
        .update({ no_request_users: next } as unknown as never)
        .eq('id', userId);
      if (error) throw error;
      setRestricted((prev) => prev.filter((b) => b.id !== id));
      setMsg('✓ Requests re-enabled.');
    } catch {
      setMsg('Could not update — try again.');
    } finally {
      setBusyId(null);
    }
  }

  const rowStyle: CSSProperties = {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    gap: '.6rem', padding: '.5rem .7rem',
    border: '1px solid rgba(255,255,255,.1)', borderRadius: 8,
  };
  const btnStyle: CSSProperties = {
    background: 'transparent', border: '1px solid rgba(255,255,255,.2)',
    color: '#9d9db5', borderRadius: 6, padding: '.3rem .7rem',
    fontSize: '.78rem', cursor: 'pointer', whiteSpace: 'nowrap',
  };

  return (
    <div className={styles.formGroup}>
      {!hideLabel && <label>Blocked Users</label>}
      {!loaded ? (
        <div style={{ color: '#8a8aa0', fontSize: '.85rem' }}>Loading…</div>
      ) : blocked.length === 0 ? (
        <div style={{ color: '#8a8aa0', fontSize: '.85rem' }}>You haven&apos;t blocked anyone.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '.4rem' }}>
          {blocked.map((b) => (
            <div key={b.id} style={rowStyle}>
              <span style={{ color: '#e8e8f0', fontSize: '.9rem' }}>{b.name}</span>
              <button type="button" disabled={busyId === b.id} onClick={() => unblock(b.id)} style={btnStyle}>
                {busyId === b.id ? 'Unblocking…' : 'Unblock'}
              </button>
            </div>
          ))}
        </div>
      )}

      {loaded && restricted.length > 0 && (
        <div style={{ marginTop: '1rem' }}>
          {!hideLabel && <label>Requests Turned Off</label>}
          <div style={{ color: '#8a8aa0', fontSize: '.78rem', margin: '.1rem 0 .5rem' }}>
            These hosts can&apos;t send you new booking requests. Messaging and any booking you already have with them are unaffected.
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '.4rem' }}>
            {restricted.map((b) => (
              <div key={b.id} style={rowStyle}>
                <span style={{ color: '#e8e8f0', fontSize: '.9rem' }}>{b.name}</span>
                <button type="button" disabled={busyId === b.id} onClick={() => allowRequests(b.id)} style={btnStyle}>
                  {busyId === b.id ? 'Updating…' : 'Allow requests'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {msg && <div style={{ marginTop: '.4rem', fontSize: '.8rem', color: '#8a8aa0' }}>{msg}</div>}
    </div>
  );
}
