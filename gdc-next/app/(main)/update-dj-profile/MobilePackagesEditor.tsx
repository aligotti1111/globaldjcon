'use client';

// MobilePackagesEditor — INDEPENDENT packages, sidebar-tree layout.
//
// LEFT (sidebar, desktop): a tree of categories. General first with its own
// packages + "Add Package"; then each pulled-out event type below with its own
// packages + "Add Package"; then "+ Add Event Type" / "Edit event types".
// RIGHT: the one selected package's editor (reuses PackageEditor).
//
// Each category owns a fully INDEPENDENT list of packages (title, description,
// photos, prices) — nothing is shared or copied across event types. A booker
// sees a pulled-out type's own packages; every other type uses General.
//
// Reads any stored shape via normalizeToIndependent (old buckets / v1 /
// already-v2) and writes the v2 `{ model:'independent', general, overrides }`
// shape on save. Migration is byte-safe: an existing DJ's page is identical.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import styles from './updateDjProfile.module.css';
import PackageEditor from './PackageEditor';
import AddonsEditor from './AddonsEditor';
import { useConfirm } from '@/components/ConfirmModal';
import { type MobilePackage, type MobAddon, packageTiers } from '@/app/(main)/[slug]/bookingSettings';
import { calcPrice, MOB_TIME_OPTIONS, MOB_END_TIME_OPTIONS, hoursBetween } from '@/app/(main)/[slug]/mobileBookingForm';
import bookingStyles from '@/app/(main)/[slug]/mobileBookingForm.module.css';
import { MOB_EVENT_LABELS, mobEventLabel, makeCustomEventKey, currencySymbol, type CustomEventType } from '@/lib/constants';
import {
  normalizeToIndependent,
  serializeIndependent,
  resolveIndependent,
  listFor,
  addPackage as addPkg,
  removePackage as removePkg,
  setPackageAt,
  pullTypeOut,
  putTypeBack,
  type MobPackagesIndependent,
  type Pkg,
} from '@/app/(main)/[slug]/packageModelIndependent';

function catFor(eventType: string): 'general' | 'wedding' | 'mitzvah' {
  if (eventType === 'weddings') return 'wedding';
  if (eventType === 'mitzvah') return 'mitzvah';
  return 'general';
}

export default function MobilePackagesEditor({
  mobPackages,
  selectedEventTypes,
  customEventTypes = [],
  specialtyTypes = [],
  userId,
  currency,
  onSave,
  onDirtyChange,
  masterSaveTrigger = 0,
  onEventTypesSave,
  depositPct = 0,
  taxEnabled = false,
  taxPct = 0,
  addons = [],
  onAddonsChange,
}: {
  mobPackages: Record<string, unknown> | null | undefined;
  selectedEventTypes: string[];
  customEventTypes?: CustomEventType[];
  specialtyTypes?: string[];
  userId: string;
  currency: string;
  onSave: (next: MobPackagesIndependent) => void;
  onEventTypesSave?: (selected: string[], custom: CustomEventType[], specialty: string[]) => void | Promise<void>;
  depositPct?: number;
  taxEnabled?: boolean;
  taxPct?: number;
  onDirtyChange?: (dirty: boolean) => void;
  masterSaveTrigger?: number;
  // Global ADD-ONS (uplighting, photo booth, …) a client can add to ANY package.
  // Rendered as its own sidebar entry whose editor takes the package area's place.
  addons?: MobAddon[];
  onAddonsChange?: (next: MobAddon[]) => void;
}) {
  const labelFor = (eventType: string): string =>
    eventType === 'general' ? 'General events' : mobEventLabel(eventType, customEventTypes);

  // ── Initial model: migrate to independent, auto-pull specialty types ──
  const initial = useMemo(() => {
    let m = normalizeToIndependent(mobPackages);
    for (const t of specialtyTypes) {
      if (t !== 'general' && selectedEventTypes.includes(t) && !m.overrides[t]) m = pullTypeOut(m, t);
    }
    return m;
  }, [mobPackages, specialtyTypes, selectedEventTypes]);
  // Give every untitled package the real text "Package N" in its title field
  // (not just a placeholder), so the box shows it and the DJ can rename it.
  const withPkgTitles = (m: MobPackagesIndependent): MobPackagesIndependent => {
    const fill = <T extends { title?: string }>(list: T[]): T[] =>
      list.map((p, i) => (String(p.title ?? '').trim() === '' ? { ...p, title: `Package ${i + 1}` } : p));
    return {
      ...m,
      general: fill(m.general),
      overrides: Object.fromEntries(Object.entries(m.overrides).map(([t, l]) => [t, fill(l)])),
    };
  };
  // Always land on at least one General package ready to fill.
  const startMob = withPkgTitles(initial.general.length === 0 ? addPkg(initial, 'general') : initial);

  const [mob, setMob] = useState<MobPackagesIndependent>(startMob);
  const [selCat, setSelCat] = useState<string>('general');
  // Which editor the right pane shows: a package, or the global ADD-ONS list.
  const [view, setView] = useState<'packages' | 'addons'>('packages');
  const [selIdx, setSelIdx] = useState(0);
  const [savedSnapshot, setSavedSnapshot] = useState<string>(() => JSON.stringify(serializeIndependent(startMob)));
  // A specialty event type is auto-pulled into its own override on load, but the
  // host booking form only treats a type as a quote-type if its override is
  // actually stored — otherwise it falls back to General pricing. So persist any
  // newly auto-pulled specialty overrides once on mount, so a specialty type the
  // DJ marked (but hasn't priced) shows "price on request", never General prices.
  useEffect(() => {
    const storedNorm = normalizeToIndependent(mobPackages);
    const pulledNew = Object.keys(startMob.overrides).filter((t) => !storedNorm.overrides[t]);
    if (pulledNew.length) onSave(serializeIndependent(startMob));
    // mount only — startMob/mobPackages are the snapshot we booted from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [err, setErr] = useState<string | null>(null);
  // After a failed save we flag the invalid packages in red in the sidebar
  // (instead of jumping to one), so the DJ can see which ones need attention
  // without the view yanking away from where they were.
  const [showInvalid, setShowInvalid] = useState(false);
  const [invalidList, setInvalidList] = useState<Array<{ cat: string; i: number; labels: string[]; missing: string[] }>>([]);

  const [etOpen, setEtOpen] = useState(false);
  const [etSel, setEtSel] = useState<string[]>(selectedEventTypes);
  const [etCustom, setEtCustom] = useState<CustomEventType[]>(customEventTypes);
  const [etSpec, setEtSpec] = useState<string[]>(specialtyTypes);
  const [etNewGen, setEtNewGen] = useState('');
  const [etNewSpec, setEtNewSpec] = useState('');
  const [etErr, setEtErr] = useState<string | null>(null);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewEvent, setPreviewEvent] = useState('');
  const [previewSel, setPreviewSel] = useState(0);
  const [previewStart, setPreviewStart] = useState('18:00');
  const [previewEnd, setPreviewEnd] = useState('23:00');
  // Which add-ons the DJ has toggled on in the sample (by original index into
  // the add-ons list). Mirrors how a host selects add-ons on the real form.
  const [previewAddons, setPreviewAddons] = useState<number[]>([]);
  const [pvLb, setPvLb] = useState<{ photos: string[]; details: string; active: number } | null>(null);
  function openPreview() { setPreviewEvent(selCat || selectedEventTypes[0] || 'general'); setPreviewSel(safeIdx); setPreviewStart('18:00'); setPreviewEnd('23:00'); setPreviewAddons([]); setPreviewOpen(true); }

  const { confirm, confirmDialog } = useConfirm();
  const cardRef = useRef<HTMLDivElement>(null);

  // General Events expands to list every event type its pricing currently
  // covers (the offered types that haven't been pulled out for their own).
  const [genCoversOpen, setGenCoversOpen] = useState(false);
  // On a narrow screen the sidebar + side editor becomes an accordion: tapping
  // a package opens its editor inline, right under that package in the tree.
  const [isNarrow, setIsNarrow] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 760px)');
    const apply = () => setIsNarrow(mq.matches);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);

  // Align the editor's left-edge notch with the open package in the tree, so the
  // arrow follows whatever package is currently being edited.
  const editorWrapRef = useRef<HTMLDivElement>(null);
  const selPkgRef = useRef<HTMLButtonElement>(null);
  const [notchTop, setNotchTop] = useState(22);
  useEffect(() => {
    if (isNarrow) return;
    const measure = () => {
      const wrap = editorWrapRef.current, btn = selPkgRef.current;
      if (!wrap || !btn) return;
      const w = wrap.getBoundingClientRect(), b = btn.getBoundingClientRect();
      const center = b.top + b.height / 2 - w.top;
      setNotchTop(Math.max(12, Math.min(center, w.height - 18)));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [selCat, selIdx, isNarrow, mob]);

  // Pulled-out types that are still offered (shown as their own rail branch).
  const railTypes = Object.keys(mob.overrides).filter((t) => selectedEventTypes.includes(t));
  // Types that could be pulled out (offered, not already pulled, not General).
  const addableTypes = selectedEventTypes.filter((t) => t !== 'general' && !mob.overrides[t]);

  const hasAnyPrice = (() => {
    const has = (arr?: Pkg[]) => Array.isArray(arr) && arr.some((pk) => packageTiers(pk as unknown as MobilePackage).length > 0);
    if (has(mob.general)) return true;
    return Object.keys(mob.overrides).some((k) => has(mob.overrides[k]));
  })();

  // Keep newly-added specialty types pulled out live (no refresh needed).
  useEffect(() => {
    setMob((prev) => {
      let m = prev;
      for (const t of specialtyTypes) {
        if (t !== 'general' && selectedEventTypes.includes(t) && !m.overrides[t]) m = pullTypeOut(m, t);
      }
      return m;
    });
  }, [specialtyTypes, selectedEventTypes]);

  const curSer = useMemo(() => serializeIndependent(mob), [mob]);
  const dirty = JSON.stringify(curSer) !== savedSnapshot;
  const savedParsed = useMemo(() => {
    try { return JSON.parse(savedSnapshot) as MobPackagesIndependent; } catch { return null; }
  }, [savedSnapshot]);
  const pkgDirty = (cat: string, i: number) => {
    const cur = cat === 'general' ? curSer.general[i] : curSer.overrides[cat]?.[i];
    const sav = cat === 'general' ? savedParsed?.general?.[i] : savedParsed?.overrides?.[cat]?.[i];
    return JSON.stringify(cur ?? null) !== JSON.stringify(sav ?? null);
  };

  const onDirtyRef = useRef(onDirtyChange);
  onDirtyRef.current = onDirtyChange;
  useEffect(() => { onDirtyRef.current?.(dirty); }, [dirty]);
  const saveRef = useRef<() => void>(() => {});
  const lastMasterRef = useRef(masterSaveTrigger);
  useEffect(() => {
    if (masterSaveTrigger === lastMasterRef.current) return;
    lastMasterRef.current = masterSaveTrigger;
    if (masterSaveTrigger > 0) saveRef.current();
  }, [masterSaveTrigger]);

  function update(next: MobPackagesIndependent) { setMob(next); setErr(null); }

  // Clamp the selected pointer if the list it points at shrank.
  const selList = listFor(mob, selCat);
  const safeIdx = Math.min(selIdx, Math.max(0, selList.length - 1));
  const currentPkg = (selList[safeIdx] || {}) as MobilePackage;
  // One-time copy source for the "use General's photos" helper in PackageEditor.
  const generalPhotos = useMemo(() => {
    const g = (mob.general[safeIdx] || {}) as { photo?: string; photos?: string[] };
    return { photo: g.photo || '', photos: Array.isArray(g.photos) ? g.photos : [] };
  }, [mob.general, safeIdx]);

  function onEditPkg(next: MobilePackage) { update(setPackageAt(mob, selCat, safeIdx, next as Pkg)); }

  function selectPkg(cat: string, i: number) { setSelCat(cat); setSelIdx(i); setErr(null); setView('packages'); }
  // Jump to a package from the missing-items list WITHOUT clearing the red
  // validation — point the field highlights at the one we're carrying over to.
  function goToInvalid(it: { cat: string; i: number; missing: string[] }) {
    setSelCat(it.cat); setSelIdx(it.i);
   
    requestAnimationFrame(() => cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  function addPackageTo(cat: string) {
    const n = withPkgTitles(addPkg(mob, cat));
    setMob(n); setErr(null);
    const list = listFor(n, cat);
    setSelCat(cat); setSelIdx(list.length - 1); setView('packages');
    requestAnimationFrame(() => cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  }

  async function removePackage() {
    const list = listFor(mob, selCat);
    // Keep at least one General package. A pulled-out type must keep one too;
    // to drop a type entirely, use the × (put back under General).
    if (list.length <= 1) return;
    const ok = await confirm({
      title: `Remove Package ${safeIdx + 1}?`,
      message: `This deletes this package and its pricing for ${labelFor(selCat)}. This cannot be undone.`,
      confirmLabel: 'Remove package', variant: 'danger',
    });
    if (!ok) return;
    const n = removePkg(mob, selCat, safeIdx);
    setMob(n); setSelIdx(Math.max(0, safeIdx - 1));
  }

  function addEventType(type: string) {
    // Persist the pulled-out override immediately (with its default package
    // titles filled in). Otherwise a specialty type the DJ adds but never
    // prices lives only in local state — the host booking form then has no
    // override stored and falls back to General prices. Saving now means an
    // unpriced specialty type shows "price on request" from the moment it's
    // added, never General pricing.
    const next = withPkgTitles(pullTypeOut(mob, type));
    update(next);
    onSave(serializeIndependent(next));
    setSelCat(type); setSelIdx(0); setView('packages');
  }
  async function removeEventType(type: string) {
    const ok = await confirm({
      title: `Put ${labelFor(type)} back under General events?`,
      message: `${labelFor(type)} will lose its own packages and use your General events pricing instead.`,
      confirmLabel: 'Put back under General', variant: 'danger',
    });
    if (!ok) return;
    const next = putTypeBack(mob, type);
    update(next);
    if (selCat === type) { setSelCat('general'); setSelIdx(0); }
    // Persist the removal right away so it sticks on refresh — otherwise the
    // change would only live in local state until the next Save Packages click.
    const ser = serializeIndependent(next);
    onSave(ser);
    setSavedSnapshot(JSON.stringify(ser));
    // CRITICAL: a specialty event type is auto-pulled on every load, so dropping
    // just its packages isn't enough — it would reappear blank after a refresh.
    // Also remove it from the specialty list so it stays under General.
    if (onEventTypesSave && specialtyTypes.includes(type)) {
      void onEventTypesSave(selectedEventTypes, customEventTypes, specialtyTypes.filter((t) => t !== type));
    }
  }

  function textEmpty(v: unknown): boolean {
    if (v == null) return true;
    return String(v).replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim() === '';
  }
  function priceMissing(pkg: Record<string, unknown>): boolean {
    if (pkg.reqAll) return false;
    const pos = (v: unknown) => Number(String(v ?? '').trim()) > 0;
    const tiers = Array.isArray(pkg.priceTiers) && pkg.priceTiers.length
      ? (pkg.priceTiers as Array<{ price?: unknown }>)
      : null;
    const prices: unknown[] = tiers
      ? tiers.map((x) => x?.price)
      : ['price4', 'price5', 'price6'].map((k) => (pkg)[k]);
    const filled = prices.filter(pos).length;
    // ALL prices blank → the package shows no price and the host sends a quote
    // request, so that's valid. SOME filled + SOME blank → genuinely incomplete,
    // so flag it (the DJ fills the rest, or removes that length with ×).
    if (filled === 0) return false;
    return prices.some((v) => !pos(v));
  }
  // Live validity of one package — recomputed as the DJ types, so a red flag in
  // the sidebar clears itself the moment that package is filled in.
  // A package title can't be the same as its event type's name (e.g. a package
  // titled "Wedding" inside the Wedding event type reads as a duplicate).
  function titleMatchesEventType(cat: string, title: string | undefined): boolean {
    const t = (title || '').trim().toLowerCase();
    return t !== '' && t === labelFor(cat).trim().toLowerCase();
  }
  function pkgInvalid(cat: string, i: number): boolean {
    const p = (listFor(mob, cat)[i] || {}) as { title?: string; details?: string };
    // Title isn't required — a blank one saves as "Package N" — so only details
    // and pricing can mark a package incomplete. A title that collides with the
    // event type name is also flagged.
    return textEmpty(p.details) || priceMissing(p as unknown as Record<string, unknown>) || titleMatchesEventType(cat, p.title);
  }
  function save() {
    // Drop orphaned overrides — event types that are no longer offered. They
    // aren't shown in the sidebar, so validating them would surface a "needs a
    // price" error the DJ can't reach or fix. Pruning them cleans stored data.
    // If the DJ never named a package, save it as "Package N" (real stored text,
    // not just a placeholder) so a title is never blank.
    const fillTitles = <T extends { title?: string }>(list: T[]): T[] =>
      list.map((p, i) => (textEmpty(p.title) ? { ...p, title: `Package ${i + 1}` } : p));
    const live: MobPackagesIndependent = {
      ...mob,
      general: fillTitles(mob.general),
      overrides: Object.fromEntries(
        Object.entries(mob.overrides)
          .filter(([t]) => selectedEventTypes.includes(t))
          .map(([t, list]) => [t, fillTitles(list)]),
      ),
    };
    // Every package in every offered category is self-contained — each needs its
    // own title, description and a price in every box (unless request-a-quote).
    // A custom event type that's missing anything is PROMPTED (flagged below),
    // never silently dropped — the DJ added it on purpose, so ask them to finish.
    const cats = ['general', ...Object.keys(live.overrides)];
    const invalids: Array<{ cat: string; i: number; labels: string[]; missing: string[] }> = [];
    for (const cat of cats) {
      const list = listFor(live, cat);
      for (let i = 0; i < list.length; i++) {
        const p = (list[i] || {}) as { title?: string; details?: string };
        const missing: string[] = []; const labels: string[] = [];
        if (titleMatchesEventType(cat, p.title)) { missing.push('title'); labels.push(`a title different from “${labelFor(cat)}”`); }
        if (textEmpty(p.details)) { missing.push('details'); labels.push('a description'); }
        if (priceMissing(p as unknown as Record<string, unknown>)) { missing.push('priceTiers'); labels.push('a price in every box'); }
        if (missing.length) invalids.push({ cat, i, labels, missing });
      }
    }
    if (invalids.length) {
      // Don't jump — flag every invalid package in red in the sidebar and show an
      // itemized, clickable list (event type › package → what's missing) so the
      // DJ knows exactly where to go.
      setErr(invalids.length === 1 ? 'Fix this before you can save:' : `Fix these ${invalids.length} packages before you can save:`);
      setInvalidList(invalids.map(({ cat, i, labels, missing }) => ({ cat, i, labels, missing })));
      setShowInvalid(true);
      return;
    }
    setErr(null); setShowInvalid(false); setInvalidList([]);
    // Commit the backfilled titles (and any pruned overrides) back into the live
    // editor state so what's on screen matches what we just saved — otherwise the
    // in-memory copy still has blank titles and the row stays "Unsaved" forever.
    setMob(live);
    const ser = serializeIndependent(live);
    onSave(ser); setSavedSnapshot(JSON.stringify(ser));
  }
  saveRef.current = save;

  // ── Clean up incomplete custom event types when the DJ leaves ──
  // If they added a custom event type but left it unfinished and navigate away
  // (switch tabs / leave the page) without completing + saving it, we drop it
  // back to General pricing on unmount so a half-built type never lingers.
  const leaveRef = useRef<() => void>(() => {});
  leaveRef.current = () => {
    // Only drop ORPHANS — overrides for event types that are no longer offered at
    // all. An unfinished specialty type the DJ chose stays a specialty type (the
    // DJ decides where it lives); we never silently demote it back to General.
    const orphan = Object.keys(mob.overrides).filter((t) => !selectedEventTypes.includes(t));
    if (!orphan.length) return;
    const cleaned: MobPackagesIndependent = {
      ...mob,
      overrides: Object.fromEntries(Object.entries(mob.overrides).filter(([t]) => selectedEventTypes.includes(t))),
    };
    onSave(serializeIndependent(cleaned));
  };
  useEffect(() => () => { leaveRef.current(); }, []);

  // ── Event-types editor popup ──
  function openEtEditor() { setEtSel(selectedEventTypes); setEtCustom(customEventTypes); setEtSpec(Array.from(new Set([...specialtyTypes, ...railTypes]))); setEtNewGen(''); setEtNewSpec(''); setEtErr(null); setEtOpen(true); }
  function etToggle(key: string, on: boolean) { setEtSel((prev) => (on ? Array.from(new Set([...prev, key])) : prev.filter((k) => k !== key))); }
  function etAddCustom(label: string, toSpecialty: boolean) {
    const trimmed = label.trim(); if (!trimmed) return;
    const lc = trimmed.toLowerCase();
    const existingNames = [...Object.values(MOB_EVENT_LABELS).map((v) => v.toLowerCase()), ...etCustom.map((c) => c.label.toLowerCase())];
    if (existingNames.includes(lc)) { setEtErr(`“${trimmed}” already exists.`); return; }
    const key = makeCustomEventKey(trimmed);
    setEtCustom((prev) => [...prev, { key, label: trimmed }]);
    setEtSel((prev) => Array.from(new Set([...prev, key])));
    if (toSpecialty) setEtSpec((prev) => Array.from(new Set([...prev, key])));
    setEtErr(null);
    if (toSpecialty) setEtNewSpec(''); else setEtNewGen('');
  }
  async function etRemoveCustom(key: string) {
    const label = etCustom.find((c) => c.key === key)?.label || 'this event type';
    const ok = await confirm({ title: `Delete ${label}?`, message: `${label} will be removed from your event types, along with any pricing you set for it. This can't be undone.`, confirmLabel: 'Delete', variant: 'danger' });
    if (!ok) return;
    setEtCustom((prev) => prev.filter((c) => c.key !== key));
    setEtSel((prev) => prev.filter((k) => k !== key));
    setEtSpec((prev) => prev.filter((k) => k !== key));
  }
  function etSaveClose() { onEventTypesSave?.(etSel, etCustom, etSpec); setEtOpen(false); }
  async function closeEtEditor() {
    const baseSpec = Array.from(new Set([...specialtyTypes, ...railTypes])).sort();
    const etDirty = JSON.stringify([[...etSel].sort(), etCustom, [...etSpec].sort()]) !== JSON.stringify([[...selectedEventTypes].sort(), customEventTypes, baseSpec]);
    if (etDirty) {
      const ok = await confirm({ title: 'Discard event type changes?', message: 'You changed your event types but didn\'t save. Discard these changes?', confirmLabel: 'Discard', cancelLabel: 'Keep editing', variant: 'danger' });
      if (!ok) return;
    }
    setEtErr(null); setEtOpen(false);
  }

  // ── Sidebar styling ── (slightly smaller type on mobile to tighten the list)
  const catLabel: CSSProperties = { fontFamily: "'Bebas Neue', sans-serif", fontSize: isNarrow ? '1.3rem' : '1.6rem', lineHeight: 1, letterSpacing: '.05em', textTransform: 'uppercase', color: 'var(--neon)', margin: isNarrow ? '0 0 .35rem .1rem' : '0 0 .5rem .1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '.5rem' };
  const pkgItem = (active: boolean, isDirty: boolean, invalid: boolean): CSSProperties => ({
    display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: '.5rem', width: '100%',
    padding: isNarrow ? '.3rem .5rem' : '.38rem .6rem', marginBottom: isNarrow ? 3 : 5, borderRadius: 8, cursor: 'pointer', textAlign: 'left', whiteSpace: 'nowrap', overflow: 'hidden',
    fontFamily: "'Bebas Neue', sans-serif", fontSize: isNarrow ? '.92rem' : '1.05rem', lineHeight: 1, letterSpacing: '.04em', textTransform: 'uppercase',
    // The package being edited is spotlighted: brighter gradient fill, a thick
    // neon left bar, and a glow so it clearly reads as "this is open".
    background: invalid ? 'rgba(255,95,95,.08)' : 'transparent',
    // Red flag wins so an invalid package stands out even while it's open.
    color: invalid ? '#ff8f8f' : (active ? '#fff' : (isDirty ? '#ffd60a' : '#fff')),
    // Open package: a full neon frame only (no fill). Resting packages have a
    // transparent border so spacing stays even and no stray bracket shows.
    // The "Editing" badge marks the open package, so no neon frame is needed.
    border: invalid ? '1px solid rgba(255,95,95,.65)' : '1px solid transparent',
    transition: 'border-color .12s',
  });
  // Plain, centered "add" link — no frame, no underline. Tighter on mobile.
  const addPkgBtn: CSSProperties = { width: '100%', background: 'none', border: 'none', color: 'var(--neon)', padding: isNarrow ? '.1rem .1rem .2rem' : '.3rem .1rem .5rem', marginBottom: 2, fontFamily: "'Space Mono', monospace", fontSize: isNarrow ? '.52rem' : '.58rem', letterSpacing: '.08em', textTransform: 'uppercase', cursor: 'pointer', textAlign: 'center', display: 'block' };

  // The tappable category header row (chevron + label + pkg count + remove ×).
  const renderCatHeader = (cat: string) => {
    const list = listFor(mob, cat);
    // Only the category being edited is expanded — on desktop too, matching the
    // mobile accordion. A collapsed category shows just its header (chevron +
    // name + pkg count); clicking it opens that category's first package.
    const catOpen = selCat === cat;
    return (
      <div style={catLabel}>
        <button
          type="button"
          onClick={() => {
            if (!catOpen) { selectPkg(cat, 0); return; }
            // Already open: General's header also toggles its "Pricing covers"
            // list (desktop only); other open categories do nothing.
            if (cat === 'general' && !isNarrow) setGenCoversOpen((o) => !o);
          }}
          style={{ display: 'flex', alignItems: 'center', gap: '.45rem', background: 'none', border: 'none', color: catOpen ? 'var(--neon)' : '#fff', cursor: (!catOpen || (cat === 'general' && !isNarrow)) ? 'pointer' : 'default', padding: 0, font: 'inherit', textTransform: 'inherit', letterSpacing: 'inherit', flex: 1, minWidth: 0, textAlign: 'left' }}
        >
          <span style={{ fontSize: '1rem', lineHeight: 1, flexShrink: 0, color: catOpen ? 'var(--neon)' : '#9a9ab0' }}>{catOpen ? '▾' : '▸'}</span>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{labelFor(cat)}</span>
          {/* Only show the count once there's more than one package. A single
              package (incl. the default one auto-seeded for specialty types) shows
              no badge, so a brand-new account doesn't read as "1 pkg" everywhere. */}
          {!catOpen && list.length > 1 && (
            <span style={{ flexShrink: 0, fontFamily: "'Space Mono', monospace", fontSize: '.52rem', fontWeight: 700, letterSpacing: '.08em', color: 'var(--muted)' }}>{list.length} pkgs</span>
          )}
        </button>
        {cat !== 'general' && (
          <span data-tour="pkg-remove" role="button" title="Back under General" aria-label={`Put ${labelFor(cat)} back under General`} onClick={(e) => { e.stopPropagation(); removeEventType(cat); }} style={{ color: 'var(--muted)', cursor: 'pointer', fontSize: '1.25rem', lineHeight: 1, flexShrink: 0 }}>&times;</span>
        )}
      </div>
    );
  };

  // The open category's packages + inline editor (mobile) + add button.
  const renderCatBody = (cat: string) => {
    const list = listFor(mob, cat);
    return (
      <>
        {cat === 'general' && !isNarrow && genCoversOpen && (
          <div style={{ margin: '-.1rem 0 .55rem', padding: '.5rem .65rem', background: 'rgba(10,10,16,.6)', border: '1px solid var(--border)', borderRadius: 7 }}>
            <div style={{ fontFamily: "'Space Mono', monospace", fontSize: '.5rem', letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--muted)', marginBottom: '.3rem' }}>Pricing covers</div>
            {addableTypes.length ? addableTypes.map((t) => (
              <div key={t} style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: '1.1rem', letterSpacing: '.04em', textTransform: 'uppercase', color: '#fff', padding: '.14rem 0', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{labelFor(t)}</div>
            )) : (
              <div style={{ fontFamily: "'Space Mono', monospace", fontSize: '.58rem', color: 'var(--muted)', padding: '.1rem 0' }}>Every event uses its own pricing.</div>
            )}
          </div>
        )}
        {list.map((pk, i) => {
          const active = view === 'packages' && selCat === cat && safeIdx === i;
          const invalid = showInvalid && pkgInvalid(cat, i);
          // Show the DJ's own title once they've named it; otherwise fall back to
          // "Package N" so a package always has a name.
          const label = ((pk as unknown as { title?: string })?.title || '').trim() || `Package ${i + 1}`;
          return (
            <button key={i} ref={active ? selPkgRef : undefined} type="button" onClick={() => selectPkg(cat, i)} style={pkgItem(active, pkgDirty(cat, i), invalid)}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{isNarrow && <span style={{ color: 'var(--muted,#8a8aa0)', marginRight: 6 }}>&rsaquo;</span>}{label}</span>
              {invalid ? (
                <span style={{ flexShrink: 0, fontFamily: "'Space Mono', monospace", fontSize: '.52rem', fontWeight: 700, letterSpacing: '.1em', textTransform: 'uppercase', color: '#2a0b0b', background: '#ff8f8f', borderRadius: 4, padding: '.12rem .4rem' }}>Needs info</span>
              ) : (
                // Editing first, then Unsaved to its right — both can show at once.
                <>
                  {active && (
                    <span style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 5, fontFamily: "'Space Mono', monospace", fontSize: '.52rem', fontWeight: 700, letterSpacing: '.1em', textTransform: 'uppercase', color: '#04241b', background: 'var(--neon)', borderRadius: 4, padding: '.12rem .4rem' }}><span style={{ width: 6, height: 6, borderRadius: '50%', background: '#04241b', animation: 'gdcEditBlink 1s steps(1,end) infinite' }} />Editing</span>
                  )}
                  {pkgDirty(cat, i) && (
                    <span style={{ flexShrink: 0, fontFamily: "'Space Mono', monospace", fontSize: '.52rem', fontWeight: 700, letterSpacing: '.1em', textTransform: 'uppercase', color: '#04121a', background: '#ffd60a', borderRadius: 4, padding: '.12rem .4rem' }}>Unsaved</span>
                  )}
                </>
              )}
            </button>
          );
        })}
        <button data-tour="pkg-addpackage" type="button" style={addPkgBtn} onClick={() => addPackageTo(cat)}>+ Add Package</button>
      </>
    );
  };

  // Header + body inline, per category. On mobile only the open category shows
  // its body, and that body is indented so the packages read as nested under
  // the event type being edited.
  const renderCategory = (cat: string) => {
    const open = selCat === cat;
    // Neon left bar + faint tint on the event type currently being edited, so
    // it's clear which type the open package belongs to.
    const beingEdited = view === 'packages' && selCat === cat;
    return (
      <div
        key={cat}
        style={{
          marginBottom: isNarrow ? 8 : 16,
          ...(beingEdited
            ? { borderLeft: '3px solid var(--neon)', background: 'rgba(0,224,164,.06)', borderRadius: '0 8px 8px 0', padding: '8px 10px 10px', marginLeft: -2 }
            : {}),
        }}
      >
        {renderCatHeader(cat)}
        {open && (
          <div style={isNarrow ? { paddingLeft: 16, marginLeft: 3, borderLeft: '1px solid var(--border)' } : undefined}>
            {renderCatBody(cat)}
          </div>
        )}
      </div>
    );
  };

  const renderEditor = () => (
    <div ref={editorWrapRef} style={{ position: 'relative', border: '1px solid var(--neon)', borderRadius: 12, padding: '1rem 1.1rem 1.1rem' }}>
      {/* A small neon notch on the left edge points back at the highlighted
          package in the tree, so the open editor reads as its expansion. */}
      {!isNarrow && (
        <span aria-hidden="true" style={{ position: 'absolute', left: -7, top: notchTop, width: 12, height: 12, background: '#07070b', borderLeft: '1px solid var(--neon)', borderBottom: '1px solid var(--neon)', transform: 'rotate(45deg)', transition: 'top .15s ease' }} />
      )}
      {/* Breadcrumb header: which event type + package this editor belongs to. */}
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '.1rem', fontFamily: "'Bebas Neue', sans-serif", fontSize: '1.4rem', lineHeight: 1, letterSpacing: '.05em', textTransform: 'uppercase', borderBottom: '1px solid var(--border)', paddingBottom: '.7rem', marginBottom: '.9rem' }}>
        <span style={{ color: 'var(--neon)' }}>{labelFor(selCat)}</span>
        <span style={{ color: '#555', margin: '0 .5rem', fontSize: '1.1rem' }}>&rsaquo;</span>
        <span style={{ color: '#fff' }}>{((currentPkg as unknown as { title?: string })?.title || '').trim() || `Package ${safeIdx + 1}`}</span>
      </div>
      {err && showInvalid && invalidList.length > 0 && (
        <div role="alert" style={{ position: 'sticky', top: 8, zIndex: 5, marginBottom: 14, padding: '.6rem .7rem', background: 'rgba(8,8,12,.96)', border: '1px solid var(--border)', borderRadius: 8, backdropFilter: 'blur(2px)', color: '#ff8f8f', fontFamily: "'Space Mono', monospace", fontSize: '.68rem', letterSpacing: '.03em', lineHeight: 1.5 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '.5rem', marginBottom: '.4rem', fontWeight: 700 }}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#ff8f8f" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }} aria-hidden="true"><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></svg>
            <span>{err}</span>
          </div>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '.25rem' }}>
            {invalidList.map((it) => {
              const here = it.cat === selCat && it.i === safeIdx;
              return (
                <li key={`${it.cat}-${it.i}`}>
                  <button type="button" onClick={() => goToInvalid(it)} style={{ display: 'block', width: '100%', textAlign: 'left', background: here ? 'rgba(255,95,95,.08)' : 'transparent', border: 'none', borderLeft: here ? '2px solid #ff8f8f' : '2px solid transparent', borderRadius: 4, padding: '.2rem .5rem', color: '#ffb3b3', fontFamily: "'Space Mono', monospace", fontSize: '.66rem', letterSpacing: '.02em', lineHeight: 1.45, cursor: 'pointer' }}>
                    <span style={{ color: '#fff', textTransform: 'uppercase' }}>{labelFor(it.cat)}</span>
                    <span style={{ color: '#666', margin: '0 .35rem' }}>&rsaquo;</span>
                    <span style={{ color: '#fff', textTransform: 'uppercase' }}>Package {it.i + 1}</span>
                    <span style={{ color: '#888' }}> &mdash; needs </span>
                    <span>{it.labels.join(', ')}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <div className={styles.pkgCard}>
        <PackageEditor
          key={`${selCat}-${safeIdx}`}
          cat={catFor(selCat)}
          idx={safeIdx}
          pkg={currentPkg}
          totalCount={selList.length}
          userId={userId}
          currency={currency}
          onChange={onEditPkg}
          onRemove={() => {}}
          hideOwnHeader
          generalPhotos={selCat === 'general' ? undefined : generalPhotos}
          errorFields={showInvalid ? (() => {
            // Highlight the missing fields of WHATEVER package is open, not just
            // the first invalid one — so the red boxes follow the DJ around.
            const p = currentPkg as unknown as Record<string, unknown>;
            const m: string[] = [];
            if (titleMatchesEventType(selCat, p.title as string | undefined)) m.push('title');
            if (textEmpty(p.details)) m.push('details');
            if (priceMissing(p)) m.push('priceTiers');
            return m.length ? m : undefined;
          })() : undefined}
        />
        <div className={styles.pkgSaveRow}>
          {selList.length > 1 && (
            <button type="button" onClick={removePackage} style={{ background: 'transparent', border: '1px solid rgba(255,95,95,.5)', borderRadius: 6, color: '#ff8f8f', padding: '.5rem 1rem', fontFamily: "'Space Mono', monospace", fontSize: '.62rem', fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase', cursor: 'pointer' }}>Remove Package {safeIdx + 1}</button>
          )}
          <span style={{ flex: 1 }} />
          <button type="button" onClick={openPreview} disabled={!hasAnyPrice} title={hasAnyPrice ? 'See how a host sees your packages' : 'Add a price to a package first'} style={{ background: 'none', border: 'none', padding: '0 .4rem', color: hasAnyPrice ? 'var(--neon)' : 'var(--muted)', fontFamily: "'Space Mono', monospace", fontSize: '.6rem', letterSpacing: '.05em', textTransform: 'uppercase', textDecoration: 'underline', cursor: hasAnyPrice ? 'pointer' : 'not-allowed', opacity: hasAnyPrice ? 1 : 0.55, whiteSpace: 'nowrap' }}>Preview how a host sees this</button>
          <button type="button" className={styles.pkgSaveBtn} onClick={save} style={{ opacity: dirty ? 1 : 0.6, cursor: 'pointer' }}>{dirty ? 'Save Packages' : 'All Changes Saved'}</button>
        </div>
      </div>
    </div>
  );

  return (
    <div style={{ display: 'flex', gap: 18, alignItems: 'flex-start', flexWrap: 'wrap' }}>
      <style>{`@keyframes gdcEditBlink{0%,49%{opacity:1}50%,100%{opacity:0}}`}</style>
      {/* ── SIDEBAR (full-width accordion on mobile) ── */}
      <aside style={isNarrow ? { flex: '1 1 100%', width: '100%' } : { flex: '1 1 230px', maxWidth: 300, minWidth: 220 }}>
        {/* data-tour wraps ONLY the event-type list (General + pulled-out types),
            so the tour spotlight hugs it instead of the whole sidebar. */}
        <div data-tour="pkg-types">
          {renderCategory('general')}
          {railTypes.map((t) => renderCategory(t))}
        </div>
        {/* ── ADD-ONS entry ── Sits right under the last event type, styled like a
            category (no frame) with a neon left bar when it's the open view. A
            divider above sets it apart — add-ons aren't an event type. */}
        {onAddonsChange && (
          <div aria-hidden="true" style={{ borderTop: '1px solid var(--border)', margin: '6px 0 14px' }} />
        )}
        {onAddonsChange && (
          <div
            data-tour="pkg-addons"
            style={{
              marginBottom: isNarrow ? 8 : 16,
              ...(view === 'addons'
                ? { borderLeft: '3px solid var(--neon)', background: 'rgba(0,224,164,.06)', borderRadius: '0 8px 8px 0', padding: '8px 10px 10px', marginLeft: -2 }
                : {}),
            }}
          >
            <button
              type="button"
              onClick={() => { setView('addons'); if (isNarrow) requestAnimationFrame(() => cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })); }}
              style={{
                display: 'flex', alignItems: 'center', gap: '.5rem', background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                color: 'var(--neon)', fontFamily: "'Bebas Neue', sans-serif", fontSize: isNarrow ? '1.3rem' : '1.6rem', lineHeight: 1, letterSpacing: '.05em', textTransform: 'uppercase',
                whiteSpace: 'nowrap',
              }}
            >
              <span style={{ whiteSpace: 'nowrap' }}>Add-ons/Extras</span>
              {view === 'addons' && (
                <span style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 5, fontFamily: "'Space Mono', monospace", fontSize: '.52rem', fontWeight: 700, letterSpacing: '.1em', textTransform: 'uppercase', color: '#04241b', background: 'var(--neon)', borderRadius: 4, padding: '.12rem .4rem' }}>Editing</span>
              )}
            </button>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: '.72rem', lineHeight: 1.5, color: '#9a9ab0', margin: '.35rem .1rem 0' }}>
              Optional extras a client can add to any package when they book.
            </p>
          </div>
        )}
        {(addableTypes.length > 0 || onEventTypesSave) && (
          <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
            {addableTypes.length > 0 && (
              <div data-tour="pkg-custom" style={{ position: 'relative', display: 'inline-flex', alignSelf: 'flex-start', border: '1px solid rgba(0,224,164,.45)', borderRadius: 8 }}>
                <select
                  aria-label="Add an event type with its own packages"
                  value=""
                  onChange={(e) => { if (e.target.value) addEventType(e.target.value); }}
                  style={{ width: 'auto', appearance: 'none', WebkitAppearance: 'none', MozAppearance: 'none', background: 'transparent', color: 'var(--neon)', border: 'none', borderRadius: 8, padding: '.45rem 1.6rem .45rem .7rem', fontFamily: "'Space Mono', monospace", fontSize: '.62rem', fontWeight: 700, letterSpacing: '.05em', textTransform: 'uppercase', cursor: 'pointer', outline: 'none' }}
                >
                  <option value="">+ Add Custom Pricing</option>
                  {addableTypes.map((t) => <option key={t} value={t}>{labelFor(t)}</option>)}
                </select>
                <span aria-hidden="true" style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--neon)', fontSize: '.7rem', pointerEvents: 'none' }}>▾</span>
              </div>
            )}
            {onEventTypesSave && (
              <button data-tour="pkg-edittypes" type="button" onClick={openEtEditor} style={{ background: 'none', border: '1px solid rgba(255,255,255,.22)', color: '#c9c9d4', borderRadius: 8, padding: '.45rem .7rem', fontFamily: "'Space Mono', monospace", fontSize: '.58rem', fontWeight: 700, letterSpacing: '.05em', textTransform: 'uppercase', cursor: 'pointer', textAlign: 'left', alignSelf: 'flex-start' }}>
                Edit Event Types (You DJ)
              </button>
            )}
          </div>
        )}
      </aside>

      {/* ── EDITOR (right pane on desktop; below the whole package list on
             mobile, so the package list and its controls stay together up top) ── */}
      <main ref={cardRef} style={isNarrow ? { flex: '1 1 100%', width: '100%', minWidth: 0, marginTop: 14, scrollMarginTop: 80 } : { flex: '1000 1 300px', minWidth: 0, scrollMarginTop: 90 }}>
        {view === 'addons' && onAddonsChange ? (
          <div style={{ position: 'relative', border: '1px solid var(--neon)', borderRadius: 12, padding: '1rem 1.1rem 1.1rem' }}>
            <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: '1.4rem', lineHeight: 1, letterSpacing: '.05em', textTransform: 'uppercase', color: 'var(--neon)', borderBottom: '1px solid var(--border)', paddingBottom: '.7rem', marginBottom: '.9rem' }}>Add-ons/Extras</div>
            <AddonsEditor addons={addons} userId={userId} currency={currency} onChange={onAddonsChange} />
          </div>
        ) : (
          renderEditor()
        )}
      </main>

      {/* ── Event types popup ── */}
      {etOpen && (() => {
        const builtIns = Object.entries(MOB_EVENT_LABELS).filter(([k]) => k !== 'other').map(([key, label]) => ({ key, label }));
        const allOpts = [...builtIns, ...etCustom.map((c) => ({ key: c.key, label: c.label }))];
        const genOpts = allOpts.filter((o) => !etSpec.includes(o.key));
        const specOpts = allOpts.filter((o) => etSpec.includes(o.key));
        const isCustom = (k: string) => etCustom.some((c) => c.key === k);
        const cbRow = (o: { key: string; label: string }) => (
          <label key={o.key} style={{ display: 'flex', alignItems: 'center', gap: '.5rem', color: '#fff', fontSize: '.85rem', cursor: 'pointer' }}>
            <input type="checkbox" checked={etSel.includes(o.key)} onChange={(e) => etToggle(o.key, e.target.checked)} style={{ width: 15, height: 15, accentColor: 'var(--neon)', cursor: 'pointer' }} />
            <span style={{ flex: 1 }}>{o.label}</span>
            {isCustom(o.key) && (<span role="button" aria-label={`Remove ${o.label}`} title="Remove" onClick={(e) => { e.preventDefault(); void etRemoveCustom(o.key); }} style={{ color: '#ff8f8f', cursor: 'pointer', fontSize: '1rem', lineHeight: 1 }}>&times;</span>)}
          </label>
        );
        const groupLabel: CSSProperties = { fontFamily: "'Space Mono', monospace", fontSize: '.55rem', letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--neon)', margin: '0 0 .5rem' };
        const addRow = (val: string, setVal: (v: string) => void, toSpec: boolean) => (
          <div style={{ display: 'flex', gap: '.5rem', marginTop: '.6rem' }}>
            <input value={val} onChange={(e) => { setVal(e.target.value); setEtErr(null); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); etAddCustom(val, toSpec); } }} placeholder="Add event type" aria-label="Add event type" style={{ flex: 1, background: 'rgba(10,10,16,.6)', border: '1px solid var(--border)', borderRadius: 6, color: '#fff', padding: '.5rem .6rem', fontSize: '.82rem' }} />
            <button type="button" onClick={() => etAddCustom(val, toSpec)} style={{ background: 'var(--neon)', color: '#04121a', border: 'none', borderRadius: 6, padding: '.5rem .85rem', fontFamily: "'Space Mono', monospace", fontSize: '.62rem', fontWeight: 700, letterSpacing: '.06em', textTransform: 'uppercase', cursor: 'pointer' }}>Add</button>
          </div>
        );
        return (
          <div onClick={() => closeEtEditor()} style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
            <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 460, maxHeight: '85vh', overflowY: 'auto', background: '#0c0c12', border: '1px solid var(--neon)', borderRadius: 12, padding: '1.25rem', boxShadow: '0 20px 60px rgba(0,0,0,.6)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '.3rem' }}>
                <h3 style={{ margin: 0, fontFamily: "'Bebas Neue', sans-serif", fontSize: '1.4rem', letterSpacing: '.04em', color: '#fff' }}>Event types</h3>
                <button type="button" onClick={() => closeEtEditor()} aria-label="Close" style={{ background: 'none', border: 'none', color: 'var(--muted)', fontSize: '1.3rem', lineHeight: 1, cursor: 'pointer' }}>&times;</button>
              </div>
              <p style={{ margin: '0 0 1rem', color: 'var(--muted)', fontSize: '.75rem', lineHeight: 1.5 }}>Check the event types you offer, or add your own. These appear on your public booking form and here for pricing.</p>
              <div style={groupLabel}>General events</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '.35rem' }}>{genOpts.map(cbRow)}</div>
              {addRow(etNewGen, setEtNewGen, false)}
              <div style={{ ...groupLabel, marginTop: '1.25rem' }}>Specialty / Custom</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '.35rem' }}>{specOpts.length > 0 ? specOpts.map(cbRow) : <span style={{ color: 'var(--muted)', fontSize: '.75rem' }}>None yet.</span>}</div>
              {addRow(etNewSpec, setEtNewSpec, true)}
              {etErr && <p style={{ color: '#ff8f8f', fontSize: '.75rem', margin: '1rem 0 0' }}>{etErr}</p>}
              <button type="button" onClick={etSaveClose} style={{ width: '100%', marginTop: etErr ? '.5rem' : '1.25rem', background: 'var(--neon)', border: '1px solid var(--neon)', color: '#04121a', borderRadius: 6, padding: '.7rem', fontFamily: "'Space Mono', monospace", fontSize: '.68rem', fontWeight: 700, letterSpacing: '.06em', textTransform: 'uppercase', cursor: 'pointer' }}>Save event types</button>
            </div>
          </div>
        );
      })()}

      {/* ── Host preview ── */}
      {previewOpen && (() => {
        const cur = currencySymbol(currency);
        const ser = serializeIndependent(mob);
        type Card = { i: number; pkg: MobilePackage; title: string; details: string; photo: string; photos: string[]; reqAll: boolean; tiers: { hours: number; price: number }[] };
        const list = resolveListFor(ser, previewEvent || 'general');
        const cards: Card[] = [];
        list.forEach((_, i) => {
          const rp = resolveIndependent(ser, previewEvent || 'general', i) as unknown as MobilePackage | null;
          if (!rp) return;
          const title = String((rp as { title?: string }).title || '').trim();
          if (!title) return;
          const mainPhoto = String((rp as { photo?: string }).photo || '');
          const extra = Array.isArray((rp as { photos?: string[] }).photos) ? ((rp as { photos?: string[] }).photos as string[]) : [];
          cards.push({ i, pkg: rp, title, details: String((rp as { details?: string }).details || ''), photo: mainPhoto, photos: Array.from(new Set([mainPhoto, ...extra].filter(Boolean))), reqAll: !!(rp as { reqAll?: boolean }).reqAll, tiers: packageTiers(rp) });
        });
        const sel = cards.find((c) => c.i === previewSel) || cards[0];
        // Active add-ons from this profile (same list hosts see on the real
        // booking form). Keep each one's original index so selection + total
        // line up with the list.
        const activeAddons = (addons || [])
          .map((a, idx) => ({ a, idx }))
          .filter(({ a }) => a && a.active && String(a.title || '').trim());
        const addonTotal = previewAddons.reduce((sum, idx) => {
          const found = activeAddons.find((x) => x.idx === idx);
          const p = found ? Number(found.a.price) : 0;
          return sum + (Number.isFinite(p) ? p : 0);
        }, 0);
        const toggleAddon = (idx: number) =>
          setPreviewAddons((prev) => (prev.includes(idx) ? prev.filter((x) => x !== idx) : [...prev, idx]));
        let summary: { quote: boolean; rate: number; tax: number; deposit: number; total: number } | null = null;
        if (sel) {
          const res = calcPrice(sel.pkg, previewStart, previewEnd, depositPct, false, '', false);
          if (res.isQuote || res.price == null) summary = { quote: true, rate: 0, tax: 0, deposit: 0, total: 0 };
          else {
            // Add-ons fold into the subtotal before tax/deposit — mirrors the
            // live form and what the server recomputes.
            const rate = Number((res.price + addonTotal).toFixed(2));
            const tax = taxEnabled ? Number(((rate * taxPct) / 100).toFixed(2)) : 0;
            const total = Number((rate + tax).toFixed(2));
            const deposit = depositPct > 0 ? Number(((total * depositPct) / 100).toFixed(2)) : 0;
            summary = { quote: false, rate, tax, deposit, total };
          }
        }
        const lockField = (label: string, value: string) => (
          <div style={{ marginBottom: '.55rem' }}>
            <div style={{ fontFamily: "'Space Mono', monospace", fontSize: '.5rem', letterSpacing: '.12em', textTransform: 'uppercase', color: 'var(--muted)', marginBottom: '.2rem' }}>{label}</div>
            <div style={{ background: 'rgba(20,20,28,.5)', border: '1px dashed var(--border)', borderRadius: 7, padding: '.5rem .6rem', color: 'var(--muted)', fontSize: '.82rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', pointerEvents: 'none', userSelect: 'none' }}>
              <span>{value}</span>
              <span style={{ fontFamily: "'Space Mono', monospace", fontSize: '.5rem', letterSpacing: '.1em', color: 'var(--neon)', fontWeight: 700 }}>SAMPLE</span>
            </div>
          </div>
        );
        const selStyle: CSSProperties = { width: '100%', background: 'rgba(10,10,16,.9)', color: '#fff', border: '1px solid var(--neon)', borderRadius: 7, padding: '.55rem .6rem', fontSize: '.85rem', cursor: 'pointer' };
        const editLabel: CSSProperties = { fontFamily: "'Space Mono', monospace", fontSize: '.5rem', letterSpacing: '.12em', textTransform: 'uppercase', color: 'var(--neon)', marginBottom: '.2rem' };
        return (
          <div onClick={() => setPreviewOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,.75)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '2rem 1rem', overflowY: 'auto' }}>
            <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 560, background: '#000', border: '1px solid rgba(255,255,255,.6)', borderRadius: 12, boxShadow: '0 20px 60px rgba(0,0,0,.7)', overflow: 'hidden' }}>
              <div style={{ background: 'var(--neon)', color: '#04121a', padding: '.5rem 1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontFamily: "'Space Mono', monospace", fontSize: '.62rem', fontWeight: 700, letterSpacing: '.14em', textTransform: 'uppercase' }}>Sample preview &middot; nothing is sent</span>
                <button type="button" onClick={() => setPreviewOpen(false)} aria-label="Close" style={{ background: 'none', border: 'none', color: '#04121a', fontSize: '1.2rem', lineHeight: 1, cursor: 'pointer' }}>&times;</button>
              </div>
              <div style={{ padding: '1.1rem 1.25rem 1.25rem' }}>
                <h3 style={{ margin: '0 0 .2rem', fontFamily: "'Bebas Neue', sans-serif", fontSize: '1.5rem', letterSpacing: '.04em', color: '#fff' }}>How a host books you</h3>
                <p style={{ margin: '0 0 1rem', color: 'var(--muted)', fontSize: '.72rem', lineHeight: 1.5 }}>Change the <span style={{ color: 'var(--neon)' }}>event type</span> and <span style={{ color: 'var(--neon)' }}>times</span> below to see how your price moves. The greyed-out fields are just sample data.</p>
                <div style={{ marginBottom: '.55rem' }}>
                  <div style={editLabel}>Type of event</div>
                  <select value={previewEvent} onChange={(e) => { setPreviewEvent(e.target.value); setPreviewSel(0); }} style={selStyle}>
                    {selectedEventTypes.map((k) => <option key={k} value={k} style={{ background: '#0c0c12' }}>{labelFor(k)}</option>)}
                  </select>
                </div>
                <div style={{ display: 'flex', gap: '.5rem', marginBottom: '.55rem' }}>
                  <div style={{ flex: 1 }}>
                    <div style={editLabel}>Start time</div>
                    <select value={previewStart} onChange={(e) => setPreviewStart(e.target.value)} style={selStyle}>{MOB_TIME_OPTIONS.map((o) => <option key={o.val} value={o.val} style={{ background: '#0c0c12' }}>{o.label}</option>)}</select>
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={editLabel}>End time</div>
                    <select value={previewEnd} onChange={(e) => setPreviewEnd(e.target.value)} style={selStyle}>{MOB_END_TIME_OPTIONS.map((o) => <option key={o.val} value={o.val} style={{ background: '#0c0c12' }}>{o.label}</option>)}</select>
                  </div>
                </div>
                {lockField('Date', 'Saturday, August 15, 2026')}
                {lockField('Venue', '123 Celebration Ave, Your City')}
                {lockField('Your name', 'Jane Doe')}
                {cards.length > 0 && (
                  <div style={{ marginTop: '.8rem' }}>
                    <div className={bookingStyles.packagesLabel}>Select a Package</div>
                    <div className={bookingStyles.packagesGrid}>
                      {cards.map((c) => {
                        const isSel = previewSel === c.i;
                        const hasBody = !!(c.details || c.photos.length);
                        let priceEl: React.ReactNode = null;
                        if (c.reqAll) priceEl = <div className={bookingStyles.packagePriceQuote}>Price on request</div>;
                        else {
                          const cp = calcPrice(c.pkg, previewStart, previewEnd, depositPct, false, '', false);
                          if (cp.isQuote || cp.price == null) { if (c.tiers.length > 0) priceEl = <div className={bookingStyles.packagePriceQuote}>Price on request</div>; }
                          else priceEl = <div className={bookingStyles.packagePrice}>{cur}{cp.price.toLocaleString()}</div>;
                        }
                        return (
                          <div key={c.i} className={`${bookingStyles.packageCard} ${isSel ? bookingStyles.packageCardSelected : ''}`} onClick={() => setPreviewSel(c.i)} role="button">
                            {isSel && <div className={bookingStyles.packageCheck}><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#050507" strokeWidth="3.5"><polyline points="20 6 9 17 4 12" /></svg></div>}
                            <div className={`${bookingStyles.packageHead} ${hasBody ? bookingStyles.packageHeadHasBody : ''}`}>
                              <div className={bookingStyles.packageTitle}>{c.title}</div>
                              {priceEl && <div className={bookingStyles.packagePriceWrap}>{priceEl}</div>}
                            </div>
                            {hasBody && (
                              <div className={`${bookingStyles.packageBody} ${isSel ? bookingStyles.packageBodySelected : ''}`}>
                                <div className={bookingStyles.packageDetails}>{c.details ? <div dangerouslySetInnerHTML={{ __html: c.details }} /> : <div className={bookingStyles.packageDetailsEmpty}>Details available on request</div>}</div>
                                {c.photos.length > 0 && (
                                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                                    {c.photos.map((p, pi) => (
                                      /* eslint-disable-next-line @next/next/no-img-element */
                                      <img key={pi} src={p} alt="" onClick={(e) => { e.stopPropagation(); setPvLb({ photos: c.photos, details: c.details || '', active: pi }); }} style={{ width: 54, height: 54, objectFit: 'cover', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border, rgba(255,255,255,.18))' }} />
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
                {activeAddons.length > 0 && (
                  <div style={{ marginTop: '.9rem' }}>
                    <div className={bookingStyles.packagesLabel}>Add-ons (optional)</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '.5rem' }}>
                      {activeAddons.map(({ a, idx }) => {
                        const on = previewAddons.includes(idx);
                        const price = Number(a.price);
                        return (
                          <div
                            key={idx}
                            role="button"
                            onClick={() => toggleAddon(idx)}
                            style={{
                              display: 'flex', alignItems: 'center', gap: '.7rem',
                              border: `1px solid ${on ? 'var(--neon)' : 'var(--border,rgba(255,255,255,.18))'}`,
                              borderRadius: 8, padding: '.6rem .7rem', cursor: 'pointer',
                              background: on ? 'rgba(0,224,164,.08)' : 'rgba(20,20,28,.4)',
                            }}
                          >
                            <div style={{
                              width: 18, height: 18, flexShrink: 0, borderRadius: 4,
                              border: `1.5px solid ${on ? 'var(--neon)' : 'var(--muted)'}`,
                              background: on ? 'var(--neon)' : 'transparent',
                              display: 'flex', alignItems: 'center', justifyContent: 'center',
                            }}>
                              {on && <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#050507" strokeWidth="3.5"><polyline points="20 6 9 17 4 12" /></svg>}
                            </div>
                            {a.photo && (
                              /* eslint-disable-next-line @next/next/no-img-element */
                              <img src={a.photo} alt="" onClick={(e) => { e.stopPropagation(); setPvLb({ photos: [a.photo as string], details: a.details || '', active: 0 }); }} style={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 6, flexShrink: 0, border: '1px solid var(--border,rgba(255,255,255,.18))' }} />
                            )}
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: '.85rem', color: '#fff', fontWeight: 600 }}>{a.title}</div>
                              {a.details && <div style={{ fontSize: '.72rem', color: 'var(--muted)', lineHeight: 1.35, marginTop: 2, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }} dangerouslySetInnerHTML={{ __html: a.details }} />}
                            </div>
                            <div style={{ fontSize: '.85rem', color: 'var(--neon)', fontWeight: 700, whiteSpace: 'nowrap' }}>
                              {Number.isFinite(price) && price > 0 ? `+${cur}${price.toLocaleString()}` : ''}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
                {summary && (
                  <div className={bookingStyles.priceDisplay}>
                    <div className={bookingStyles.priceLabel}>Estimated Price</div>
                    <div className={summary.quote ? `${bookingStyles.priceValue} ${bookingStyles.priceValueQuote}` : bookingStyles.priceValue}>{summary.quote ? 'Price on Request' : `${cur}${summary.rate.toLocaleString()}`}</div>
                    {!summary.quote && (taxEnabled || depositPct > 0) && (
                      <div style={{ maxWidth: 260, margin: '12px auto 0', textAlign: 'left' }}>
                        {taxEnabled && (<>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '.85rem', color: 'var(--white,#fff)', padding: '3px 0' }}><span>Subtotal</span><span>{cur}{summary.rate.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span></div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '.85rem', color: 'var(--white,#fff)', padding: '3px 0' }}><span>Tax ({taxPct}%)</span><span>{cur}{summary.tax.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span></div>
                        </>)}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: '1.2rem', fontWeight: 800, color: 'var(--neon,#00e0a4)', borderTop: '1px solid var(--border,rgba(255,255,255,.2))', paddingTop: 8, marginTop: 6, paddingBottom: 10, borderBottom: '1px solid var(--border,rgba(255,255,255,.2))', marginBottom: 10 }}><span>Total</span><span>{cur}{summary.total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span></div>
                        {depositPct > 0 && (<>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '.85rem', color: 'var(--white,#fff)', padding: '3px 0' }}><span>Deposit ({depositPct}%)</span><span>{cur}{summary.deposit.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span></div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '.85rem', color: 'var(--white,#fff)', padding: '3px 0' }}><span>Balance due day of event</span><span>{cur}{(summary.total - summary.deposit).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span></div>
                        </>)}
                      </div>
                    )}
                    {!summary.quote && depositPct === 0 && !taxEnabled && <div className={bookingStyles.depositText}>No deposit required</div>}
                  </div>
                )}
                <button type="button" onClick={() => setPreviewOpen(false)} style={{ width: '100%', marginTop: '1.25rem', background: 'transparent', border: '1px solid var(--neon)', color: 'var(--neon)', borderRadius: 6, padding: '.7rem', fontFamily: "'Space Mono', monospace", fontSize: '.65rem', letterSpacing: '.06em', textTransform: 'uppercase', cursor: 'pointer' }}>Close preview</button>
              </div>
            </div>
          </div>
        );
      })()}

      {pvLb && (
        <div className={bookingStyles.photoLightbox} onClick={() => setPvLb(null)}>
          <div className={bookingStyles.photoLightboxInner} onClick={(e) => e.stopPropagation()}>
            <div className={bookingStyles.photoLightboxStage}>
              <div className={bookingStyles.photoLightboxMain}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={pvLb.photos[pvLb.active]} alt="Package preview" className={bookingStyles.photoLightboxImg} />
              </div>
              {pvLb.photos.length > 1 && (
                <div className={bookingStyles.photoLightboxThumbs}>
                  {pvLb.photos.map((u, i) => (
                    <button key={i} type="button" className={`${bookingStyles.photoLightboxThumb} ${i === pvLb.active ? bookingStyles.photoLightboxThumbActive : ''}`} onClick={() => setPvLb((c) => c ? { ...c, active: i } : c)}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={u} alt={`Photo ${i + 1}`} />
                    </button>
                  ))}
                </div>
              )}
            </div>
            {pvLb.details && (<div className={bookingStyles.photoLightboxDetails} dangerouslySetInnerHTML={{ __html: pvLb.details }} />)}
            <button type="button" onClick={() => setPvLb(null)} className={bookingStyles.photoLightboxClose} aria-label="Close">&times;</button>
          </div>
        </div>
      )}
      {confirmDialog}
    </div>
  );
}

// The package list a type offers in the resolved (serialized) model — a
// pulled-out type's own list, else General.
function resolveListFor(ser: MobPackagesIndependent, eventType: string): Pkg[] {
  return ser.overrides[eventType] ?? ser.general;
}
