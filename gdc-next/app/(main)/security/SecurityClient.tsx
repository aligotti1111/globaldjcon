'use client';

// Two-factor authentication (TOTP) management.
//
// Any logged-in user can turn on an authenticator-app second factor here
// (Google Authenticator, Authy, 1Password, etc). The platform admin is
// REQUIRED to have one — the /admin gate bounces an admin with no verified
// factor to this page with ?admin=1 so they set it up before continuing.
//
// The whole flow runs against Supabase Auth's MFA API on the browser client;
// there is no server route and no new table — Supabase stores the factor and
// its secret itself. Enrolling raises the session to aal2 on the first
// successful verify, which is exactly what the admin gate wants.
//
// Flow:
//   enroll()  → creates an UNVERIFIED totp factor, returns a QR + secret
//   verify()  → challenge + verify the 6-digit code → factor becomes verified
//               and the session steps up to aal2
//   unenroll()→ removes the factor (drops protection)
//
// Re-enrolling cleans up any half-finished (unverified) factor first, so a
// user who bailed mid-setup can always start over.

import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

interface TotpFactor {
  id: string;
  status: string; // 'verified' | 'unverified'
  friendly_name?: string;
}

const card: React.CSSProperties = {
  maxWidth: 560,
  margin: '2rem auto',
  padding: '1.5rem',
  borderRadius: 14,
  border: '1px solid rgba(255,255,255,0.08)',
  background: 'rgba(255,255,255,0.03)',
  color: 'var(--white, #fff)',
};
const btnPrimary: React.CSSProperties = {
  display: 'inline-block', padding: '.7rem 1.2rem', borderRadius: 8,
  border: 'none', background: 'var(--neon, #00e0a4)', color: '#04241b',
  fontWeight: 800, fontSize: '.9rem', cursor: 'pointer',
};
const btnGhost: React.CSSProperties = {
  display: 'inline-block', padding: '.6rem 1rem', borderRadius: 8,
  border: '1px solid rgba(255,255,255,0.18)', background: 'transparent',
  color: 'var(--white, #fff)', fontWeight: 700, fontSize: '.85rem', cursor: 'pointer',
};

export default function SecurityClient({ isAdmin }: { isAdmin: boolean }) {
  const supabase = createClient();
  const searchParams = useSearchParams();
  const adminSetup = isAdmin && searchParams.get('admin') === '1';

  const [loading, setLoading] = useState(true);
  const [verified, setVerified] = useState<TotpFactor | null>(null);

  // Enrollment-in-progress state.
  const [enrolling, setEnrolling] = useState(false);
  const [factorId, setFactorId] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [code, setCode] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const { data, error: e } = await supabase.auth.mfa.listFactors();
      if (e) throw e;
      const totp = (data?.totp || []) as TotpFactor[];
      setVerified(totp.find((f) => f.status === 'verified') || null);
    } catch {
      setVerified(null);
    } finally {
      setLoading(false);
    }
  }, [supabase]);

  useEffect(() => { refresh(); }, [refresh]);

  async function startEnroll() {
    setError(null); setSuccess(null); setBusy(true);
    try {
      // Clear any half-finished factor so a re-try doesn't collide on the
      // friendly name / "already enrolled" error.
      const { data: list } = await supabase.auth.mfa.listFactors();
      for (const f of (list?.totp || []) as TotpFactor[]) {
        if (f.status !== 'verified') {
          await supabase.auth.mfa.unenroll({ factorId: f.id }).catch(() => {});
        }
      }
      const { data, error: e } = await supabase.auth.mfa.enroll({ factorType: 'totp' });
      if (e) throw e;
      setFactorId(data.id);
      setQr(data.totp.qr_code);
      setSecret(data.totp.secret);
      setCode('');
      setEnrolling(true);
    } catch (err) {
      setError(mfaMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirmEnroll(e: React.FormEvent) {
    e.preventDefault();
    if (!factorId) return;
    setError(null); setBusy(true);
    try {
      const { data: ch, error: cErr } = await supabase.auth.mfa.challenge({ factorId });
      if (cErr) throw cErr;
      const { error: vErr } = await supabase.auth.mfa.verify({
        factorId,
        challengeId: ch.id,
        code: code.trim(),
      });
      if (vErr) throw vErr;
      setEnrolling(false);
      setFactorId(null); setQr(null); setSecret(null); setCode('');
      setSuccess('Two-factor authentication is on. You\u2019ll enter a code from your authenticator app each time you log in.');
      await refresh();
    } catch (err) {
      setError(mfaMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function cancelEnroll() {
    if (factorId) supabase.auth.mfa.unenroll({ factorId }).catch(() => {});
    setEnrolling(false); setFactorId(null); setQr(null); setSecret(null); setCode(''); setError(null);
  }

  async function removeFactor() {
    if (!verified) return;
    if (isAdmin) {
      alert('Admin accounts are required to keep two-factor authentication on. Set up a new authenticator before removing this one.');
      return;
    }
    if (!confirm('Turn off two-factor authentication? Your account will be protected by password alone.')) return;
    setError(null); setSuccess(null); setBusy(true);
    try {
      const { error: e } = await supabase.auth.mfa.unenroll({ factorId: verified.id });
      if (e) throw e;
      setSuccess('Two-factor authentication has been turned off.');
      await refresh();
    } catch (err) {
      setError(mfaMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={card}>
      <h1 style={{ fontSize: '1.3rem', fontWeight: 800, margin: '0 0 .35rem' }}>
        Two-Factor Authentication
      </h1>
      <p style={{ color: 'var(--muted, #8a8aa0)', fontSize: '.85rem', lineHeight: 1.55, margin: '0 0 1.25rem' }}>
        Add a second step to your login using an authenticator app. After your
        password, you&apos;ll enter a 6-digit code that changes every 30 seconds.
      </p>

      {adminSetup && !verified && (
        <div style={{ margin: '0 0 1rem', padding: '.8rem 1rem', borderRadius: 8, border: '1px solid rgba(255,190,80,.5)', background: 'rgba(255,190,80,.12)', color: '#ffe8c2', fontSize: '.82rem', lineHeight: 1.5 }}>
          <strong>Admin setup required.</strong> Your account has admin access, so
          two-factor authentication is mandatory. Set it up below to continue to the admin panel.
        </div>
      )}

      {error && (
        <div style={{ margin: '0 0 1rem', padding: '.7rem 1rem', borderRadius: 8, border: '1px solid rgba(255,90,90,.5)', background: 'rgba(255,90,90,.12)', color: '#ffd4d4', fontSize: '.82rem' }}>
          {error}
        </div>
      )}
      {success && (
        <div style={{ margin: '0 0 1rem', padding: '.7rem 1rem', borderRadius: 8, border: '1px solid rgba(0,224,164,.5)', background: 'rgba(0,224,164,.12)', color: '#d6fff2', fontSize: '.82rem' }}>
          {success}
        </div>
      )}

      {loading ? (
        <p style={{ color: 'var(--muted, #8a8aa0)', fontSize: '.85rem' }}>Loading…</p>
      ) : enrolling ? (
        <form onSubmit={confirmEnroll}>
          <p style={{ fontSize: '.85rem', lineHeight: 1.5, margin: '0 0 .75rem' }}>
            <strong>1.</strong> Scan this QR code with your authenticator app
            (Google Authenticator, Authy, 1Password, Microsoft Authenticator…).
          </p>
          {qr && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={qr}
              alt="Two-factor QR code"
              width={200}
              height={200}
              style={{ display: 'block', margin: '0 0 .75rem', background: '#fff', padding: 8, borderRadius: 8 }}
            />
          )}
          {secret && (
            <p style={{ fontSize: '.78rem', color: 'var(--muted, #8a8aa0)', margin: '0 0 1rem', lineHeight: 1.5, wordBreak: 'break-all' }}>
              Can&apos;t scan? Enter this key manually:<br />
              <code style={{ color: 'var(--white, #fff)', fontSize: '.85rem', letterSpacing: '.05em' }}>{secret}</code>
            </p>
          )}
          <p style={{ fontSize: '.85rem', lineHeight: 1.5, margin: '0 0 .5rem' }}>
            <strong>2.</strong> Enter the 6-digit code it shows:
          </p>
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={6}
            placeholder="123456"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            autoFocus
            style={{ width: '100%', padding: '.7rem', borderRadius: 8, border: '1px solid rgba(255,255,255,0.18)', background: 'rgba(0,0,0,0.25)', color: '#fff', fontSize: '1.1rem', letterSpacing: '.4em', textAlign: 'center', marginBottom: '1rem' }}
          />
          <div style={{ display: 'flex', gap: '.6rem' }}>
            <button type="submit" style={{ ...btnPrimary, opacity: busy || code.length < 6 ? .6 : 1 }} disabled={busy || code.length < 6}>
              {busy ? 'Verifying…' : 'Verify & turn on'}
            </button>
            <button type="button" style={btnGhost} onClick={cancelEnroll} disabled={busy}>
              Cancel
            </button>
          </div>
        </form>
      ) : verified ? (
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '.5rem', margin: '0 0 1rem', padding: '.7rem 1rem', borderRadius: 8, border: '1px solid rgba(0,224,164,.4)', background: 'rgba(0,224,164,.08)', color: '#d6fff2', fontSize: '.85rem' }}>
            <span style={{ fontWeight: 800, color: 'var(--neon, #00e0a4)' }}>●</span>
            Two-factor authentication is <strong style={{ marginLeft: 4 }}>on</strong>.
          </div>
          <button type="button" style={{ ...btnGhost, opacity: busy ? .6 : 1 }} onClick={removeFactor} disabled={busy}>
            {busy ? 'Working…' : 'Turn off two-factor authentication'}
          </button>
          {isAdmin && (
            <p style={{ fontSize: '.75rem', color: 'var(--muted, #8a8aa0)', margin: '.75rem 0 0', lineHeight: 1.5 }}>
              Admin accounts are required to keep two-factor authentication enabled.
            </p>
          )}
        </div>
      ) : (
        <button type="button" style={{ ...btnPrimary, opacity: busy ? .6 : 1 }} onClick={startEnroll} disabled={busy}>
          {busy ? 'Starting…' : 'Turn on two-factor authentication'}
        </button>
      )}
    </div>
  );
}

/** Friendlier wording for the handful of MFA errors a user can actually hit. */
function mfaMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/not enabled|unsupported|disabled/i.test(msg)) {
    return 'Two-factor authentication isn\u2019t enabled on the server yet. (Admin: turn on TOTP under Authentication → Multi-Factor in Supabase.)';
  }
  if (/invalid|incorrect|expired/i.test(msg)) {
    return 'That code didn\u2019t match. Check your authenticator app and try the current 6-digit code.';
  }
  return msg || 'Something went wrong. Please try again.';
}
