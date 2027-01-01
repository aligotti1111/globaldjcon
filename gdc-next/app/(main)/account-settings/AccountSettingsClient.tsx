'use client';

// AccountSettingsClient — owns all forms + saves on /account-settings.
// Faithful port of vanilla account-settings.html JS section.
//
// Cards (top → bottom):
//   1. Venue Profile (venue role only) — name, owner name, slug, address, country
//   2. Profile Information — name + country (all roles)
//   3. Email Address — change email (re-auth + Supabase email update)
//   4. Change Password — current + new + confirm
//   5. Blocked Users — list with unblock buttons
//
// All saves write directly via the Supabase client SDK using the user's
// own session — no server actions needed because each user can only
// modify their own row by RLS.

import { useEffect, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import Link from 'next/link';
import { Turnstile, type TurnstileHandle } from '@/components/Turnstile';
import styles from './accountSettings.module.css';
import { COUNTRIES, makeSlug, searchAddresses, type AddressSuggestion } from './helpers';
import { updateMyEmailAction } from '@/lib/actions/updateMyEmail';
import HostPhoneCard from './HostPhoneCard';
import TeamSection from './TeamSection';
import TimezoneSection from './TimezoneSection';
import AssistantSection from './AssistantSection';
import BookingBotSection from './BookingBotSection';
import { SlugInput } from '@/app/(simple)/signup/SlugInput';
import { generateVenueAlternatives } from '@/app/(simple)/signup/helpers';
import { DeleteAccountBlock } from '@/app/(main)/update-dj-profile/AccountChangeBlocks';

interface ProfileInit {
  id: string;
  name: string;
  slug: string;
  role: string;
  country: string;
  city: string;
  state: string;
  zip: string;
  address: string;
  venueName: string;
}

interface BlockedUser {
  id: string;
  name: string;
}

interface Props {
  initialProfile: ProfileInit;
  currentEmail: string;
  initialBlocked: BlockedUser[];
  /** The auth phone — what a host signs in with. Empty when they signed up
   *  by email. Distinct from users.sms_phone, which is only a notification
   *  setting and is managed on /notifications. */
  currentPhone?: string;
  currentSmsPhone?: string;
  /** True when this login may manage a team (owner, or an admin teammate). */
  canManageTeam?: boolean;
  /** The owner's DJ type — labels the role matrix for an admin teammate. */
  teamDjType?: string | null;
  /** This login's team role (admin/manager/assistant) when a staff login.
   *  Null for owners/hosts. Shown as a badge so a teammate sees their level. */
  actingRole?: string | null;
}

// Status object that drives the alert text under each save button.
type Alert = { type: 'success' | 'error'; msg: string } | null;

export default function AccountSettingsClient({
  initialProfile, currentEmail, initialBlocked,
  currentPhone = '', currentSmsPhone = '',
  canManageTeam = false, teamDjType = null,
  actingRole = null,
}: Props) {
  const isVenue = initialProfile.role === 'venue';
  // Notification preferences (email + text) now live on their own page,
  // /notifications. Hosts and venues get a link to it below; DJs reach it
  // from the header/menu.
  const isDj = initialProfile.role === 'dj';
  /**
   * Hosts have no password.
   *
   * They sign up with a phone number or an email and a 6-digit code, so this
   * page's two password gates were describing a credential that doesn't
   * exist: the Change Password card was unusable, and — worse — the email
   * card demanded a "current password" to confirm, which meant a host who
   * mistyped their address at booking could never fix it. Every contract and
   * planner link would keep going to the wrong inbox with no way out.
   *
   * So for a host the email here is a DELIVERY ADDRESS, not a credential, and
   * it saves like any other profile field.
   */
  const isHost = initialProfile.role === 'host';
  // Teammates (staff logins) are code-only like hosts: no password to change,
  // no country to set, and their email IS their fixed team login — shown here
  // read-only, not something they manage.
  const isTeammate = initialProfile.role === 'teammate';
  const [showDelete, setShowDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteErr, setDeleteErr] = useState('');
  async function deleteMyAccount() {
    setDeleting(true); setDeleteErr('');
    try {
      const res = await fetch('/api/team/leave', { method: 'POST' });
      if (!res.ok) throw new Error();
      // Account is gone — end the session and return to the homepage.
      const supabase = createClient();
      await supabase.auth.signOut();
      window.location.href = '/';
    } catch {
      setDeleting(false);
      setDeleteErr('Could not delete the account. Please try again.');
    }
  }

  // ── Profile (name + country) ─────────────────────────────────────
  const [name, setName] = useState(initialProfile.name);
  const [country, setCountry] = useState(initialProfile.country);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileAlert, setProfileAlert] = useState<Alert>(null);
  // ── Address propagation ("you changed your address — update these too?") ──
  // When a DJ saves a new account address, any payment rail still carrying the
  // OLD one (or a different one) is surfaced here so they can update it in one
  // move — or keep it, if that rail genuinely uses a different address.
  type SyncCand = { key: 'cash' | 'check'; label: string; current: string; inherited: boolean };
  type PmLike = { type?: string; dropoffAddress?: string; contact?: string; [k: string]: unknown };
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncSaving, setSyncSaving] = useState(false);
  const [syncPm, setSyncPm] = useState<PmLike[] | null>(null);
  const [syncCandidates, setSyncCandidates] = useState<SyncCand[]>([]);
  const [syncChecked, setSyncChecked] = useState<Record<string, boolean>>({});
  const [syncNewAddr, setSyncNewAddr] = useState('');

  // ── Email ────────────────────────────────────────────────────────
  // Single editable field pre-populated with the current address. The
  // user edits it in place; the password gate below is what protects
  // against accidental changes (no save without re-authentication).
  const [newEmail, setNewEmail] = useState(currentEmail);
  const [confirmPwForEmail, setConfirmPwForEmail] = useState('');
  const [emailSaving, setEmailSaving] = useState(false);
  const [emailAlert, setEmailAlert] = useState<Alert>(null);
  // Has the user actually changed the email value? Used to disable the
  // Save button until there's something to save.
  const emailChanged =
    newEmail.trim().toLowerCase() !== currentEmail.trim().toLowerCase();

  // Turnstile token for Supabase's account-wide bot protection. Re-auth for
  // email/password changes hits signInWithPassword, so it needs a token too.
  const turnstile = useRef<TurnstileHandle>(null);

  // ── Password ─────────────────────────────────────────────────────
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [pwSaving, setPwSaving] = useState(false);  const [pwAlert, setPwAlert] = useState<Alert>(null);

  // ── Venue (only used when isVenue) ────────────────────────────────
  const [venueName, setVenueName] = useState(initialProfile.venueName);
  const [ownerName, setOwnerName] = useState(initialProfile.name); // doubles as page owner for venues
  const [slug, setSlug] = useState(initialProfile.slug);
  // Live availability status — used to disable Save when slug is taken
  // and to show the colored indicator next to the field.
  const [slugStatus, setSlugStatus] = useState<'idle' | 'checking' | 'available' | 'taken'>('idle');
  const [venueCountry, setVenueCountry] = useState(initialProfile.country);
  const [addressInput, setAddressInput] = useState(
    // Combine street + city/state/zip into a single human-friendly value for the input.
    [
      initialProfile.address,
      initialProfile.city,
      [initialProfile.state, initialProfile.zip].filter(Boolean).join(' '),
    ].filter(Boolean).join(', ')
  );
  // Hidden values populated by the autocomplete pick — saved separately
  // from the visible string. If the user types freehand, these stay as
  // last-selected (matches vanilla parity).
  const [addrCity, setAddrCity] = useState(initialProfile.city);
  const [addrState, setAddrState] = useState(initialProfile.state);
  const [addrZip, setAddrZip] = useState(initialProfile.zip);
  const [addrSuggestions, setAddrSuggestions] = useState<AddressSuggestion[]>([]);
  const [showAddrSuggestions, setShowAddrSuggestions] = useState(false);
  const addrTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [venueSaving, setVenueSaving] = useState(false);
  const [venueAlert, setVenueAlert] = useState<Alert>(null);

  // ── Blocked users — local state so unblock removes from list ─────
  const [blocked, setBlocked] = useState<BlockedUser[]>(initialBlocked);

  // ─────────────────────────────────────────────────────────────────
  // SAVE HANDLERS
  // ─────────────────────────────────────────────────────────────────

  async function saveProfile() {
    setProfileAlert(null);
    if (!name.trim()) {
      setProfileAlert({ type: 'error', msg: 'Please enter a name.' });
      return;
    }
    if (!country && !isTeammate) {
      setProfileAlert({ type: 'error', msg: 'Please select a country.' });
      return;
    }
    setProfileSaving(true);
    try {
      const supabase = createClient();
      const updates: Record<string, unknown> = { name: name.trim() };
      if (!isTeammate) updates.country = country;
      // DJs get an address here (the master the invoice, cash and check all
      // read). We store the FULL typed string in `address` — the invoice and
      // the payment rails display `address` as-is — plus the parsed parts from
      // the autocomplete pick, for older readers that compose from them.
      let newAddr = '';
      if (isDj) {
        newAddr = addressInput.trim();
        updates.address = newAddr;
        updates.city = addrCity;
        updates.state = addrState;
        updates.zip = addrZip;
      }
      const { error } = await supabase
        .from('users')
        .update(updates as unknown as never)
        .eq('id', initialProfile.id);
      if (error) throw error;
      setProfileAlert({ type: 'success', msg: '✓ Profile updated.' });
      // Offer to carry the new address to any rail still on a different one.
      if (isDj && newAddr && newAddr !== (initialProfile.address || '').trim()) {
        await maybeOfferAddressSync(newAddr);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      setProfileAlert({ type: 'error', msg });
    } finally {
      setProfileSaving(false);
    }
  }

  // After the master address changes, look for payment rails whose stored
  // address differs from the new one, and open the "update these too?" dialog.
  // Rails that matched the OLD account address are pre-checked (they were
  // clearly inheriting); genuinely different ones are listed unchecked, so an
  // independent address is never overwritten unless the DJ ticks it.
  async function maybeOfferAddressSync(newAddr: string) {
    try {
      const supabase = createClient();
      const { data } = await supabase
        .from('users')
        .select('payment_methods')
        .eq('id', initialProfile.id)
        .maybeSingle();
      const pmRaw = (data as unknown as { payment_methods?: unknown } | null)?.payment_methods;
      const arr: PmLike[] = Array.isArray(pmRaw) ? (pmRaw as PmLike[]) : [];
      const oldAddr = (initialProfile.address || '').trim();
      const cands: SyncCand[] = [];
      for (const m of arr) {
        if (!m || typeof m !== 'object') continue;
        if (m.type === 'cash') {
          const v = (m.dropoffAddress || '').trim();
          if (v && v !== newAddr) cands.push({ key: 'cash', label: 'Cash — office address', current: v, inherited: !!oldAddr && v === oldAddr });
        } else if (m.type === 'check') {
          const v = (m.contact || '').trim();
          if (v && v !== newAddr) cands.push({ key: 'check', label: 'Check — mailing address', current: v, inherited: !!oldAddr && v === oldAddr });
        }
      }
      if (cands.length === 0) return;
      const initChecked: Record<string, boolean> = {};
      for (const c of cands) initChecked[c.key] = c.inherited;
      setSyncPm(arr);
      setSyncCandidates(cands);
      setSyncChecked(initChecked);
      setSyncNewAddr(newAddr);
      setSyncOpen(true);
    } catch {
      // Non-fatal: the master address already saved. Worst case the DJ updates
      // the rail addresses by hand, exactly as before this feature existed.
    }
  }

  async function applyAddressSync() {
    if (!syncPm) { setSyncOpen(false); return; }
    setSyncSaving(true);
    try {
      const supabase = createClient();
      const next = syncPm.map((m) => {
        if (!m || typeof m !== 'object') return m;
        if (m.type === 'cash' && syncChecked.cash) return { ...m, dropoffAddress: syncNewAddr };
        if (m.type === 'check' && syncChecked.check) return { ...m, contact: syncNewAddr };
        return m;
      });
      const { error } = await supabase
        .from('users')
        .update({ payment_methods: next } as unknown as never)
        .eq('id', initialProfile.id);
      if (error) throw error;
      setSyncOpen(false);
      setProfileAlert({ type: 'success', msg: '✓ Address updated everywhere you chose.' });
    } catch (err) {
      setProfileAlert({ type: 'error', msg: err instanceof Error ? err.message : 'Could not update the other addresses.' });
    } finally {
      setSyncSaving(false);
    }
  }

  async function saveEmail() {
    setEmailAlert(null);
    const trimmed = newEmail.trim().toLowerCase();

    // ── HOST: a delivery address, saved through the server ───────────
    // No password (they don't have one) and no verification link. It's where
    // their paperwork gets sent, not how they log in — so getting it wrong
    // costs them a misdirected email, not access to the account.
    //
    // BUT IT STILL HAS TO BE UNIQUE, and that used to be missed. This block
    // wrote straight to the users table from the browser, checking only the
    // SHAPE of the address. A host could therefore set their delivery address
    // to an email already registered to a DJ, and nothing objected — their
    // contracts and planner links would have gone to that DJ's inbox.
    //
    // "Is this address already taken?" can only be answered against
    // auth.users, which needs the service role, so it moved to
    // /api/account/contact-email. A guard in the browser would be decoration:
    // the browser is what it's guarding against.
    if (isHost) {
      if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
        setEmailAlert({ type: 'error', msg: 'Please enter a valid email address.' });
        return;
      }
      setEmailSaving(true);
      try {
        const res = await fetch('/api/account/contact-email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: trimmed }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json?.error || 'Could not save that address.');
        setEmailAlert({ type: 'success', msg: `✓ Booking emails will go to ${trimmed}.` });
      } catch (err) {
        setEmailAlert({ type: 'error', msg: err instanceof Error ? err.message : 'Unknown error' });
      } finally {
        setEmailSaving(false);
      }
      return;
    }

    if (!trimmed || !confirmPwForEmail) {
      setEmailAlert({ type: 'error', msg: 'Please fill in all fields.' });
      return;
    }
    // Guard: nothing to do if the value matches the current address.
    // Should be prevented by the disabled Save button too, but defense in
    // depth — never hit the server with a no-op.
    if (trimmed === currentEmail.trim().toLowerCase()) {
      setEmailAlert({ type: 'error', msg: 'New email is the same as your current one.' });
      return;
    }
    setEmailSaving(true);
    try {
      // Server action handles re-auth + admin-side email update with
      // email_confirm: true. No verification email is sent — change is
      // immediate.
      const captchaToken = await turnstile.current?.getToken();
      const result = await updateMyEmailAction({
        newEmail: trimmed,
        currentPassword: confirmPwForEmail,
        captchaToken,
      });
      turnstile.current?.reset();
      if (!result.success) {
        throw new Error(result.error || 'Email update failed');
      }
      setEmailAlert({
        type: 'success',
        msg: `✓ Email changed to ${trimmed}.`,
      });
      setConfirmPwForEmail('');
      // Don't blank the email field — leave the new value visible until
      // the page reload below shows it as the persisted value.
      // Refresh so the input pre-populates with the new address.
      setTimeout(() => window.location.reload(), 1200);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      setEmailAlert({ type: 'error', msg });
    } finally {
      setEmailSaving(false);
    }
  }

  async function savePassword() {
    setPwAlert(null);
    if (!currentPw || !newPw || !confirmPw) {
      setPwAlert({ type: 'error', msg: 'Please fill in all fields.' });
      return;
    }
    if (newPw.length < 8) {
      setPwAlert({ type: 'error', msg: 'New password must be at least 8 characters.' });
      return;
    }
    if (newPw !== confirmPw) {
      setPwAlert({ type: 'error', msg: 'New passwords do not match.' });
      return;
    }
    setPwSaving(true);
    try {
      const supabase = createClient();
      const captchaToken = await turnstile.current?.getToken();
      const { error: authErr } = await supabase.auth.signInWithPassword({
        email: currentEmail,
        password: currentPw,
        options: { captchaToken },
      });
      turnstile.current?.reset();
      if (authErr) throw new Error('Current password is incorrect.');
      const { error } = await supabase.auth.updateUser({ password: newPw });
      if (error) throw error;
      setPwAlert({ type: 'success', msg: '✓ Password updated.' });
      setCurrentPw('');
      setNewPw('');
      setConfirmPw('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      setPwAlert({ type: 'error', msg });
    } finally {
      setPwSaving(false);
    }
  }

  async function saveVenue() {
    setVenueAlert(null);
    if (!venueName.trim()) {
      setVenueAlert({ type: 'error', msg: 'Venue name is required.' });
      return;
    }
    const finalSlug = makeSlug(slug);
    if (!finalSlug) {
      setVenueAlert({ type: 'error', msg: 'Profile URL is required.' });
      return;
    }
    // Block save if the live check came back "taken" — saves the user a
    // failed save round-trip + a more confusing DB-conflict error.
    if (slugStatus === 'taken') {
      setVenueAlert({ type: 'error', msg: 'That profile URL is already taken — please pick another.' });
      return;
    }

    // Extract street from the combined address input. If the visible string
    // contains the city, split there; otherwise take everything before the
    // first comma. Matches vanilla saveVenueAll.
    const fullAddress = addressInput.trim();
    let address = fullAddress;
    if (addrCity && fullAddress.includes(', ' + addrCity)) {
      address = fullAddress.split(', ' + addrCity)[0].trim();
    } else if (fullAddress.includes(',')) {
      address = fullAddress.split(',')[0].trim();
    }

    setVenueSaving(true);
    try {
      const supabase = createClient();
      // Slug uniqueness — only check if it changed
      if (finalSlug !== initialProfile.slug) {
        const { data: existing } = await supabase
          .from('users')
          .select('id')
          .eq('slug', finalSlug)
          .neq('id', initialProfile.id)
          .limit(1);
        if (existing && existing.length > 0) {
          throw new Error('That profile URL is already taken.');
        }
      }

      const finalOwnerName = ownerName.trim() || venueName.trim();
      const { error } = await supabase
        .from('users')
        .update({
          venue_name: venueName.trim(),
          name: finalOwnerName,
          slug: finalSlug,
          address,
          city: addrCity,
          state: addrState,
          zip: addrZip,
          country: venueCountry,
        } as unknown as never)
        .eq('id', initialProfile.id);
      if (error) throw error;

      setVenueAlert({ type: 'success', msg: '✓ Venue profile saved.' });
      // Sync the slug into local state so a re-edit doesn't think it's
      // still the "old" slug
      setSlug(finalSlug);
      // Also sync the parallel "Profile Info" name field — vanilla writes
      // both name + venue_name together, so the Profile Info name should
      // reflect the same value.
      setName(finalOwnerName);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      setVenueAlert({ type: 'error', msg });
    } finally {
      setVenueSaving(false);
    }
  }

  async function unblock(userId: string) {
    if (!confirm('Unblock this user?')) return;
    try {
      const supabase = createClient();
      const updated = blocked.filter((b) => b.id !== userId).map((b) => b.id);
      const { error } = await supabase
        .from('users')
        .update({ blocked_users: updated } as unknown as never)
        .eq('id', initialProfile.id);
      if (error) throw error;
      setBlocked((prev) => prev.filter((b) => b.id !== userId));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      alert('Error: ' + msg);
    }
  }

  // ─────────────────────────────────────────────────────────────────
  // ADDRESS AUTOCOMPLETE
  // ─────────────────────────────────────────────────────────────────

  function onAddressChange(val: string) {
    setAddressInput(val);
    if (addrTimerRef.current) clearTimeout(addrTimerRef.current);
    if (val.trim().length < 5) {
      setAddrSuggestions([]);
      setShowAddrSuggestions(false);
      return;
    }
    addrTimerRef.current = setTimeout(async () => {
      const results = await searchAddresses(val.trim(), venueCountry);
      setAddrSuggestions(results);
      setShowAddrSuggestions(results.length > 0);
    }, 600);
  }

  function onAddressPick(s: AddressSuggestion) {
    // Build a single human-friendly address for the visible field
    const stateZip = [s.state, s.zip].filter(Boolean).join(' ');
    const fullAddr = [s.street, s.city, stateZip].filter(Boolean).join(', ');
    setAddressInput(fullAddr);
    setAddrCity(s.city);
    setAddrState(s.state);
    setAddrZip(s.zip);
    setShowAddrSuggestions(false);
  }

  // Cleanup the debounce timer on unmount
  useEffect(() => () => {
    if (addrTimerRef.current) clearTimeout(addrTimerRef.current);
  }, []);

  // ─────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────

  return (
    <div className={styles.pageWrap}>
      {/* Invisible bot check, mounted once — re-auth for email/password changes
          needs a Turnstile token under Supabase's account-wide protection. */}
      <Turnstile ref={turnstile} />

      <div className={styles.pageHeader}>
        <h1>Account Settings</h1>
        <p>Manage your account, profile, and security.</p>
        {/* Site-tour entry point — always available here (the header pill only
            shows for the first 30 days). Fires the same event the Header
            launcher does; SiteTour (mounted in Header) picks the right variant
            for this account and starts the spotlight walkthrough. */}
        <button
          type="button"
          onClick={() => {
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('gdc:start-tour'));
            }
          }}
          style={{
            marginTop: 10,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 7,
            padding: '8px 14px',
            borderRadius: 999,
            border: '1px solid rgba(45,212,191,0.5)',
            background: 'rgba(45,212,191,0.12)',
            color: '#0d9488',
            fontWeight: 600,
            fontSize: 13,
            cursor: 'pointer',
          }}
        >
          <span aria-hidden>🧭</span> Take the site tour
        </button>
      </div>

      {/* Venue card — only for venue role */}
      {isVenue && (
        <div className={styles.card}>
          <h2>Venue Profile</h2>
          {venueAlert && <AlertBlock alert={venueAlert} />}

          <div className={styles.formGroup}>
            <label>Venue Name</label>
            <input
              type="text"
              placeholder="The Grand Ballroom"
              value={venueName}
              onChange={(e) => setVenueName(e.target.value)}
            />
          </div>

          <div className={styles.formGroup}>
            <label>Venue Page Owner</label>
            <input
              type="text"
              placeholder="Your full name"
              value={ownerName}
              onChange={(e) => setOwnerName(e.target.value)}
            />
          </div>

          <div className={styles.formGroup}>
            {/* Profile URL — uses the same SlugInput component as signup
                so the styling (red border + alternatives when taken) is
                identical to what users saw when signing up. */}
            <SlugInput
              value={slug}
              onChange={setSlug}
              onStatusChange={setSlugStatus}
              generateAlternatives={generateVenueAlternatives}
              placeholder="the-grand-ballroom"
              excludeUserId={initialProfile.id}
              originalSlug={initialProfile.slug}
            />
          </div>

          <div className={styles.formGroup} style={{ position: 'relative' }}>
            <label>Address</label>
            <input
              type="text"
              placeholder="123 Main St, City, State ZIP"
              value={addressInput}
              onChange={(e) => onAddressChange(e.target.value)}
              onBlur={() => setTimeout(() => setShowAddrSuggestions(false), 150)}
              onFocus={() => {
                if (addrSuggestions.length > 0) setShowAddrSuggestions(true);
              }}
              autoComplete="off"
            />
            {showAddrSuggestions && addrSuggestions.length > 0 && (
              <div className={styles.addrSuggestions}>
                {addrSuggestions.map((s, i) => (
                  <div
                    key={i}
                    className={styles.addrSuggestion}
                    // onMouseDown fires before input.onBlur, so we reliably
                    // capture the click before the dropdown is dismissed.
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onAddressPick(s);
                    }}
                  >
                    {s.display.length > 60
                      ? s.display.substring(0, 60) + '…'
                      : s.display}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className={styles.formGroup}>
            <label>Country</label>
            <select
              value={venueCountry}
              onChange={(e) => setVenueCountry(e.target.value)}
            >
              <option value="">Select country...</option>
              {COUNTRIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>

          <button
            type="button"
            className={styles.saveBtn}
            disabled={venueSaving}
            onClick={saveVenue}
          >
            {venueSaving ? 'Saving…' : 'Save Venue Profile'}
          </button>
        </div>
      )}

      {/* Profile Information */}
      <div className={styles.card}>
        <h2>Profile Information</h2>
        {/* A staff login's team level, so they can see what kind of account
            they have (Admin / Manager / Assistant). Owners/hosts see nothing. */}
        {isTeammate && actingRole && (
          <div style={{ margin: '2px 0 14px' }}>
            <span style={{ fontSize: '.62rem', fontWeight: 700, letterSpacing: '.05em', textTransform: 'uppercase', color: 'var(--muted,#9aa)' }}>
              Account type
            </span>
            <div style={{ marginTop: 6 }}>
              <span style={{ display: 'inline-block', fontSize: '.72rem', fontWeight: 700, letterSpacing: '.06em', textTransform: 'uppercase', color: 'var(--neon,#00e0a4)', background: 'rgba(0,224,164,.12)', border: '1px solid rgba(0,224,164,.35)', borderRadius: 999, padding: '.2rem .7rem' }}>
                {actingRole === 'admin' ? 'Admin' : actingRole === 'manager' ? 'Manager' : actingRole === 'assistant' ? 'Assistant' : actingRole}
              </span>
            </div>
            <p style={{ margin: '8px 0 0', fontSize: '.72rem', lineHeight: 1.5, color: 'var(--muted,#9aa)' }}>
              All activity on this account can be tracked by the account owner.
            </p>
          </div>
        )}
        {profileAlert && <AlertBlock alert={profileAlert} />}

        <div className={styles.formGroup}>
          <label>Full Name</label>
          <input
            type="text"
            placeholder="Your name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        {!isTeammate && (
        <div className={styles.formGroup}>
          <label>Country</label>
          <select value={country} onChange={(e) => setCountry(e.target.value)}>
            <option value="">Select country...</option>
            {COUNTRIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>
        )}

        {/* The DJ's ONE address. Whatever's here flows to the invoice and to
            the Cash office / Check mailing fields by default; change it and
            we offer to update those too. Reuses the same autocomplete as the
            venue card. DJ role only — venues set theirs in the Venue card,
            hosts have a delivery address on the Email card. */}
        {isDj && (
          <div className={styles.formGroup} style={{ position: 'relative' }}>
            <label>Business / mailing address</label>
            <input
              type="text"
              placeholder="123 Main St, City, State ZIP"
              value={addressInput}
              onChange={(e) => onAddressChange(e.target.value)}
              onBlur={() => setTimeout(() => setShowAddrSuggestions(false), 150)}
              onFocus={() => { if (addrSuggestions.length > 0) setShowAddrSuggestions(true); }}
              autoComplete="off"
            />
            {showAddrSuggestions && addrSuggestions.length > 0 && (
              <div className={styles.addrSuggestions}>
                {addrSuggestions.map((sg, i) => (
                  <div
                    key={i}
                    className={styles.addrSuggestion}
                    onMouseDown={(e) => { e.preventDefault(); onAddressPick(sg); }}
                  >
                    {sg.display.length > 60 ? sg.display.substring(0, 60) + '…' : sg.display}
                  </div>
                ))}
              </div>
            )}
            <p style={{ margin: '.4rem 0 0', fontSize: '.72rem', color: 'var(--muted, #8a8aa0)', lineHeight: 1.5 }}>
              Used on your invoices, and as the default for Cash and Check payment addresses.
            </p>
          </div>
        )}

        <button
          type="button"
          className={styles.saveBtn}
          disabled={profileSaving}
          onClick={saveProfile}
        >
          {profileSaving ? 'Saving…' : 'Save Changes'}
        </button>
      </div>

      {(isDj || canManageTeam) && <TeamSection djType={teamDjType} />}

      {/* Email */}
      <div className={styles.card}>
        <h2>Email Address</h2>
        {emailAlert && <AlertBlock alert={emailAlert} />}

        {/* Single editable field. Pre-populated with the current address;
            the user edits it in place. The password field below is what
            actually authorizes the change — no save without re-auth. */}
        <div className={styles.formGroup}>
          <label>Email</label>
          <input
            type="email"
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            placeholder={isHost ? 'your@email.com' : undefined}
            disabled={isTeammate}
          />
          {isHost && (
            <small style={{ display: 'block', marginTop: '.4rem', color: 'var(--muted)', fontSize: '.72rem', lineHeight: 1.4 }}>
              Booking details, contracts and planner links are sent here.
            </small>
          )}
          {isTeammate && (
            <small style={{ display: 'block', marginTop: '.4rem', color: 'var(--muted)', fontSize: '.72rem', lineHeight: 1.4 }}>
              This is your team login email. To change it, ask the account owner to re-invite you.
            </small>
          )}
        </div>

        {/* Password confirmation — not for hosts or teammates (no password). */}
        {!isHost && !isTeammate && (
          <div className={styles.formGroup}>
            <label>Current Password (to confirm)</label>
            <input
              type="password"
              placeholder="Enter your current password"
              value={confirmPwForEmail}
              onChange={(e) => setConfirmPwForEmail(e.target.value)}
            />
          </div>
        )}

        {!isTeammate && (
        <button
          type="button"
          className={styles.saveBtn}
          disabled={emailSaving || !emailChanged}
          onClick={saveEmail}
        >
          {emailSaving ? 'Updating…' : 'Update Email'}
        </button>
        )}
      </div>

      {/* Phone — hosts only. Sits where Change Password would be, because for
          a host this IS the credential. Unlike the email card above it needs a
          code, sent to the NEW number, so a typo can't lock them out. */}
      {isHost && (
        <HostPhoneCard
          userId={initialProfile.id}
          currentPhone={currentPhone}
          currentSmsPhone={currentSmsPhone}
        />
      )}

      {/* Password — hidden for hosts AND teammates. They sign in with a code,
          so there is no password to change and the card could only ever fail. */}
      {!isHost && !isTeammate && (
      <div className={styles.card}>
        <h2>Change Password</h2>
        {pwAlert && <AlertBlock alert={pwAlert} />}

        <div className={styles.formGroup}>
          <label>Current Password</label>
          <input
            type="password"
            placeholder="Current password"
            value={currentPw}
            onChange={(e) => setCurrentPw(e.target.value)}
          />
        </div>

        <div className={styles.formGroup}>
          <label>New Password</label>
          <input
            type="password"
            placeholder="Minimum 8 characters"
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
          />
        </div>

        <div className={styles.formGroup}>
          <label>Confirm New Password</label>
          <input
            type="password"
            placeholder="Repeat new password"
            value={confirmPw}
            onChange={(e) => setConfirmPw(e.target.value)}
          />
        </div>

        <button
          type="button"
          className={styles.saveBtn}
          disabled={pwSaving}
          onClick={savePassword}
        >
          {pwSaving ? 'Updating…' : 'Update Password'}
        </button>
      </div>
      )}

      {/* ── Notifications ──────────────────────────────────────────────
          Email + text preferences live on their own page now. Hosts, venues,
          and teammates get here from this link; DJs use the header/menu link.
          Teammates see EMAIL preferences only — the notifications page hides
          the text/SMS column for staff logins. */}
      {!isDj && (
        <div className={styles.card}>
          <h2>Notifications</h2>
          <p className={styles.cardHint}>
            {isTeammate
              ? 'Choose which email alerts you receive for bookings and inbox messages. Text alerts aren’t available on staff logins.'
              : 'Choose which email and text alerts you receive for bookings and inbox messages.'}
          </p>
          <Link
            href="/notifications"
            className={styles.saveBtn}
            style={{ display: 'block', textAlign: 'center', textDecoration: 'none' }}
          >
            Manage Notifications
          </Link>
        </div>
      )}

      {/* Blocked Users — only shown if there are any */}
      {blocked.length > 0 && (
        <div className={styles.blockedSection}>
          <div className={styles.blockedHeader}>Blocked Users</div>
          <div>
            {blocked.map((u) => (
              <div key={u.id} className={styles.blockedRow}>
                <span>{u.name}</span>
                <button
                  type="button"
                  onClick={() => unblock(u.id)}
                  className={styles.unblockBtn}
                >
                  Unblock
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
      {syncOpen && (
        <div
          onClick={() => { if (!syncSaving) setSyncOpen(false); }}
          style={{
            position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,.65)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: 'var(--bg-card,#14141f)', border: '1px solid rgba(255,255,255,.14)',
              borderRadius: 12, padding: '1.2rem 1.3rem', maxWidth: 520, width: '100%',
              boxShadow: '0 12px 40px rgba(0,0,0,.6)',
            }}
          >
            <div style={{ fontWeight: 800, color: 'var(--white,#fff)', fontSize: '1rem', marginBottom: '.5rem' }}>
              Update your other addresses?
            </div>
            <p style={{ margin: '0 0 .35rem', fontSize: '.8rem', color: 'var(--muted,#8a8aa0)', lineHeight: 1.5 }}>
              Your account address is now:
            </p>
            <p style={{ margin: '0 0 .9rem', fontSize: '.85rem', color: 'var(--white,#fff)', fontWeight: 600 }}>
              {syncNewAddr}
            </p>
            <p style={{ margin: '0 0 .6rem', fontSize: '.8rem', color: 'var(--muted,#8a8aa0)', lineHeight: 1.5 }}>
              These places have a different address set. Tick any you want moved to your new address; untick to keep as-is.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '.5rem', marginBottom: '1rem' }}>
              {syncCandidates.map((c) => (
                <label key={c.key} style={{ display: 'flex', gap: '.6rem', alignItems: 'flex-start', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={!!syncChecked[c.key]}
                    onChange={(e) => setSyncChecked((prev) => ({ ...prev, [c.key]: e.target.checked }))}
                    style={{ marginTop: 3, accentColor: 'var(--neon,#00e0a4)', width: 15, height: 15 }}
                  />
                  <span style={{ fontSize: '.82rem', color: 'var(--white,#fff)', lineHeight: 1.45 }}>
                    <strong>{c.label}</strong>
                    <span style={{ display: 'block', color: 'var(--muted,#8a8aa0)', fontSize: '.76rem' }}>
                      currently: {c.current}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <div style={{ display: 'flex', gap: '.6rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => setSyncOpen(false)}
                disabled={syncSaving}
                style={{ background: 'transparent', border: '1px solid rgba(255,255,255,.28)', color: 'var(--white,#fff)', fontWeight: 600, borderRadius: 6, padding: '.55rem 1.1rem', cursor: syncSaving ? 'default' : 'pointer', fontSize: '.8rem' }}
              >
                Keep them as they are
              </button>
              <button
                type="button"
                onClick={() => void applyAddressSync()}
                disabled={syncSaving || !syncCandidates.some((c) => syncChecked[c.key])}
                style={{
                  background: 'var(--neon,#00e0a4)', border: 'none', color: '#06231b', fontWeight: 800,
                  borderRadius: 6, padding: '.55rem 1.2rem', fontSize: '.8rem',
                  cursor: (syncSaving || !syncCandidates.some((c) => syncChecked[c.key])) ? 'default' : 'pointer',
                  opacity: (syncSaving || !syncCandidates.some((c) => syncChecked[c.key])) ? 0.5 : 1,
                }}
              >
                {syncSaving ? 'Updating…' : 'Update checked'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Timezone — the clock the "Expires in" countdown on the requests this
          user sends is measured in. Defaults to automatic (from their ZIP).
          Owner-only: changing the account timezone is an owner setting, so
          teammates don't see this section. */}
      {!isTeammate && <TimezoneSection audience="host" />}

      {/* AI Assistant on/off — DJ owners only (teammates ride the owner's
          setting; hosts don't get the assistant). Paid-tier eligibility is
          enforced server-side; this is just the show/hide preference. */}
      {isDj && !isTeammate && <AssistantSection />}

      {/* Profile Booking Assistant — the booker-facing bot. Premium Pro feature;
          the section shows an upsell for lower tiers. DJ owners only. */}
      {isDj && !isTeammate && <BookingBotSection />}

      {/* Two-factor authentication — optional for everyone, required for the
          platform admin. Full manage flow lives on its own /security page. */}
      {!isTeammate && (
        <div className={styles.card}>
          <h2>Security</h2>
          <p className={styles.cardHint}>
            Add two-factor authentication (an authenticator-app code) for an extra
            layer of protection at login.
          </p>
          <Link href="/security" className={styles.saveBtn} style={{ display: 'inline-block', textDecoration: 'none' }}>
            Manage two-factor authentication
          </Link>
        </div>
      )}

      {/* Self-service delete for HOST / VENUE accounts — same 90-day soft-delete
          flow DJs get (password + type DELETE, reactivate-on-login). Teammates
          keep their own simpler delete below. */}
      {(isHost || isVenue) && (
        <div className={styles.card}>
          <DeleteAccountBlock />
        </div>
      )}

      {/* Delete account — teammates only. A staff login has no standalone value,
          and deleting it frees the email for a real account later. */}
      {isTeammate && (
        <div className={styles.card}>
          <h2>Delete Account</h2>
          <p className={styles.cardHint}>
            Removes your staff login from every team and deletes the account. Your
            email is freed so you can create your own account later. This can&apos;t
            be undone.
          </p>
          <button
            type="button"
            onClick={() => setShowDelete(true)}
            style={{ background: '#ff6b6b', border: 'none', borderRadius: 8, color: '#fff', fontWeight: 700, padding: '.6rem 1.2rem', cursor: 'pointer', fontSize: '.85rem' }}
          >
            Delete My Account
          </button>
        </div>
      )}

      {showDelete && (
        <div
          onClick={() => { if (!deleting) setShowDelete(false); }}
          style={{ position: 'fixed', inset: 0, background: 'rgba(4,4,10,.65)', backdropFilter: 'blur(2px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ background: '#14141c', border: '1px solid rgba(255,255,255,.14)', borderRadius: 16, padding: '1.5rem', maxWidth: 400, width: '100%', boxShadow: '0 24px 70px rgba(0,0,0,.55)' }}
          >
            <div style={{ width: 44, height: 44, borderRadius: '50%', background: 'rgba(255,107,107,.14)', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: '.9rem' }}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#ff6b6b" strokeWidth="2"><path d="M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m2 0v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6" /></svg>
            </div>
            <h3 style={{ margin: '0 0 .5rem', fontSize: '1.15rem', color: '#fff' }}>Delete your account?</h3>
            <p style={{ margin: '0 0 1.2rem', fontSize: '.85rem', color: 'var(--muted,#8a8aa0)', lineHeight: 1.6 }}>
              You&apos;ll be removed from every team and your login will be permanently deleted. This can&apos;t be undone.
            </p>
            {deleteErr && <p style={{ color: '#ff8f8f', fontSize: '.8rem', margin: '0 0 .8rem' }}>{deleteErr}</p>}
            <div style={{ display: 'flex', gap: '.6rem', justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setShowDelete(false)} disabled={deleting} style={{ background: 'transparent', border: '1px solid rgba(255,255,255,.25)', borderRadius: 8, color: '#fff', padding: '.6rem 1.1rem', cursor: 'pointer', fontSize: '.85rem', fontWeight: 600 }}>Cancel</button>
              <button type="button" onClick={deleteMyAccount} disabled={deleting} style={{ background: '#ff6b6b', border: 'none', borderRadius: 8, color: '#fff', fontWeight: 700, padding: '.6rem 1.2rem', cursor: 'pointer', fontSize: '.85rem' }}>{deleting ? 'Deleting…' : 'Delete Account'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function AlertBlock({ alert }: { alert: NonNullable<Alert> }) {
  return (
    <div
      className={`${styles.alert} ${
        alert.type === 'success' ? styles.alertSuccess : styles.alertError
      }`}
    >
      {alert.msg}
    </div>
  );
}
