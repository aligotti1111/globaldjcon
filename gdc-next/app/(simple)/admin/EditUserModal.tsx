'use client';

// EditUserModal — admin edits any user's full profile.
// Faithful port of vanilla adm-edit.js openEditModal + saveEdit.

import { useEffect, useState } from 'react';
import styles from './admin.module.css';
import { updateUserAction, getUserEmailAction, grantCompAction, clearCompAction, getContractUsageAction, setContractUsageAction, getDjPayDiscountAction, setDjDiscountsAction, setUserPasswordAction, getDjBookingSettingsAction, setDjBookingSettingsAction, cancelUserSubscriptionAction, type ContractUsageInfo, type DjBookingSettingsData } from './actions';
import type { AdminUserRow } from './page';
import { COUNTRIES, US_STATES, TRAVEL_DISTANCES } from '../../(main)/update-dj-profile/constants';
import DiscountsSection from '../../(main)/update-dj-profile/DiscountsSection';
import RichTextEditor from '../../(main)/update-dj-profile/RichTextEditor';
import ProfileQrCode from '../../(main)/update-dj-profile/ProfileQrCode';
import type { PromoCode, Sale, DiscountExclusion } from '../../(main)/[slug]/bookingSettings';
import { currencySymbol } from '@/lib/constants';
import { METHOD_TYPES, displayHandle, type PaymentMethod } from '@/lib/paymentMethods';

// Build select options that always include the row's current value, so a saved
// value not in the preset list (e.g. an old free-text entry) isn't silently
// dropped when the field becomes a dropdown.
function withCurrent(opts: { val: string; label: string }[], current: string): { val: string; label: string }[] {
  if (!current || opts.some((o) => o.val === current)) return opts;
  return [...opts, { val: current, label: current }];
}

interface Props {
  user: AdminUserRow | null;
  email: string;
  onClose: () => void;
  onSaved: (user: AdminUserRow, newEmail: string | null) => void;
  /** When true, render the editor inline (no modal backdrop) so it can be
   *  embedded in an expanded account row instead of a popup. */
  inline?: boolean;
  /** Reports whether the editor has unsaved changes, so the parent can warn
   *  before collapsing/switching rows. */
  onDirtyChange?: (dirty: boolean) => void;
  /** When true, this account self-deleted — show a Reactivate button at the
   *  bottom of the editor. */
  showReactivate?: boolean;
  /** Called when the admin clicks Reactivate (handled by the parent). */
  onReactivate?: () => void;
}

export default function EditUserModal({ user, email: initialEmail, onClose, onSaved, inline = false, onDirtyChange, showReactivate = false, onReactivate }: Props) {
  // Form state — initialized from user prop, updated by inputs
  const [emailInput, setEmailInput] = useState(initialEmail);
  const [emailLoading, setEmailLoading] = useState(false);
  const [emailHint, setEmailHint] = useState({
    msg: 'New email is auto-confirmed; no verification email sent to user.',
    isError: false,
  });

  // Identity
  const [name, setName] = useState(user?.name || '');
  const [venueName, setVenueName] = useState(user?.venue_name || '');
  const [slug, setSlug] = useState(user?.slug || '');
  // Role / DJ type are no longer editable in this modal, but we keep their
  // values so they're saved unchanged and still drive conditional fields below.
  const [role] = useState(user?.role || 'dj');
  const [djType] = useState(user?.dj_type || '');

  // Location
  const [country, setCountry] = useState(user?.country || '');
  // Some rows store the state as a 2-letter abbreviation ("NY"), but the
  // dropdown options use full names ("New York"). Normalize on load so the
  // right option is selected instead of "NY" being appended as a duplicate.
  const [state, setState] = useState(normalizeUsState(user?.state || ''));
  const [city, setCity] = useState(user?.city || '');
  const [zip, setZip] = useState(user?.zip || '');
  const [address, setAddress] = useState(user?.address || '');
  const [travelDistance, setTravelDistance] = useState(user?.travel_distance || '');

  // Bio + contact
  const [bio, setBio] = useState(user?.bio || '');
  const [phone, setPhone] = useState(user?.phone || '');
  const [website, setWebsite] = useState(user?.website || '');
  const [instagram, setInstagram] = useState(user?.instagram || '');
  const [soundcloud, setSoundcloud] = useState(user?.soundcloud || '');
  const [tiktok, setTiktok] = useState(user?.tiktok || '');
  const [facebook, setFacebook] = useState(user?.facebook || '');
  const [twitch, setTwitch] = useState(user?.twitch || '');

  // Flags
  const [claimed, setClaimed] = useState(user?.claimed !== false);
  const [profilePrivate, setProfilePrivate] = useState(user?.profile_private === true);
  const [emailVerified, setEmailVerified] = useState(user?.email_verified === true);

  // Submit state
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ msg: string; type: 'ok' | 'err' | '' }>({ msg: '', type: '' });

  // ── Free access (comp) ───────────────────────────────────────────
  // The date field pre-fills with the user's current comp expiry. Changing
  // it (and the plan) then hitting Save Changes grants/updates the comp;
  // clearing the date and saving removes it. No separate button — it's part
  // of the normal account save.
  // Default the Plan dropdown to the account's actual effective tier — the
  // higher of an active paid subscription and an unexpired comp — so it mirrors
  // what they're really on (e.g. a Premium Pro subscriber shows Premium Pro),
  // not always Starter. Falls back to Starter for a free/none account.
  const initialGrantTier = (() => {
    const now = Date.now();
    let t = 0;
    if ((user?.sub_status === 'active' || user?.sub_status === 'grace') && (user?.sub_tier ?? 0) > 0) {
      t = Math.max(t, user?.sub_tier ?? 0);
    }
    if ((user?.comp_tier ?? 0) > 0 && user?.comp_expires_at && new Date(user.comp_expires_at).getTime() > now) {
      t = Math.max(t, user?.comp_tier ?? 0);
    }
    return t >= 1 && t <= 4 ? t : 1;
  })();
  const initialGrantDate = (() => {
    // Show the account's current access-through date: an existing comp expiry
    // if set, otherwise the paid subscription's renewal date — so the field is
    // pre-filled (not blank) and the admin can move it forward from there.
    const raw = user?.comp_expires_at || user?.sub_period_end || '';
    if (!raw) return '';
    const d = new Date(raw);
    if (isNaN(d.getTime())) return '';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  })();
  const [grantTier, setGrantTier] = useState<number>(initialGrantTier);
  const [grantDate, setGrantDate] = useState<string>(initialGrantDate);
  // A paying subscriber's plan + renewal are managed by Stripe, so the admin
  // free-access controls are locked for them (read-only display only).
  const isSubscribed = !!(user && (user.sub_tier ?? 0) > 0 &&
    (user.sub_status === 'active' || user.sub_status === 'grace'));
  // Paid access = an active paid subscription OR a live comp (free access the
  // admin granted). The Profile QR is a premium feature, so it only generates
  // for paid accounts — mirrors the DJ-facing gate (locked={!isPaid}).
  const isPaidForQr = isSubscribed || !!(user?.comp_expires_at &&
    new Date(user.comp_expires_at).getTime() > Date.now());

  // Live slug preview
  const slugPreview = (slug || '').toLowerCase().trim().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'slug';

  // ── Contracts used this cycle (admin override) ───────────────────
  // Shown only for DJs with a live allowance (subscribed / comp / promo).
  // The admin edits the USED number; the ALLOWED number comes from the plan.
  const [usage, setUsage] = useState<ContractUsageInfo | null>(null);
  const [usageInput, setUsageInput] = useState('');
  const [usageMsg, setUsageMsg] = useState<{ msg: string; ok: boolean } | null>(null);
  useEffect(() => {
    if (!user?.id || (user.role && user.role !== 'dj')) return;
    let cancelled = false;
    getContractUsageAction({ user_id: user.id }).then((r) => {
      if (cancelled) return;
      if (r.success && r.usage) {
        setUsage(r.usage);
        setUsageInput(String(r.usage.used));
      }
    });
    return () => { cancelled = true; };
  }, [user?.id, user?.role]);

  // ── Booking discounts + accepted payment methods (DJs only) ──────
  // The DJ's sale/promo codes/exclusions live in users.booking_settings; the
  // payment rails they accept live in users.payment_methods (+ card via
  // stripe_connect_ready). Loaded on open; discounts are editable (reusing the
  // DJ-facing DiscountsSection), payment methods are shown read-only.
  const isDj = (user?.role || 'dj') === 'dj';
  // Which section the sidebar nav has open. The modal shows one section at a
  // time instead of one long scroll.
  const [section, setSection] = useState<'profile' | 'contact' | 'access' | 'billing' | 'rates' | 'payments' | 'discounts'>('profile');
  const [discLoaded, setDiscLoaded] = useState(false);
  const [promoCodes, setPromoCodes] = useState<PromoCode[]>([]);
  const [sale, setSale] = useState<Sale>({});
  const [saleHistory, setSaleHistory] = useState<Sale[]>([]);
  const [exclusions, setExclusions] = useState<DiscountExclusion[]>([]);
  const [rateCurrency, setRateCurrency] = useState('USD');
  const [payMethods, setPayMethods] = useState<PaymentMethod[]>([]);
  const [cardReady, setCardReady] = useState(false);
  const [discDirty, setDiscDirty] = useState(false);
  const [discSaving, setDiscSaving] = useState(false);
  const [discMsg, setDiscMsg] = useState<{ msg: string; ok: boolean } | null>(null);

  useEffect(() => {
    if (!user?.id || !isDj) return;
    let cancelled = false;
    getDjPayDiscountAction({ user_id: user.id }).then((r) => {
      if (cancelled || !r.success || !r.info) return;
      setPromoCodes((r.info.promo_codes as PromoCode[]) || []);
      setSale((r.info.sale as Sale) || {});
      setSaleHistory((r.info.sale_history as Sale[]) || []);
      setExclusions((r.info.exclusions as DiscountExclusion[]) || []);
      setRateCurrency(r.info.rate_currency || 'USD');
      setPayMethods((r.info.payment_methods as PaymentMethod[]) || []);
      setCardReady(!!r.info.stripe_connect_ready);
      // Show the current banner (the list row may not carry banner_url).
      if (r.info.banner_url) setBannerUrl(r.info.banner_url);
      setDiscLoaded(true);
    });
    return () => { cancelled = true; };
  }, [user?.id, isDj]);

  function onDiscountChange(patch: { promo_codes?: PromoCode[]; sale?: Sale; sale_history?: Sale[]; exclusions?: DiscountExclusion[] }) {
    if (patch.promo_codes !== undefined) setPromoCodes(patch.promo_codes);
    if (patch.sale !== undefined) setSale(patch.sale);
    if (patch.sale_history !== undefined) setSaleHistory(patch.sale_history);
    if (patch.exclusions !== undefined) setExclusions(patch.exclusions);
    setDiscDirty(true);
    setDiscMsg(null);
  }

  async function saveDiscounts() {
    if (!user?.id) return;
    setDiscSaving(true);
    setDiscMsg(null);
    const r = await setDjDiscountsAction({
      user_id: user.id,
      patch: { promo_codes: promoCodes, sale, sale_history: saleHistory, exclusions },
    });
    setDiscSaving(false);
    if (r.success) {
      setDiscDirty(false);
      setDiscMsg({ msg: '✓ Discounts saved.', ok: true });
    } else {
      setDiscMsg({ msg: '✗ ' + (r.error || 'Could not save.'), ok: false });
    }
  }

  // ── Set password (admin reset) ───────────────────────────────────
  const [newPassword, setNewPassword] = useState('');
  const [pwSaving, setPwSaving] = useState(false);
  const [pwMsg, setPwMsg] = useState<{ msg: string; ok: boolean } | null>(null);
  async function savePassword() {
    if (!user?.id) return;
    if (newPassword.trim().length < 8) { setPwMsg({ msg: 'Password must be at least 8 characters.', ok: false }); return; }
    setPwSaving(true);
    setPwMsg(null);
    const r = await setUserPasswordAction({ user_id: user.id, password: newPassword });
    setPwSaving(false);
    if (r.success) { setPwMsg({ msg: '✓ Password updated.', ok: true }); setNewPassword(''); }
    else setPwMsg({ msg: '✗ ' + (r.error || 'Could not update.'), ok: false });
  }

  // ── Cancel subscription (admin) ──────────────────────────────────
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelMsg, setCancelMsg] = useState<{ msg: string; ok: boolean } | null>(null);
  async function cancelSubscription() {
    if (!user?.id) return;
    if (!window.confirm('Cancel this subscription at the end of the current billing period? They keep access until then; no further charges.')) return;
    setCancelBusy(true);
    setCancelMsg(null);
    const r = await cancelUserSubscriptionAction({ user_id: user.id });
    setCancelBusy(false);
    if (r.success) {
      setCancelMsg({ msg: r.canceledAt ? `✓ Will cancel on ${new Date(r.canceledAt).toLocaleDateString()}.` : '✓ Set to cancel at period end.', ok: true });
    } else {
      setCancelMsg({ msg: '✗ ' + (r.error || 'Could not cancel.'), ok: false });
    }
  }

  // ── Banner upload (admin, for any DJ) ────────────────────────────
  const [bannerUrl, setBannerUrl] = useState<string | null>(
    (user as unknown as { banner_url?: string | null })?.banner_url ?? null,
  );
  const [bannerBusy, setBannerBusy] = useState(false);
  const [bannerMsg, setBannerMsg] = useState<{ msg: string; ok: boolean } | null>(null);
  async function uploadBanner(file: File) {
    if (!user?.id) return;
    if (!file.type.startsWith('image/')) { setBannerMsg({ msg: 'File must be an image.', ok: false }); return; }
    if (file.size > 5 * 1024 * 1024) { setBannerMsg({ msg: 'Image must be 5 MB or smaller.', ok: false }); return; }
    setBannerBusy(true);
    setBannerMsg(null);
    try {
      const fd = new FormData();
      fd.append('user_id', user.id);
      fd.append('file', file);
      const res = await fetch('/api/admin/set-banner', { method: 'POST', body: fd });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Upload failed.');
      setBannerUrl(j.banner_url || null);
      setBannerMsg({ msg: '✓ Banner updated.', ok: true });
    } catch (e) {
      setBannerMsg({ msg: '✗ ' + (e instanceof Error ? e.message : 'Upload failed.'), ok: false });
    } finally {
      setBannerBusy(false);
    }
  }
  async function removeBanner() {
    if (!user?.id) return;
    setBannerBusy(true);
    setBannerMsg(null);
    try {
      const fd = new FormData();
      fd.append('user_id', user.id);
      fd.append('remove', '1');
      const res = await fetch('/api/admin/set-banner', { method: 'POST', body: fd });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Remove failed.');
      setBannerUrl(null);
      setBannerMsg({ msg: '✓ Banner removed.', ok: true });
    } catch (e) {
      setBannerMsg({ msg: '✗ ' + (e instanceof Error ? e.message : 'Remove failed.'), ok: false });
    } finally {
      setBannerBusy(false);
    }
  }

  // ── Booking settings (editable) ──────────────────────────────────
  const [bk, setBk] = useState<DjBookingSettingsData | null>(null);
  const [bkLoading, setBkLoading] = useState(false);
  const [bkLoaded, setBkLoaded] = useState(false);
  const [bkDirty, setBkDirty] = useState(false);
  const [bkSaving, setBkSaving] = useState(false);
  const [bkMsg, setBkMsg] = useState<{ msg: string; ok: boolean } | null>(null);
  useEffect(() => {
    if (!user?.id || !isDj || bkLoaded || (section !== 'billing' && section !== 'rates')) return;
    setBkLoading(true);
    getDjBookingSettingsAction({ user_id: user.id }).then((r) => {
      if (r.success && r.data) setBk(r.data);
      setBkLoaded(true);
      setBkLoading(false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, isDj, section, bkLoaded]);
  function patchBk(p: Partial<DjBookingSettingsData>) {
    setBk((cur) => (cur ? { ...cur, ...p } : cur));
    setBkDirty(true);
    setBkMsg(null);
  }
  // Immutably patch one mobile package's fields, preserving every other field.
  function patchPackage(eventType: string, idx: number, changes: Record<string, unknown>) {
    setBk((cur) => {
      if (!cur) return cur;
      const mp: Record<string, Array<Record<string, unknown>>> = { ...cur.mob_packages };
      const arr = (mp[eventType] || []).slice();
      arr[idx] = { ...arr[idx], ...changes };
      mp[eventType] = arr;
      return { ...cur, mob_packages: mp };
    });
    setBkDirty(true);
    setBkMsg(null);
  }
  // Patch one price tier's price on a package.
  function patchTier(eventType: string, idx: number, tierIdx: number, price: number | null) {
    setBk((cur) => {
      if (!cur) return cur;
      const mp: Record<string, Array<Record<string, unknown>>> = { ...cur.mob_packages };
      const arr = (mp[eventType] || []).slice();
      const pkg = { ...arr[idx] };
      const tiers = Array.isArray(pkg.priceTiers) ? (pkg.priceTiers as Array<Record<string, unknown>>).slice() : [];
      tiers[tierIdx] = { ...tiers[tierIdx], price };
      pkg.priceTiers = tiers;
      arr[idx] = pkg;
      mp[eventType] = arr;
      return { ...cur, mob_packages: mp };
    });
    setBkDirty(true);
    setBkMsg(null);
  }

  // Immutably patch one add-on's fields, preserving every other field.
  function patchAddon(idx: number, changes: Record<string, unknown>) {
    setBk((cur) => {
      if (!cur) return cur;
      const arr = cur.mob_addons.slice();
      arr[idx] = { ...arr[idx], ...changes };
      return { ...cur, mob_addons: arr };
    });
    setBkDirty(true);
    setBkMsg(null);
  }

  async function saveBk() {
    if (!user?.id || !bk) return;
    setBkSaving(true);
    setBkMsg(null);
    const r = await setDjBookingSettingsAction({ user_id: user.id, patch: bk });
    setBkSaving(false);
    if (r.success) { setBkDirty(false); setBkMsg({ msg: '✓ Booking settings saved.', ok: true }); }
    else setBkMsg({ msg: '✗ ' + (r.error || 'Could not save.'), ok: false });
  }

  // Look up the email if it's missing or stale (no email passed in initialEmail)
  useEffect(() => {
    if (!user || initialEmail) return;
    setEmailLoading(true);
    getUserEmailAction(user.id).then((r) => {
      if (r.email) {
        setEmailInput(r.email);
      }
      if (r.error) {
        setEmailHint({ msg: 'Lookup error: ' + r.error, isError: true });
      }
    }).finally(() => setEmailLoading(false));
  }, [user, initialEmail]);

  // ── Unsaved-changes tracking ─────────────────────────────────────
  // Snapshot the editable profile fields; dirty when they differ from the
  // baseline captured once the email has finished loading (so the async email
  // fill doesn't register as a change). Booking settings + discounts carry
  // their own dirty flags.
  const dirtySnap = JSON.stringify({
    name, venueName, slug, emailInput, emailVerified, country, state, city, zip,
    address, travelDistance, bio, phone, website, instagram, soundcloud, tiktok,
    facebook, twitch, claimed, profilePrivate, grantTier, grantDate,
  });
  const [dirtyBaseline, setDirtyBaseline] = useState<string | null>(null);
  useEffect(() => {
    if (dirtyBaseline === null && !emailLoading) setDirtyBaseline(dirtySnap);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emailLoading, dirtyBaseline]);
  // Contracts-used is dirty only when the input differs from the loaded value —
  // using the derived comparison (not the raw input in dirtySnap) avoids a false
  // "dirty" the moment the async usage load fills the field.
  const usageDirty = !!usage?.eligible && usageInput.trim() !== String(usage.used);
  // What the main "Save Changes" button actually writes: the profile/comp
  // fields plus contracts-used. (Booking settings + discounts have their own
  // Save buttons, so they don't enable this one.)
  const saveDirty = (dirtyBaseline !== null && dirtyBaseline !== dirtySnap) || usageDirty;
  const anyDirty = saveDirty || bkDirty || discDirty;
  useEffect(() => { onDirtyChange?.(anyDirty); }, [anyDirty, onDirtyChange]);
  // Warn on full page unload (refresh / navigate away / close tab).
  useEffect(() => {
    if (!anyDirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [anyDirty]);

  // Close helper — confirms when there are unsaved changes.
  function requestClose() {
    if (anyDirty && !window.confirm('You have unsaved changes. Leave without saving?')) return;
    onClose();
  }

  if (!user) return null;

  // ── Save ─────────────────────────────────────────────────────────
  async function handleSave() {
    if (!user) return;
    setFeedback({ msg: '', type: '' });
    setSaving(true);

    const cleanSlug = slug.toLowerCase().trim().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');

    // Build the updates object. Only include email if it changed.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const updates: Record<string, any> = {
      name: name.trim() || null,
      venue_name: venueName.trim() || null,
      slug: cleanSlug || null,
      role,
      dj_type: djType || null,
      country: country.trim() || null,
      state: state.trim() || null,
      city: city.trim() || null,
      zip: zip.trim() || null,
      address: address.trim() || null,
      bio: bio.trim() || null,
      phone: phone.trim() || null,
      website: website.trim() || null,
      instagram: instagram.trim() || null,
      soundcloud: soundcloud.trim() || null,
      tiktok: tiktok.trim() || null,
      facebook: facebook.trim() || null,
      twitch: twitch.trim() || null,
      claimed,
      profile_private: profilePrivate,
      email_verified: emailVerified,
    };
    if (travelDistance !== '') {
      updates.travel_distance = travelDistance === 'worldwide' ? 'worldwide' : (parseInt(travelDistance, 10) || null);
    }

    // Only send email if it changed
    const newEmail = emailInput.trim().toLowerCase();
    const origEmail = (initialEmail || '').trim().toLowerCase();
    if (newEmail && newEmail !== origEmail) {
      updates.email = newEmail;
    }

    try {
      const result = await updateUserAction({ user_id: user.id, updates });
      if (!result.success) {
        setFeedback({ msg: '✗ ' + (result.error || 'Save failed'), type: 'err' });
        return;
      }

      // Free access (comp) — applied as part of the save. A date present
      // grants/updates it; a cleared date removes it (only if there was one).
      // A date present grants/updates the access comp; a cleared date removes it
      // (only if there was one). For a subscriber this comp rides ON TOP of their
      // paid plan, so it survives a later cancellation (they keep access through
      // this date). The tier is their current plan (the locked dropdown).
      const trimmedDate = grantDate.trim();
      const hadComp = !!user.comp_expires_at;
      let compRes: { success: boolean; error?: string; expires_at?: string } = { success: true };
      if (trimmedDate) {
        compRes = await grantCompAction({ user_id: user.id, tier: grantTier, expires_at: trimmedDate });
      } else if (hadComp) {
        compRes = await clearCompAction({ user_id: user.id });
      }
      if (!compRes.success) {
        setFeedback({ msg: '✗ Profile saved, but access update failed: ' + (compRes.error || ''), type: 'err' });
        return;
      }

      // updateUserAction returned the row BEFORE the comp was written (comp is a
      // separate query), so merge the new comp fields in — otherwise the parent
      // keeps a stale row and the date appears to "not save" on reopen.
      const savedRow = { ...((result.user || user) as AdminUserRow) };
      if (trimmedDate) {
        savedRow.comp_tier = grantTier;
        savedRow.comp_expires_at = compRes.expires_at || savedRow.comp_expires_at || null;
        savedRow.comp_source = 'admin';
      } else if (hadComp) {
        savedRow.comp_tier = null;
        savedRow.comp_expires_at = null;
        savedRow.comp_source = null;
      }

      // Contracts used this cycle (admin override) — saved as part of the same
      // Save, so there's no separate inline button. Only writes if the number
      // actually changed. A failure here doesn't block the profile save.
      if (usage?.eligible && usageInput.trim() !== String(usage.used)) {
        const n = parseInt(usageInput, 10);
        if (Number.isFinite(n) && n >= 0) {
          const ur = await setContractUsageAction({ user_id: user.id, used: n });
          if (ur.success && ur.usage) {
            setUsage(ur.usage);
            setUsageInput(String(ur.usage.used));
          } else {
            setFeedback({ msg: '✗ Profile saved, but contracts-used update failed: ' + (ur.error || ''), type: 'err' });
            return;
          }
        }
      }

      setFeedback({ msg: '✓ Saved', type: 'ok' });
      // Brief delay so the user sees the success state before modal closes
      setTimeout(() => {
        onSaved(
          savedRow,
          result.email_updated ? (result.email || null) : null
        );
      }, 700);
    } catch (e) {
      setFeedback({ msg: '✗ ' + (e as Error).message, type: 'err' });
    } finally {
      setSaving(false);
    }
  }

  const body = (
      <>
        {!inline && (
          <div className={styles.modalHeader}>
            <div className={styles.modalTitle} style={{ color: 'var(--admin)' }}>Edit Account</div>
            <button onClick={requestClose} className={styles.modalCloseBtn}>×</button>
          </div>
        )}
        <div className={styles.modalSub} style={inline ? { marginTop: 0 } : undefined}>
          {(user.name || user.venue_name || 'Account')} • {(user.role || '').toUpperCase()}
        </div>

        {/* Two-column body: section nav on the left, the open section's fields
            on the right. Replaces the old single long scroll. */}
        <div className={styles.editLayout}>
          {/* ── Section nav ───────────────────────────────────────── */}
          <nav className={styles.editNav} aria-label="Account sections">
            {([
              { id: 'profile' as const, label: 'Profile', icon: 'ti-user' },
              { id: 'contact' as const, label: 'Location & contact', icon: 'ti-map-pin' },
              { id: 'access' as const, label: 'Subscription', icon: 'ti-crown' },
              ...(isDj ? [
                { id: 'billing' as const, label: 'Booking Settings', icon: 'ti-credit-card' },
                { id: 'rates' as const, label: 'Packages & Prices', icon: 'ti-currency-dollar' },
                { id: 'payments' as const, label: 'Payments', icon: 'ti-receipt' },
                { id: 'discounts' as const, label: 'Discounts', icon: 'ti-discount' },
              ] : []),
            ]).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSection(t.id)}
                className={`${styles.editNavItem} ${section === t.id ? styles.editNavItemActive : ''}`}
              >
                {t.label}
              </button>
            ))}
          </nav>

          {/* ── Section pane ──────────────────────────────────────── */}
          <div className={styles.editPane}>

        {section === 'profile' && (
        <>
        {/* Identity */}
        <div className={styles.formSectionLabel}>Identity</div>
        <div className={styles.formGrid}>
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>Name</label>
            <input
              className={styles.formInput}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          {role === 'venue' && (
            <div className={styles.formGroup}>
              <label className={styles.formLabel}>Venue Name</label>
              <input
                className={styles.formInput}
                value={venueName}
                onChange={(e) => setVenueName(e.target.value)}
              />
            </div>
          )}
          <div className={styles.formGroup} style={{ gridColumn: '1/-1' }}>
            <label className={styles.formLabel}>
              Email <span style={{ color: 'var(--muted)', fontWeight: 400 }}>
                (login email — changing this changes how the user signs in)
              </span>
            </label>
            <input
              className={styles.formInput}
              type="email"
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              placeholder={emailLoading ? 'Loading...' : 'No email on file'}
              disabled={emailLoading}
            />
            <p
              className={styles.formHint}
              style={{ color: emailHint.isError ? 'var(--error)' : 'var(--muted)' }}
            >
              {emailHint.msg}
            </p>
          </div>
          {/* Once an account is already verified, don't show the verify
              checkbox — just a read-only confirmation. The override checkbox
              only appears for accounts that still need verifying. */}
          {user?.email_verified === true ? (
            <div className={styles.formGroup} style={{ gridColumn: '1/-1' }}>
              <label className={styles.formLabel} style={{ display: 'flex', alignItems: 'center', gap: '.5rem' }}>
                <span style={{ color: 'var(--neon, #00e0a4)' }}>✓</span>
                <span>Email Verified</span>
              </label>
            </div>
          ) : (
            <div className={styles.formGroup} style={{ gridColumn: '1/-1' }}>
              <label className={styles.formLabel} style={{ display: 'flex', alignItems: 'center', gap: '.6rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={emailVerified}
                  onChange={(e) => setEmailVerified(e.target.checked)}
                  style={{ width: 'auto', margin: 0, cursor: 'pointer' }}
                />
                <span>Email Verified <span style={{ color: 'var(--muted)', fontWeight: 400 }}>(override — admin-confirmed)</span></span>
              </label>
              <p className={styles.formHint} style={{ color: 'var(--muted)' }}>
                Check to mark this account as verified without requiring the user to click an email link.
              </p>
            </div>
          )}
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>Slug</label>
            <input
              className={styles.formInput}
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
            />
            <p className={styles.formHint}>
              globaldjconnect.com/<span>{slugPreview}</span>
            </p>
          </div>
          {/* Role and DJ Type are managed elsewhere and intentionally not
              editable here — they're preserved on save unchanged. */}
        </div>

        {/* Profile QR code — a premium feature, so it only generates for paid
            (subscribed or comped) DJ accounts. The admin can download the PNG to
            print or send. Encodes the permanent profile ID, so it keeps working
            even if the slug changes. */}
        {isDj && (
          isPaidForQr ? (
            <ProfileQrCode slug={slug} djName={name || user.name || ''} profileId={user.id} />
          ) : (
            <div className={styles.formGroup} style={{ marginTop: '.5rem' }}>
              <label className={styles.formLabel}>Profile QR Code</label>
              <p className={styles.formHint} style={{ color: 'var(--muted)', margin: 0 }}>
                Available for subscribed accounts only. This account isn’t on a paid plan, so there’s no QR code to download.
              </p>
            </div>
          )
        )}

        {/* Flags */}
        <div className={styles.formDivider} />
        <div className={styles.formSectionLabel}>Flags</div>
        <div className={styles.flagsRow}>
          <label className={styles.flagLabel}>
            <input
              type="checkbox"
              checked={claimed}
              onChange={(e) => setClaimed(e.target.checked)}
              style={{ accentColor: 'var(--admin)' }}
            />
            <span>Claimed</span>
          </label>
          <label className={styles.flagLabel}>
            <input
              type="checkbox"
              checked={profilePrivate}
              onChange={(e) => setProfilePrivate(e.target.checked)}
              style={{ accentColor: 'var(--admin)' }}
            />
            <span>Profile Private (hidden from directory)</span>
          </label>
        </div>

        {/* Bio */}
        <div className={styles.formDivider} />
        <div className={styles.formSectionLabel}>Bio</div>
        <textarea
          className={styles.formTextarea}
          value={bio}
          onChange={(e) => setBio(e.target.value)}
          style={{ minHeight: '90px' }}
        />

        {/* Banner — upload/replace/remove the DJ's public profile banner.
            Saves immediately through the admin banner route (not the main Save). */}
        <div className={styles.formDivider} />
        <div className={styles.formSectionLabel}>Profile Banner</div>
        <div
          style={{
            width: '100%', aspectRatio: '4 / 1', borderRadius: 8,
            border: '1px solid var(--border, rgba(255,255,255,.18))',
            background: bannerUrl ? `#0b0b12 center/cover no-repeat url(${bannerUrl})` : 'rgba(255,255,255,.03)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            color: 'var(--muted)', fontSize: '.8rem', marginBottom: '.6rem', overflow: 'hidden',
          }}
        >
          {!bannerUrl && 'No banner set'}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '.6rem', flexWrap: 'wrap' }}>
          <label
            className={`${styles.btn} ${styles.btnAdmin}`}
            style={{ cursor: bannerBusy ? 'wait' : 'pointer', opacity: bannerBusy ? 0.6 : 1 }}
          >
            {bannerBusy ? 'Uploading…' : bannerUrl ? 'Replace banner' : 'Upload banner'}
            <input
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              disabled={bannerBusy}
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) uploadBanner(f); }}
            />
          </label>
          {bannerUrl && (
            <button
              type="button"
              onClick={removeBanner}
              disabled={bannerBusy}
              className={`${styles.btn} ${styles.btnOutline}`}
            >
              Remove
            </button>
          )}
          {bannerMsg && (
            <span className={styles.formHint} style={{ margin: 0, color: bannerMsg.ok ? 'var(--neon,#00e0a4)' : '#ff6b6b' }}>
              {bannerMsg.msg}
            </span>
          )}
        </div>
        <p className={styles.formHint} style={{ color: 'var(--muted)' }}>
          Recommended 1600 × 400px, max 5 MB. The DJ can fine-tune the crop in their own banner editor.
        </p>

        {/* Set password — admin reset. No email link; the new password works
            right away. Saves on its own, not the main Save. */}
        <div className={styles.formDivider} />
        <div className={styles.formSectionLabel}>Set Password</div>
        <div className={styles.formGroup}>
          <label className={styles.formLabel}>New password</label>
          <div style={{ display: 'flex', gap: '.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              className={styles.formInput}
              type="text"
              value={newPassword}
              onChange={(e) => { setNewPassword(e.target.value); setPwMsg(null); }}
              placeholder="At least 8 characters"
              autoComplete="new-password"
              style={{ maxWidth: 260 }}
            />
            <button
              type="button"
              onClick={savePassword}
              disabled={pwSaving || newPassword.trim().length < 8}
              className={`${styles.btn} ${styles.btnAdmin}`}
              style={(pwSaving || newPassword.trim().length < 8) ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
            >
              {pwSaving ? 'Saving…' : 'Update password'}
            </button>
          </div>
          {pwMsg && (
            <p className={styles.formHint} style={{ color: pwMsg.ok ? 'var(--neon,#00e0a4)' : '#ff6b6b' }}>
              {pwMsg.msg}
            </p>
          )}
          <p className={styles.formHint} style={{ color: 'var(--muted)' }}>
            Sets the login password directly. Share it with the user over a secure channel.
          </p>
        </div>
        </>
        )}

        {section === 'contact' && (
        <>
        {/* Location */}
        <div className={styles.formSectionLabel}>Location</div>
        <div className={styles.formGrid}>
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>Country</label>
            <select className={styles.formSelect} value={country} onChange={(e) => setCountry(e.target.value)}>
              {withCurrent(COUNTRIES, country).map((o) => (
                <option key={o.val} value={o.val}>{o.label}</option>
              ))}
            </select>
          </div>
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>State / Province</label>
            <select className={styles.formSelect} value={state} onChange={(e) => setState(e.target.value)}>
              {withCurrent(US_STATES, state).map((o) => (
                <option key={o.val} value={o.val}>{o.label}</option>
              ))}
            </select>
          </div>
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>City</label>
            <input className={styles.formInput} value={city} onChange={(e) => setCity(e.target.value)} />
          </div>
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>Zip</label>
            <input className={styles.formInput} value={zip} onChange={(e) => setZip(e.target.value)} />
          </div>
          {role === 'venue' && (
            <div className={styles.formGroup}>
              <label className={styles.formLabel}>Street Address</label>
              <input className={styles.formInput} value={address} onChange={(e) => setAddress(e.target.value)} />
            </div>
          )}
          {role === 'dj' && (
            <div className={styles.formGroup}>
              <label className={styles.formLabel}>Travel Distance (mi)</label>
              <select
                className={styles.formSelect}
                value={travelDistance}
                onChange={(e) => setTravelDistance(e.target.value)}
              >
                {withCurrent(TRAVEL_DISTANCES, travelDistance).map((o) => (
                  <option key={o.val} value={o.val}>{o.label}</option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Contact */}
        <div className={styles.formDivider} />
        <div className={styles.formSectionLabel}>Contact</div>
        <div className={styles.formGrid}>
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>Phone</label>
            <input className={styles.formInput} value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>Website</label>
            <input className={styles.formInput} value={website} onChange={(e) => setWebsite(e.target.value)} />
          </div>
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>Instagram</label>
            <input className={styles.formInput} value={instagram} onChange={(e) => setInstagram(e.target.value)} />
          </div>
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>SoundCloud</label>
            <input className={styles.formInput} value={soundcloud} onChange={(e) => setSoundcloud(e.target.value)} />
          </div>
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>TikTok</label>
            <input className={styles.formInput} value={tiktok} onChange={(e) => setTiktok(e.target.value)} />
          </div>
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>Facebook</label>
            <input className={styles.formInput} value={facebook} onChange={(e) => setFacebook(e.target.value)} />
          </div>
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>Twitch</label>
            <input className={styles.formInput} value={twitch} onChange={(e) => setTwitch(e.target.value)} />
          </div>
        </div>
        </>
        )}

        {section === 'access' && (
        <>
        {/* Subscription & access — shows what they're on + lets the admin grant
            free access or push the access date. The comp is part of the save. */}
        <div className={styles.formSectionLabel}>Subscription &amp; Access</div>
        {/* Current status line: paid subscription (with renewal date) or none. */}
        <p className={styles.formHint} style={{ marginTop: '-.25rem', marginBottom: '.15rem' }}>
          {user.sub_tier && (user.sub_status === 'active' || user.sub_status === 'grace') ? (
            <>Paid plan: <b>{planLabel(user.sub_tier)}</b> · {statusLabel(user.sub_status)}
              {user.sub_period_end
                ? ` · ${user.sub_status === 'active' ? 'renews' : 'retry by'} ${new Date(user.sub_period_end).toLocaleDateString()}`
                : ''}</>
          ) : (
            <>No active paid subscription.</>
          )}
        </p>
        {/* Complimentary (admin-granted) access, if any. */}
        {user.comp_tier && user.comp_expires_at && new Date(user.comp_expires_at).getTime() > Date.now() ? (
          <p className={styles.formHint} style={{ marginTop: 0, marginBottom: '.15rem', color: 'var(--neon, #00e0a4)' }}>
            Free access: <b>{planLabel(user.comp_tier)}</b> through {new Date(user.comp_expires_at).toLocaleDateString()}.
          </p>
        ) : null}
        <p className={styles.formHint} style={{ marginBottom: '.6rem' }}>
          {isSubscribed
            ? 'Plan is set by their paid subscription and locked here. You can still set an "Access until" date — that guarantees access at their plan through that date, so it survives a cancellation (they stay covered until then).'
            : 'Give this user access at a plan, or move the date ahead to extend it. This is separate from any paid subscription — effective access is always the higher of the two. Clear the date to remove access.'}
        </p>
        <div className={styles.formGrid}>
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>Access plan</label>
            <select
              className={styles.formSelect}
              value={grantTier}
              onChange={(e) => setGrantTier(parseInt(e.target.value, 10))}
              disabled={isSubscribed}
              style={isSubscribed ? { opacity: 0.55, cursor: 'not-allowed' } : undefined}
            >
              <option value={1}>Starter</option>
              <option value={2}>Pro</option>
              <option value={3}>Premium Pro</option>
              <option value={4}>Enterprise</option>
            </select>
          </div>
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>Access until</label>
            <input
              className={styles.formInput}
              type="date"
              value={grantDate}
              onChange={(e) => setGrantDate(e.target.value)}
            />
            <p className={styles.formHint}>
              Set a future date to grant/extend access through it. Clear the date to remove the grant. Applied on Save.
            </p>
          </div>
        </div>

        {/* Cancel subscription — only for an active paid Stripe subscription.
            Cancels at the end of the current period (keeps access until then). */}
        {isSubscribed && (() => {
          const cancelScheduled = (user as unknown as { cancel_at_period_end?: boolean }).cancel_at_period_end === true;
          return (
          <div style={{ marginTop: '.9rem' }}>
            <button
              type="button"
              onClick={cancelSubscription}
              disabled={cancelBusy || cancelScheduled}
              className={`${styles.btn} ${styles.btnOutline}`}
              style={{ borderColor: '#ff8b8b', color: '#ff8b8b', opacity: (cancelBusy || cancelScheduled) ? 0.6 : 1 }}
            >
              {cancelScheduled ? 'Cancellation scheduled' : cancelBusy ? 'Canceling…' : 'Cancel subscription'}
            </button>
            {cancelMsg && (
              <p className={styles.formHint} style={{ color: cancelMsg.ok ? 'var(--neon,#00e0a4)' : '#ff6b6b' }}>{cancelMsg.msg}</p>
            )}
            <p className={styles.formHint} style={{ color: 'var(--muted)' }}>
              Cancels the paid plan at the end of the current billing period. They keep access until then; no further charges.
            </p>
          </div>
          );
        })()}

        {/* Contracts used this cycle — only for DJs with a live allowance
            (subscribed, comp, or promo). Admin edits the USED count; the ALLOWED
            number is the plan's and isn't editable here. */}
        {usage?.eligible && (
          <>
            <div className={styles.formDivider} />
            <div className={styles.formSectionLabel}>Contracts This Cycle</div>
            <p className={styles.formHint} style={{ marginTop: '-.25rem', marginBottom: '.6rem' }}>
              Currently <b>{usage.used}</b> of <b>{usage.quota}</b> signed contracts used
              {usage.cycleEnd ? ` this cycle (resets ${new Date(usage.cycleEnd).toLocaleDateString()})` : ' this cycle'}.
              Change the number USED below — the allowance ({usage.quota}) comes from their plan. Doesn’t affect any contract. Saved with <b>Save Changes</b> below.
            </p>
            <div className={styles.formGrid}>
              <div className={styles.formGroup}>
                <label className={styles.formLabel}>Contracts used</label>
                <div style={{ display: 'flex', gap: '.5rem', alignItems: 'center' }}>
                  <input
                    className={styles.formInput}
                    type="number"
                    min={0}
                    max={usage.quota}
                    step={1}
                    value={usageInput}
                    onChange={(e) => { setUsageInput(e.target.value); setUsageMsg(null); }}
                    style={{ width: 110 }}
                  />
                  <span className={styles.formHint} style={{ margin: 0 }}>of {usage.quota} allowed</span>
                </div>
                {usageMsg && (
                  <p className={styles.formHint} style={{ color: usageMsg.ok ? 'var(--neon,#00e0a4)' : '#ff6b6b' }}>
                    {usageMsg.msg}
                  </p>
                )}
              </div>
            </div>
          </>
        )}
        </>
        )}

        {/* Booking Settings (DJs only) — mirrors the DJ Settings tab:
            booking window, max per day, deposit, contract, tax, partial fill.
            Rates/equipment live on the Packages & Prices tab. */}
        {isDj && section === 'billing' && (
          <>
            <div className={styles.formSectionLabel}>Booking Settings</div>
            {bkLoading ? (
              <p className={styles.formHint} style={{ color: 'var(--muted)' }}>Loading booking settings…</p>
            ) : !bk ? (
              <p className={styles.formHint} style={{ color: 'var(--muted)' }}>Couldn’t load booking settings.</p>
            ) : (() => {
              // DJ-style rows: title + hint on the left, control on the right,
              // each on its own full-width line with a bottom divider.
              const rowStyle: React.CSSProperties = {
                display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between',
                gap: '1.25rem', padding: '.95rem 0', borderBottom: '1px solid var(--border, rgba(255,255,255,.1))',
              };
              const titleStyle: React.CSSProperties = { fontSize: '.92rem', fontWeight: 600, color: 'var(--white,#fff)' };
              const hintStyle: React.CSSProperties = { fontSize: '.76rem', color: 'var(--muted,#8a8aa0)', marginTop: 3, lineHeight: 1.4 };
              const ctrlWrap: React.CSSProperties = { flexShrink: 0, display: 'flex', alignItems: 'center', gap: 6 };
              const numInput: React.CSSProperties = { width: 120 };
              // Switch toggle (pill), matching the DJ's settings switches.
              const Toggle = ({ on, onToggle }: { on: boolean; onToggle: (v: boolean) => void }) => (
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  onClick={() => onToggle(!on)}
                  style={{
                    position: 'relative', width: 46, height: 26, borderRadius: 999, border: 'none',
                    cursor: 'pointer', flexShrink: 0, padding: 0,
                    background: on ? 'var(--admin)' : 'rgba(255,255,255,.18)', transition: 'background .15s ease',
                  }}
                >
                  <span style={{ position: 'absolute', top: 3, left: on ? 23 : 3, width: 20, height: 20, borderRadius: '50%', background: '#fff', transition: 'left .15s ease', boxShadow: '0 1px 2px rgba(0,0,0,.35)' }} />
                </button>
              );
              // Options matching the DJ's own dropdowns. withCur keeps a stored
              // value that isn't in the preset list from being lost.
              const selStyle: React.CSSProperties = { width: 150 };
              const withCur = (opts: { v: number; l: string }[], cur: number | null) =>
                (cur != null && !opts.some((o) => o.v === cur)) ? [...opts, { v: cur, l: String(cur) }] : opts;
              const windowOpts = [
                { v: 3, l: '3 Months' }, { v: 6, l: '6 Months' }, { v: 12, l: '1 Year' },
                { v: 24, l: '2 Years' }, { v: 36, l: '3 Years' }, { v: 48, l: '4 Years' }, { v: 60, l: '5 Years' },
              ];
              const perDayOpts = Array.from({ length: 20 }, (_, i) => ({ v: i + 1, l: String(i + 1) }));
              const depositOpts = [{ v: 0, l: 'No deposit' }, ...[5,10,15,20,25,30,35,40,45,50,55,60,65,70,75,80,85,90,95].map((p) => ({ v: p, l: `${p}%` }))];
              return (
              <div>
                <div style={rowStyle}>
                  <div><div style={titleStyle}>Booking enabled</div><div style={hintStyle}>Turn the public booking flow on or off.</div></div>
                  <div style={ctrlWrap}><Toggle on={bk.booking_enabled} onToggle={(v) => patchBk({ booking_enabled: v })} /></div>
                </div>
                <div style={rowStyle}>
                  <div><div style={titleStyle}>How far in advance can someone book?</div><div style={hintStyle}>How far out hosts can pick a date.</div></div>
                  <div style={ctrlWrap}>
                    <select className={styles.formSelect} style={selStyle} value={bk.window_months ?? 12} onChange={(e) => patchBk({ window_months: Number(e.target.value) })}>
                      {withCur(windowOpts, bk.window_months).map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
                    </select>
                  </div>
                </div>
                <div style={rowStyle}>
                  <div><div style={titleStyle}>Max number of bookings per day</div><div style={hintStyle}>Once the number is reached, the day is marked booked.</div></div>
                  <div style={ctrlWrap}>
                    <select className={styles.formSelect} style={selStyle} value={bk.bookings_per_day ?? 1} onChange={(e) => patchBk({ bookings_per_day: Number(e.target.value) })}>
                      {withCur(perDayOpts, bk.bookings_per_day).map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
                    </select>
                  </div>
                </div>
                <div style={rowStyle}>
                  <div><div style={titleStyle}>Require deposit?</div><div style={hintStyle}>Percentage of total booking price.</div></div>
                  <div style={ctrlWrap}>
                    <select className={styles.formSelect} style={selStyle} value={bk.deposit_pct ?? 0} onChange={(e) => patchBk({ deposit_pct: Number(e.target.value) })}>
                      {withCur(depositOpts, bk.deposit_pct).map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
                    </select>
                  </div>
                </div>
                <div style={rowStyle}>
                  <div><div style={titleStyle}>Require a signed contract for each booking?</div><div style={hintStyle}>When on, you plan to send a contract for every booking before the event.</div></div>
                  <div style={ctrlWrap}><Toggle on={bk.require_contract} onToggle={(v) => patchBk({ require_contract: v })} /></div>
                </div>
                <div style={rowStyle}>
                  <div><div style={titleStyle}>Charge sales tax?</div><div style={hintStyle}>The DJ is responsible for charging and remitting it where it applies.</div></div>
                  <div style={ctrlWrap}><Toggle on={bk.tax_enabled} onToggle={(v) => patchBk({ tax_enabled: v })} /></div>
                </div>
                {bk.tax_enabled && (
                  <div style={rowStyle}>
                    <div><div style={titleStyle}>Tax rate (%)</div><div style={hintStyle}>The rate applied to taxable bookings.</div></div>
                    <div style={ctrlWrap}><input className={styles.formInput} type="number" min={0} step="0.001" style={numInput} value={bk.tax_pct ?? ''} onChange={(e) => patchBk({ tax_pct: e.target.value === '' ? null : Number(e.target.value) })} /><span style={{ color: 'var(--muted)' }}>%</span></div>
                  </div>
                )}
                <div style={rowStyle}>
                  <div><div style={titleStyle}>Show how full each day is on the calendar</div><div style={hintStyle}>Each day fills in proportionally to how many slots are taken, instead of only open or closed.</div></div>
                  <div style={ctrlWrap}><Toggle on={bk.partial_fill} onToggle={(v) => patchBk({ partial_fill: v })} /></div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '.8rem', marginTop: '1rem' }}>
                  <button type="button" onClick={saveBk} disabled={!bkDirty || bkSaving} className={`${styles.btn} ${styles.btnAdmin}`} style={(!bkDirty || bkSaving) ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}>
                    {bkSaving ? 'Saving…' : 'Save Booking Settings'}
                  </button>
                  {bkMsg && (
                    <span className={styles.formHint} style={{ margin: 0, color: bkMsg.ok ? 'var(--neon,#00e0a4)' : '#ff6b6b' }}>{bkMsg.msg}</span>
                  )}
                </div>
              </div>
              );
            })()}
          </>
        )}

        {/* Packages & Prices (DJs only) — rates + equipment (club) or packages
            summary (mobile). Shares the same Save as Booking Settings. */}
        {isDj && section === 'rates' && (
          <>
            <div className={styles.formSectionLabel}>Packages &amp; Prices</div>
            {bkLoading ? (
              <p className={styles.formHint} style={{ color: 'var(--muted)' }}>Loading…</p>
            ) : !bk ? (
              <p className={styles.formHint} style={{ color: 'var(--muted)' }}>Couldn’t load.</p>
            ) : bk.dj_type === 'mobile' ? (
              (() => {
                // General first, then every pulled-out event type that has its
                // own packages — so the admin sees all event types, not just General.
                const keys = Object.keys(bk.mob_packages).filter((k) => (bk.mob_packages[k] || []).length > 0);
                const types = keys.includes('general') ? ['general', ...keys.filter((k) => k !== 'general')] : keys;
                const typeLabel = (k: string) => (bk.event_type_labels?.[k]) || (k.charAt(0).toUpperCase() + k.slice(1));
                if (types.length === 0) {
                  return (
                    <p className={styles.formHint} style={{ color: 'var(--muted)', marginTop: '.25rem' }}>
                      This DJ hasn’t set up any packages yet. They build packages (with photos and details) on their own Packages &amp; Prices tab.
                    </p>
                  );
                }
                return (
                  <>
                    {types.map((et) => (
                      <div key={et} style={{ marginBottom: '1rem' }}>
                        <div className={styles.formSectionLabel}>{typeLabel(et)}</div>
                        {(bk.mob_packages[et] || []).map((pkg, i) => {
                          const tiers = Array.isArray(pkg.priceTiers) ? (pkg.priceTiers as Array<Record<string, unknown>>) : null;
                          const reqAll = pkg.reqAll === true;
                          return (
                            <div key={i} style={{ border: '1px solid var(--border, rgba(255,255,255,.14))', borderRadius: 10, padding: '.85rem', marginBottom: '.6rem' }}>
                              <div className={styles.formGroup}>
                                <label className={styles.formLabel}>Package name</label>
                                <input className={styles.formInput} value={String(pkg.title ?? '')} onChange={(e) => patchPackage(et, i, { title: e.target.value })} />
                              </div>
                              <div className={styles.formGroup}>
                                <label className={styles.formLabel}>Details / description</label>
                                <RichTextEditor
                                  value={String(pkg.details ?? '')}
                                  onChange={(html) => patchPackage(et, i, { details: html })}
                                  placeholder="What the package includes…"
                                />
                              </div>
                              {/* Photos — main photo + up to 3 extras. */}
                              <div className={styles.formGroup}>
                                <label className={styles.formLabel}>Photos</label>
                                {(() => {
                                  const extras = Array.isArray(pkg.photos) ? (pkg.photos as string[]) : [];
                                  const setExtra = (idx: number, v: string | null) => {
                                    const next = extras.slice();
                                    if (v == null) next.splice(idx, 1); else next[idx] = v;
                                    patchPackage(et, i, { photos: next });
                                  };
                                  const addExtra = (v: string | null) => { if (v) patchPackage(et, i, { photos: [...extras, v] }); };
                                  return (
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem', alignItems: 'flex-start' }}>
                                      <PhotoEdit userId={user.id} url={(pkg.photo as string) || null} onChange={(v) => patchPackage(et, i, { photo: v })} />
                                      {extras.map((ph, pi) => (
                                        <PhotoEdit key={pi} userId={user.id} url={ph} onChange={(v) => setExtra(pi, v)} />
                                      ))}
                                      {extras.length < 3 && (
                                        <PhotoEdit userId={user.id} url={null} onChange={addExtra} />
                                      )}
                                    </div>
                                  );
                                })()}
                                <p className={styles.formHint} style={{ color: 'var(--muted)' }}>First is the main photo shown on the card. Recommended square.</p>
                              </div>
                              <label className={styles.flagLabel} style={{ margin: '.5rem 0' }}>
                                <input type="checkbox" checked={reqAll} onChange={(e) => patchPackage(et, i, { reqAll: e.target.checked })} style={{ accentColor: 'var(--admin)' }} />
                                <span>Price on request (no auto-quote)</span>
                              </label>
                              {!reqAll && (
                                <div className={styles.formGrid}>
                                  {tiers && tiers.length > 0 ? (
                                    tiers.map((t, ti) => (
                                      <div className={styles.formGroup} key={ti}>
                                        <label className={styles.formLabel}>{String(t.hours ?? '')}hr price</label>
                                        <input className={styles.formInput} type="number" min={0} value={t.price == null ? '' : String(t.price)} onChange={(e) => patchTier(et, i, ti, e.target.value === '' ? null : Number(e.target.value))} />
                                      </div>
                                    ))
                                  ) : (
                                    (['price4', 'price5', 'price6'] as const).map((k, ki) => (
                                      <div className={styles.formGroup} key={k}>
                                        <label className={styles.formLabel}>{4 + ki}hr price</label>
                                        <input className={styles.formInput} type="number" min={0} value={pkg[k] == null ? '' : String(pkg[k])} onChange={(e) => patchPackage(et, i, { [k]: e.target.value === '' ? null : Number(e.target.value) })} />
                                      </div>
                                    ))
                                  )}
                                  <div className={styles.formGroup}>
                                    <label className={styles.formLabel}>Overtime (per hr)</label>
                                    <input className={styles.formInput} type="number" min={0} value={pkg.overtime == null ? '' : String(pkg.overtime)} onChange={(e) => patchPackage(et, i, { overtime: e.target.value === '' ? null : Number(e.target.value) })} />
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ))}
                    <p className={styles.formHint} style={{ color: 'var(--muted)' }}>
                      Editing package names, descriptions and prices here. Photos and cocktail-hour settings are the DJ’s on their own tab.
                    </p>

                    {/* Add-ons — optional extras a host can add to any package. */}
                    {bk.mob_addons.length > 0 && (
                      <>
                        <div className={styles.formDivider} />
                        <div className={styles.formSectionLabel}>Add-ons</div>
                        {bk.mob_addons.map((a, ai) => (
                          <div key={ai} style={{ border: '1px solid var(--border, rgba(255,255,255,.14))', borderRadius: 10, padding: '.85rem', marginBottom: '.6rem' }}>
                            <div className={styles.formGrid}>
                              <div className={styles.formGroup}>
                                <label className={styles.formLabel}>Add-on name</label>
                                <input className={styles.formInput} value={String(a.title ?? '')} onChange={(e) => patchAddon(ai, { title: e.target.value })} />
                              </div>
                              <div className={styles.formGroup}>
                                <label className={styles.formLabel}>Price</label>
                                <input className={styles.formInput} type="number" min={0} value={a.price == null ? '' : String(a.price)} onChange={(e) => patchAddon(ai, { price: e.target.value === '' ? null : Number(e.target.value) })} />
                              </div>
                            </div>
                            <div className={styles.formGroup}>
                              <label className={styles.formLabel}>Details / description</label>
                              <RichTextEditor value={String(a.details ?? '')} onChange={(html) => patchAddon(ai, { details: html })} placeholder="What this add-on includes…" />
                            </div>
                            <div className={styles.formGroup}>
                              <label className={styles.formLabel}>Photo</label>
                              <PhotoEdit userId={user.id} url={(a.photo as string) || null} onChange={(v) => patchAddon(ai, { photo: v })} />
                            </div>
                            <label className={styles.flagLabel} style={{ marginTop: '.4rem' }}>
                              <input type="checkbox" checked={a.active === true} onChange={(e) => patchAddon(ai, { active: e.target.checked })} style={{ accentColor: 'var(--admin)' }} />
                              <span>Active (offered to hosts at booking)</span>
                            </label>
                          </div>
                        ))}
                      </>
                    )}

                    <div style={{ display: 'flex', alignItems: 'center', gap: '.8rem', marginTop: '.6rem' }}>
                      <button type="button" onClick={saveBk} disabled={!bkDirty || bkSaving} className={`${styles.btn} ${styles.btnAdmin}`} style={(!bkDirty || bkSaving) ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}>
                        {bkSaving ? 'Saving…' : 'Save Packages & Prices'}
                      </button>
                      {bkMsg && (
                        <span className={styles.formHint} style={{ margin: 0, color: bkMsg.ok ? 'var(--neon,#00e0a4)' : '#ff6b6b' }}>{bkMsg.msg}</span>
                      )}
                    </div>
                  </>
                );
              })()
            ) : (
              <>
                <div className={styles.formSectionLabel}>Rates</div>
                <div className={styles.formGrid}>
                  <div className={styles.formGroup}>
                    <label className={styles.formLabel}>Rate type</label>
                    <select className={styles.formSelect} value={bk.global_rate_type} onChange={(e) => patchBk({ global_rate_type: e.target.value })}>
                      <option value="flat">Flat</option>
                      <option value="hourly">Hourly</option>
                      <option value="offers">Open to offers</option>
                    </select>
                  </div>
                </div>
                {bk.global_rate_type === 'hourly' ? (
                  <div className={styles.formGrid}>
                    <div className={styles.formGroup}>
                      <label className={styles.formLabel}>Hourly · full system</label>
                      <input className={styles.formInput} type="number" min={0} value={bk.rate_hourly_with_system ?? ''} onChange={(e) => patchBk({ rate_hourly_with_system: e.target.value === '' ? null : Number(e.target.value) })} />
                    </div>
                    <div className={styles.formGroup}>
                      <label className={styles.formLabel}>Hourly · decks only</label>
                      <input className={styles.formInput} type="number" min={0} value={bk.rate_hourly_with_decks ?? ''} onChange={(e) => patchBk({ rate_hourly_with_decks: e.target.value === '' ? null : Number(e.target.value) })} />
                    </div>
                    <div className={styles.formGroup}>
                      <label className={styles.formLabel}>Hourly · no equipment</label>
                      <input className={styles.formInput} type="number" min={0} value={bk.rate_hourly_no_equip ?? ''} onChange={(e) => patchBk({ rate_hourly_no_equip: e.target.value === '' ? null : Number(e.target.value) })} />
                    </div>
                  </div>
                ) : bk.global_rate_type !== 'offers' ? (
                  <div className={styles.formGrid}>
                    <div className={styles.formGroup}>
                      <label className={styles.formLabel}>Rate · full system</label>
                      <input className={styles.formInput} type="number" min={0} value={bk.rate_with_system ?? ''} onChange={(e) => patchBk({ rate_with_system: e.target.value === '' ? null : Number(e.target.value) })} />
                    </div>
                    <div className={styles.formGroup}>
                      <label className={styles.formLabel}>Rate · decks only</label>
                      <input className={styles.formInput} type="number" min={0} value={bk.rate_with_decks ?? ''} onChange={(e) => patchBk({ rate_with_decks: e.target.value === '' ? null : Number(e.target.value) })} />
                    </div>
                    <div className={styles.formGroup}>
                      <label className={styles.formLabel}>Rate · no equipment</label>
                      <input className={styles.formInput} type="number" min={0} value={bk.rate_no_equip ?? ''} onChange={(e) => patchBk({ rate_no_equip: e.target.value === '' ? null : Number(e.target.value) })} />
                    </div>
                  </div>
                ) : null}

                <div className={styles.formDivider} />
                <div className={styles.formSectionLabel}>Equipment</div>
                <div className={styles.formGrid}>
                  <div className={styles.formGroup}>
                    <label className={styles.formLabel}>What the DJ provides</label>
                    <select className={styles.formSelect} value={bk.equip} onChange={(e) => patchBk({ equip: e.target.value as DjBookingSettingsData['equip'] })}>
                      <option value="">—</option>
                      <option value="full">Provides full system</option>
                      <option value="decks">Provides decks only</option>
                      <option value="none">Needs venue equipment</option>
                    </select>
                  </div>
                </div>
                <div className={styles.flagsRow} style={{ marginTop: '.4rem' }}>
                  <label className={styles.flagLabel}>
                    <input type="checkbox" checked={bk.rider_enabled} onChange={(e) => patchBk({ rider_enabled: e.target.checked })} style={{ accentColor: 'var(--admin)' }} />
                    <span>Rider step</span>
                  </label>
                  <label className={styles.flagLabel}>
                    <input type="checkbox" checked={bk.guestlist_enabled} onChange={(e) => patchBk({ guestlist_enabled: e.target.checked })} style={{ accentColor: 'var(--admin)' }} />
                    <span>Guest list step</span>
                  </label>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '.8rem', marginTop: '.6rem' }}>
                  <button type="button" onClick={saveBk} disabled={!bkDirty || bkSaving} className={`${styles.btn} ${styles.btnAdmin}`} style={(!bkDirty || bkSaving) ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}>
                    {bkSaving ? 'Saving…' : 'Save Packages & Prices'}
                  </button>
                  {bkMsg && (
                    <span className={styles.formHint} style={{ margin: 0, color: bkMsg.ok ? 'var(--neon,#00e0a4)' : '#ff6b6b' }}>{bkMsg.msg}</span>
                  )}
                </div>
              </>
            )}
          </>
        )}

        {/* Payment methods accepted (DJs only, read-only). */}
        {isDj && section === 'payments' && (
          <>
            <div className={styles.formSectionLabel}>Payment Methods Accepted</div>
            {!discLoaded ? (
              <p className={styles.formHint} style={{ color: 'var(--muted)' }}>Loading…</p>
            ) : (() => {
              const enabled = payMethods.filter((m) => m && m.enabled && m.type !== 'card');
              const chips: { key: string; label: string; sub: string }[] = [];
              if (cardReady) chips.push({ key: 'card', label: 'Credit / Debit Card', sub: 'via Stripe' });
              for (const m of enabled) {
                chips.push({
                  key: m.id || m.type,
                  label: METHOD_TYPES[m.type]?.label || m.type,
                  sub: displayHandle(m),
                });
              }
              if (chips.length === 0) {
                return <p className={styles.formHint} style={{ color: 'var(--muted)' }}>This DJ hasn’t enabled any payment methods.</p>;
              }
              return (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem', marginTop: '.25rem' }}>
                  {chips.map((c) => (
                    <span
                      key={c.key}
                      style={{
                        display: 'inline-flex', flexDirection: 'column', gap: 1,
                        padding: '.4rem .7rem', borderRadius: 8,
                        border: '1px solid var(--border, rgba(255,255,255,.18))',
                        background: 'rgba(255,255,255,.03)',
                      }}
                    >
                      <span style={{ fontSize: '.82rem', fontWeight: 700, color: 'var(--white,#fff)' }}>{c.label}</span>
                      {c.sub && <span style={{ fontSize: '.72rem', color: 'var(--muted,#8a8aa0)' }}>{c.sub}</span>}
                    </span>
                  ))}
                </div>
              );
            })()}
          </>
        )}

        {/* Booking discounts (DJs only, editable). */}
        {isDj && section === 'discounts' && (
          <>
            <div className={styles.formSectionLabel}>Booking Discounts</div>
            {!discLoaded ? (
              <p className={styles.formHint} style={{ color: 'var(--muted)' }}>Loading…</p>
            ) : (
              <>
                <DiscountsSection
                  promoCodes={promoCodes}
                  sale={sale}
                  saleHistory={saleHistory}
                  exclusions={exclusions}
                  currencySymbol={currencySymbol(rateCurrency)}
                  djId={user.id}
                  embedded
                  onChange={onDiscountChange}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: '.8rem', marginTop: '.6rem' }}>
                  <button
                    type="button"
                    onClick={saveDiscounts}
                    disabled={!discDirty || discSaving}
                    className={`${styles.btn} ${styles.btnAdmin}`}
                    style={(!discDirty || discSaving) ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
                  >
                    {discSaving ? 'Saving…' : 'Save Discounts'}
                  </button>
                  {discMsg && (
                    <span className={styles.formHint} style={{ margin: 0, color: discMsg.ok ? 'var(--neon,#00e0a4)' : '#ff6b6b' }}>
                      {discMsg.msg}
                    </span>
                  )}
                </div>
              </>
            )}
          </>
        )}

          </div>{/* end editPane */}
        </div>{/* end editLayout */}

        {/* Save bar — only on the sections this bar actually writes (Profile,
            Location & contact, Subscription). Booking Settings, Packages &
            Prices and Discounts each have their own Save button, and Payments is
            read-only, so the page-level bar is hidden there to avoid two saves
            on one screen. */}
        {(section === 'profile' || section === 'contact' || section === 'access') && (
        <div className={styles.editSaveBar}>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || !saveDirty}
            className={`${styles.btn} ${styles.btnAdmin}`}
            style={{ flex: 1, justifyContent: 'center', ...((saving || !saveDirty) ? { opacity: 0.5, cursor: 'not-allowed' } : {}) }}
          >
            {saving ? 'Saving…' : saveDirty ? 'Save Changes' : 'No changes'}
          </button>
          <button
            type="button"
            onClick={requestClose}
            className={`${styles.btn} ${styles.btnOutline}`}
          >
            Cancel
          </button>
          {feedback.msg && (
            <span className={`${styles.formFb} ${feedback.type === 'ok' ? styles.formFbOk : styles.formFbErr}`}>
              {feedback.msg}
            </span>
          )}
        </div>
        )}

        {/* Reactivate — only for a self-deleted account. Sits at the very
            bottom of the editor so it's distinct from Disable/Enable. */}
        {showReactivate && onReactivate && (
          <div style={{ marginTop: '1rem', paddingTop: '1rem', borderTop: '1px solid var(--border)' }}>
            <p style={{ margin: '0 0 .6rem', fontSize: '.78rem', color: '#ff8b8b', lineHeight: 1.5 }}>
              This user deleted their account. Reactivating lifts the ban, clears the deletion, and brings their profile back online.
            </p>
            <button
              type="button"
              onClick={onReactivate}
              className={`${styles.btn} ${styles.btnOutline}`}
              style={{ borderColor: 'var(--neon, #00e0a4)', color: 'var(--neon, #00e0a4)' }}
            >
              Reactivate account
            </button>
          </div>
        )}
      </>
  );

  // Inline mode (embedded in an expanded account row) — no backdrop.
  if (inline) {
    return <div className={styles.editInline}>{body}</div>;
  }
  return (
    <div className={styles.modalBackdrop} onClick={requestClose}>
      <div className={styles.editModalBox} onClick={(e) => e.stopPropagation()}>
        {body}
      </div>
    </div>
  );
}

// A small image slot: shows the current photo (or an "add" placeholder) with
// Replace / Remove. Uploads via the admin image route and reports the new URL.
function PhotoEdit({ userId, url, onChange, size = 76 }: { userId: string; url: string | null; onChange: (url: string | null) => void; size?: number }) {
  const [busy, setBusy] = useState(false);
  async function upload(file: File) {
    if (!file.type.startsWith('image/')) return;
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('user_id', userId);
      fd.append('file', file);
      const res = await fetch('/api/admin/upload-image', { method: 'POST', body: fd });
      const j = await res.json();
      if (res.ok && j.url) onChange(j.url);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div style={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
      <label
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: size, height: size, borderRadius: 8, cursor: busy ? 'wait' : 'pointer',
          border: '1px solid var(--border, rgba(255,255,255,.18))', overflow: 'hidden',
          background: url ? `#0b0b12 center/cover no-repeat url(${url})` : 'rgba(255,255,255,.03)',
          color: 'var(--muted)', fontSize: '.7rem', textAlign: 'center',
        }}
        title={url ? 'Replace photo' : 'Add photo'}
      >
        {!url && (busy ? '…' : '+ Photo')}
        <input type="file" accept="image/*" style={{ display: 'none' }} disabled={busy}
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(f); }} />
      </label>
      {url && (
        <button
          type="button"
          onClick={() => onChange(null)}
          aria-label="Remove photo"
          style={{ position: 'absolute', top: -6, right: -6, width: 20, height: 20, borderRadius: '50%', border: 'none', background: '#d64545', color: '#fff', cursor: 'pointer', fontSize: 12, lineHeight: 1 }}
        >
          ×
        </button>
      )}
    </div>
  );
}

// Map a 2-letter US state/territory abbreviation to its full name (matching the
// US_STATES dropdown options). Anything that isn't a known abbreviation is
// returned unchanged — so full names already stored pass straight through.
const US_STATE_ABBR: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California',
  CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana',
  ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada',
  NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota',
  TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia',
  WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
  PR: 'Puerto Rico', GU: 'Guam', VI: 'U.S. Virgin Islands',
};
function normalizeUsState(v: string): string {
  const key = (v || '').trim().toUpperCase();
  return (key.length === 2 && US_STATE_ABBR[key]) ? US_STATE_ABBR[key] : v;
}

// ── Display helpers ─────────────────────────────────────────────────
function planLabel(tier: number | null | undefined): string {
  switch (tier) {
    case 4: return 'Enterprise';
    case 3: return 'Premium Pro';
    case 2: return 'Pro';
    case 1: return 'Starter';
    default: return 'None';
  }
}

function statusLabel(status: string | null | undefined): string {
  switch (status) {
    case 'active': return 'Active';
    case 'grace': return 'Grace (payment retrying)';
    case 'lapsed': return 'Lapsed';
    default: return 'None';
  }
}
