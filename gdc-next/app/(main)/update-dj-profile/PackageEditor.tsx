'use client';

// PackageEditor — renders one package card. Includes the rich-text
// editor (bold/italic/underline/lists/check-list), pricing inputs
// (4hr/5hr/6hr + overtime), reqAll toggle, setup hours, photo upload,
// and the wedding-only cocktail block.
//
// Faithful port of udjp-booking-mobile.js buildPkgCard / buildCatPane /
// buildPricingSection (lines 382-611).
//
// Photo upload uses the Supabase storage REST API directly with the
// user's access token (matches vanilla approach in handlePkgPhotoUpload).

import { useEffect, useRef, useState } from 'react';
import styles from './updateDjProfile.module.css';
import { createClient } from '@/lib/supabase/client';
import { useConfirm } from '@/components/ConfirmModal';
import type { MobilePackage } from '@/app/(main)/[slug]/bookingSettings';
import { currencySymbol } from '@/lib/constants';
import { isVideoUrl, validateMediaFile } from '@/lib/mediaUrl';

const PKG_SETUP_HOURS = ['1', '2', '3', '4', '5'];

interface Props {
  cat: 'general' | 'wedding' | 'mitzvah';
  idx: number;
  pkg: MobilePackage;
  totalCount: number;             // total packages in this category (for index display + remove gating)
  userId: string;
  onChange: (next: MobilePackage) => void;
  onRemove: () => void;
  // The DJ's chosen currency (booking_settings.rate_currency), passed down
  // from BookingTab so the price fields show the right symbol. Defaults USD.
  currency?: string;
  // When true, PackageEditor renders the inner fields only — no card
  // wrapper, no "Package N" header, no remove button. The parent component
  // is expected to provide those instead. Used by the inner-tabs case in
  // BookingTab when multiple package categories are active.
  hideOwnHeader?: boolean;
  // For wedding/mitzvah editors: the General package's photos at this same
  // index, so the DJ can one-click copy them into this package's slots.
  generalPhotos?: { photo: string; photos: string[] };
  // Field names that failed validation on the last save attempt (e.g.
  // 'title', 'details', 'price4'...). Matching inputs get a red outline.
  errorFields?: string[];
}

export function newMobPackage(): MobilePackage & {
  setupHours?: string;
  cocktailIncluded?: boolean;
  cocktailPrice?: string | number;
} {
  return {
    title: '',
    details: '',
    price4: '',
    price5: '',
    price6: '',
    overtime: '',
    reqAll: false,
    photo: '',
    // Extra fields beyond the public MobilePackage type — used here
    // and persisted to booking_settings.mob_packages.
    ...({
      setupHours: '',
      cocktailIncluded: true,
      cocktailPrice: '',
      // Music For Ceremony — a separate wedding add-on alongside cocktail hour.
      // Included by default; when unchecked the DJ enters a flat ceremony fee.
      ceremonyIncluded: true,
      ceremonyPrice: '',
    } as object),
  };
}

export default function PackageEditor({
  cat, idx, pkg, totalCount, userId, onChange, onRemove, currency, hideOwnHeader, generalPhotos, errorFields,
}: Props) {
  const errSet = new Set(errorFields || []);
  const isWedding = cat === 'wedding';
  const reqAll = !!pkg.reqAll;
  // The symbol the DJ prices in — shown before every price input here.
  const cur = currencySymbol(currency || 'USD');
  const { confirm, confirmDialog } = useConfirm();

  // Rich-text editor — kept uncontrolled (set initial via dangerouslySetInnerHTML
  // then onInput fires onChange with current innerHTML). React doesn't play well
  // with contenteditable as a controlled input — vanilla parity here is also
  // uncontrolled.
  const editorRef = useRef<HTMLDivElement>(null);
  // Track last value we set — when parent passes new pkg.details (e.g. reset),
  // we update the editor without re-rendering on every keystroke.
  const lastSetDetailsRef = useRef<string>('');
  useEffect(() => {
    if (editorRef.current && pkg.details !== lastSetDetailsRef.current) {
      // Only set on initial mount or external reset, not on user input
      if (lastSetDetailsRef.current === '') {
        editorRef.current.innerHTML = pkg.details || '';
        lastSetDetailsRef.current = pkg.details || '';
      }
    }
  }, [pkg.details]);

  function updateField<K extends keyof MobilePackage>(field: K, val: MobilePackage[K]) {
    onChange({ ...pkg, [field]: val });
  }

  // Generic field updater for the extended fields not in MobilePackage
  function updateExtra(field: string, val: unknown) {
    onChange({ ...pkg, [field]: val } as MobilePackage);
  }

  // Rich-text commands — these use the deprecated execCommand API. Vanilla
  // also uses execCommand; modern browsers still support it for now.
  function execCmd(cmd: string) {
    editorRef.current?.focus();
    document.execCommand(cmd, false, undefined);
    // Sync state after the command modifies DOM
    if (editorRef.current) {
      const html = editorRef.current.innerHTML;
      lastSetDetailsRef.current = html;
      updateField('details', html);
    }
  }

  function execCheckList() {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const getContainingUL = (): HTMLUListElement | null => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return null;
      let node: Node | null = sel.anchorNode;
      if (!node) return null;
      if (node.nodeType === 3) node = (node as Text).parentElement;
      while (node && node !== el) {
        if ((node as HTMLElement).tagName === 'UL') return node as HTMLUListElement;
        node = (node as HTMLElement).parentElement;
      }
      return null;
    };
    const existingUL = getContainingUL();
    if (existingUL) {
      if (existingUL.classList.contains('gdj-check-list')) {
        // Already a check-list -> turn the list OFF (back to plain text).
        document.execCommand('insertUnorderedList', false, undefined);
      } else {
        // A plain bullet list -> convert it into a check-list.
        existingUL.classList.add('gdj-check-list');
      }
    } else {
      document.execCommand('insertUnorderedList', false, undefined);
      const newUL = getContainingUL();
      if (newUL) newUL.classList.add('gdj-check-list');
    }
    const html = el.innerHTML;
    lastSetDetailsRef.current = html;
    updateField('details', html);
  }

  // Enter inside a list item: browsers delete an empty item / collapse the whole
  // list. Handle it ourselves — split the current <li> at the caret into a new
  // one — so a list item never disappears on Enter.
  function onEditorKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'Enter' || e.shiftKey) return;
    const el = editorRef.current;
    const sel = window.getSelection();
    if (!el || !sel || sel.rangeCount === 0) return;
    let node: Node | null = sel.anchorNode;
    if (node && node.nodeType === 3) node = (node as Text).parentElement;
    let li: HTMLElement | null = node as HTMLElement | null;
    while (li && li !== el && li.tagName !== 'LI') li = li.parentElement;
    if (!li || li.tagName !== 'LI' || !li.parentElement) return; // not in a list → default
    e.preventDefault();
    const range = sel.getRangeAt(0);
    // Everything from the caret to the end of this <li> moves into the new <li>.
    const after = document.createRange();
    after.selectNodeContents(li);
    after.setStart(range.endContainer, range.endOffset);
    const frag = after.extractContents();
    const newLi = document.createElement('li');
    if (frag.textContent && frag.textContent.length) newLi.appendChild(frag);
    else newLi.appendChild(document.createElement('br'));
    if (!li.textContent || !li.textContent.length) {
      if (!li.querySelector('br')) li.appendChild(document.createElement('br'));
    }
    li.parentElement.insertBefore(newLi, li.nextSibling);
    const r2 = document.createRange();
    r2.setStart(newLi, 0);
    r2.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r2);
    const html = el.innerHTML;
    lastSetDetailsRef.current = html;
    updateField('details', html);
  }

  // ── Photo upload ────────────────────────────────────────────────
  const [uploadStatus, setUploadStatus] = useState<{ kind: 'idle' | 'uploading' | 'done' | 'error'; msg?: string }>({ kind: 'idle' });
  const [showOutsideNote, setShowOutsideNote] = useState(false);

  // Photo slots: index 0 = main `photo` (shown on card); 1-3 = `photos[0..2]`
  // (extra sample photos shown as lightbox thumbnails on the booking side).
  const extraPhotos: string[] = Array.isArray((pkg as { photos?: string[] }).photos)
    ? (pkg as { photos?: string[] }).photos!
    : [];
  function photoAtSlot(slot: number): string | undefined {
    return slot === 0 ? pkg.photo : extraPhotos[slot - 1];
  }
  function setPhotoAtSlot(slot: number, url: string) {
    if (slot === 0) {
      onChange({ ...pkg, photo: url } as MobilePackage);
    } else {
      const next = [...extraPhotos];
      next[slot - 1] = url;
      onChange({ ...pkg, photos: next } as MobilePackage);
    }
  }
  function clearPhotoAtSlot(slot: number) {
    if (slot === 0) {
      onChange({ ...pkg, photo: '' } as MobilePackage);
    } else {
      const next = extraPhotos.filter((_, i) => i !== slot - 1);
      onChange({ ...pkg, photos: next } as MobilePackage);
    }
  }

  async function handlePhotoUpload(e: React.ChangeEvent<HTMLInputElement>, slot: number) {
    const file = e.target.files?.[0];
    // Reset the input so re-picking the same file fires onChange again.
    e.target.value = '';
    if (!file) return;
    // Videos must be MP4 and within the 30 MB cap; images keep existing rules.
    const mediaErr = validateMediaFile(file);
    if (mediaErr) { setUploadStatus({ kind: 'error', msg: '✗ ' + mediaErr }); return; }
    setUploadStatus({ kind: 'uploading', msg: 'Uploading...' });
    try {
      const supabase = createClient();
      const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
      const path = `${userId}/packages/pkg_${cat}_${idx}_${slot}_${Date.now()}.${ext}`;
      const { error: uploadErr } = await supabase.storage
        .from('avatars')
        .upload(path, file, { upsert: true, contentType: file.type || undefined });
      if (uploadErr) throw uploadErr;
      const { data: pubData } = supabase.storage.from('avatars').getPublicUrl(path);
      const publicUrl = `${pubData.publicUrl}?t=${Date.now()}`;
      setPhotoAtSlot(slot, publicUrl);
      setUploadStatus({ kind: 'done', msg: '✓ Uploaded' });
      setTimeout(() => setUploadStatus({ kind: 'idle' }), 3000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed';
      setUploadStatus({ kind: 'error', msg: '✗ ' + msg });
    }
  }

  async function removePhoto(slot: number) {
    const ok = await confirm({
      title: 'Delete this package photo?',
      confirmLabel: 'Delete',
      variant: 'danger',
    });
    if (!ok) return;
    clearPhotoAtSlot(slot);
  }

  // Inner content (everything except the card wrapper + header)
  const inner = (
    <>
      {confirmDialog}
      {/* Title */}
      <div className={styles.pkgFieldGroup}>
        <label className={styles.pkgFieldLabel}>
          Package Title
        </label>
        <input
          type="text"
          placeholder={`Package ${idx + 1}`}
          value={pkg.title || ''}
          onChange={(e) => updateField('title', e.target.value)}
          className={`${styles.pkgInput} ${errSet.has('title') ? styles.pkgFieldError : ''}`}
        />
      </div>

      <div className={styles.pkgDivider} />

      {/* Details (rich text) */}
      <div className={styles.pkgFieldGroup}>
        <label className={styles.pkgFieldLabel}>
          Package Details <span className={styles.pkgFieldRequired}>*</span>
        </label>
        <div className={styles.rteToolbar}>
          <button type="button" onClick={() => execCmd('bold')} className={`${styles.rteBtn} ${styles.rteBtnBold}`}>B</button>
          <button type="button" onClick={() => execCmd('italic')} className={`${styles.rteBtn} ${styles.rteBtnItalic}`}>I</button>
          <button type="button" onClick={() => execCmd('underline')} className={`${styles.rteBtn} ${styles.rteBtnUnder}`}>U</button>
          <span className={styles.rteSeparator} />
          <button type="button" onClick={() => execCmd('insertUnorderedList')} className={styles.rteBtn}>• List</button>
          <button type="button" onClick={execCheckList} className={`${styles.rteBtn} ${styles.rteBtnCheck}`}>✓ List</button>
          <button type="button" onClick={() => execCmd('insertOrderedList')} className={styles.rteBtn}>1. List</button>
        </div>
        <div
          ref={editorRef}
          contentEditable
          className={`${styles.rteEditor} ${errSet.has('details') ? styles.pkgFieldError : ''}`}
          onKeyDown={onEditorKeyDown}
          onInput={(e) => {
            const html = (e.currentTarget as HTMLDivElement).innerHTML;
            lastSetDetailsRef.current = html;
            updateField('details', html);
          }}
          suppressContentEditableWarning
        />
      </div>

      <div className={styles.pkgDivider} />

      {/* Pricing */}
      <div className={styles.pkgFieldGroup}>
        <label className={styles.pkgFieldLabel}>
          Pricing <span className={styles.pkgFieldRequired}>*</span>
        </label>
        {(() => {
          // Tiers come from priceTiers when present; otherwise derive the
          // legacy 4/5/6 rows. Committing writes priceTiers AND keeps
          // price4/5/6 in sync (single onChange) for backward compatibility.
          const tiers: Array<{ hours: number; price: string }> =
            Array.isArray(pkg.priceTiers) && pkg.priceTiers.length
              ? pkg.priceTiers.map((t) => ({ hours: Number(t.hours), price: String(t.price ?? '') }))
              : ([4, 5, 6] as const).map((h) => ({
                  hours: h,
                  price: String((pkg as Record<string, unknown>)[`price${h}`] ?? ''),
                }));
          const commit = (next: Array<{ hours: number; price: string }>) => {
            // Whole hours only, 1-9, no repeats, kept sorted low -> high.
            const seen = new Set<number>();
            const cleaned = next
              .map((t) => ({ hours: Math.max(1, Math.min(9, Math.round(Number(t.hours) || 1))), price: t.price }))
              .filter((t) => (seen.has(t.hours) ? false : (seen.add(t.hours), true)))
              .sort((a, b) => a.hours - b.hours);
            const priceFor = (h: number) => cleaned.find((t) => t.hours === h)?.price ?? '';
            onChange({
              ...pkg,
              priceTiers: cleaned.map((t) => ({ hours: t.hours, price: t.price })),
              price4: priceFor(4),
              price5: priceFor(5),
              price6: priceFor(6),
            } as MobilePackage);
          };
          const usedHours = tiers.map((t) => t.hours);
          const firstFree = [1, 2, 3, 4, 5, 6, 7, 8, 9].find((h) => !usedHours.includes(h));
          return (
            <>
              {(() => {
                const minH = tiers.length ? tiers[0].hours : 0;
                const maxH = tiers.length ? tiers[tiers.length - 1].hours : 0;
                return (
                  <>
                    {!reqAll && minH > 1 && (
                      <div className={styles.priceRow} style={{ marginBottom: '.35rem' }}>
                        <span className={styles.priceRowLabel} aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center', padding: '.4rem .5rem', border: '1px solid transparent', visibility: 'hidden' }}>{minH - 1} Hour Event{isWedding ? ' (Reception)' : ''}</span>
                        <span className={styles.priceCurrency} aria-hidden="true" style={{ visibility: 'hidden' }}>{cur}</span>
                        <button
                          type="button"
                          onClick={() => commit([{ hours: minH - 1, price: '' }, ...tiers])}
                          style={{ background: 'none', border: 'none', color: 'var(--neon)', fontSize: '.78rem', cursor: 'pointer', padding: 0, textDecoration: 'underline', whiteSpace: 'nowrap' }}
                        >
                          + {minH - 1} hour pricing
                        </button>
                      </div>
                    )}
                    {tiers.map((t, i) => (
                      <div key={i} className={styles.priceRow}>
                        <span
                          className={styles.priceRowLabel}
                          style={{ display: 'inline-flex', alignItems: 'center', padding: '.4rem .5rem', borderRadius: 6, background: 'rgba(10,10,16,.9)', border: '1px solid var(--border)' }}
                        >{t.hours} Hour Event{isWedding ? ' (Reception)' : ''}</span>
                        <span className={`${styles.priceCurrency} ${reqAll ? styles.priceCurrencyDisabled : ''}`}>{cur}</span>
                        <input
                          type="number"
                          onWheel={(e) => e.currentTarget.blur()}
                          min={0}
                          placeholder="0"
                          value={t.price}
                          disabled={reqAll}
                          onChange={(e) => commit(tiers.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))}
                          className={`${styles.priceInput} ${(errSet.has('priceTiers') && !(Number(String(t.price ?? '').trim()) > 0)) || errSet.has(`price${t.hours}`) ? styles.pkgFieldError : ''}`}
                        />
                        {!reqAll && tiers.length > 1 && (
                          <button
                            type="button"
                            aria-label={`Remove ${t.hours} hour option`}
                            onClick={() => commit(tiers.filter((_, j) => j !== i))}
                            style={{ background: 'none', border: 'none', color: '#ff5f5f', fontSize: '1.1rem', lineHeight: 1, cursor: 'pointer', padding: '0 .3rem', marginLeft: '.2rem' }}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    ))}
                    {!reqAll && maxH < 9 && (
                      <div className={styles.priceRow} style={{ marginTop: '.35rem' }}>
                        <span className={styles.priceRowLabel} aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center', padding: '.4rem .5rem', border: '1px solid transparent', visibility: 'hidden' }}>{maxH + 1} Hour Event{isWedding ? ' (Reception)' : ''}</span>
                        <span className={styles.priceCurrency} aria-hidden="true" style={{ visibility: 'hidden' }}>{cur}</span>
                        <button
                          type="button"
                          onClick={() => commit([...tiers, { hours: maxH + 1, price: '' }])}
                          style={{ background: 'none', border: 'none', color: 'var(--neon)', fontSize: '.78rem', cursor: 'pointer', padding: 0, textDecoration: 'underline', whiteSpace: 'nowrap' }}
                        >
                          + {maxH + 1} hour pricing
                        </button>
                      </div>
                    )}
                  </>
                );
              })()}
            </>
          );
        })()}

        {/* Req-all toggle — sits directly under the last hour pricing row. */}
        <div className={styles.reqAllRow} style={{ marginTop: '.6rem' }}>
          <label className={styles.reqAllToggle}>
            <input
              type="checkbox"
              checked={reqAll}
              onChange={(e) => updateField('reqAll', e.target.checked)}
            />
            <span className={styles.reqAllLabel}>
              HIDE PRICING — REQUIRE EVENT HOST TO <span className={styles.reqAllHighlight}>REQUEST QUOTE</span>
            </span>
          </label>
          <span
            className={styles.reqAllInfo}
            tabIndex={0}
            role="button"
            aria-label="What does requiring a price request do?"
          >
            ?
            <span className={styles.reqAllTip} role="tooltip">
              When selected, price fields are deactivated. The host selects the
              package they&apos;re interested in and sends you a booking request —
              you then reply with your own custom quote. The package title,
              details, and photos still show normally.
            </span>
          </span>
        </div>

        {/* Overtime */}
        <div className={styles.priceRow} style={{ marginTop: '1.2rem', paddingTop: '1.1rem', borderTop: '1px solid var(--border)' }}>
          <span
            className={styles.priceRowLabel}
            style={{
              display: 'inline-flex', alignItems: 'center',
              background: 'linear-gradient(90deg, #19cdb3 0%, #16bcd0 100%)',
              color: '#03201f', fontWeight: 700, borderRadius: 5,
              padding: '.3rem .5rem', letterSpacing: '.02em',
              ...(reqAll ? { opacity: 0.35 } : null),
            }}
          >
            Overtime Rate
          </span>
          <span className={`${styles.priceCurrency} ${reqAll ? styles.priceCurrencyDisabled : ''}`}>{cur}</span>
          <input
            type="number"
            onWheel={(e) => e.currentTarget.blur()}
            min={0}
            placeholder="0"
            value={String(pkg.overtime ?? '')}
            disabled={reqAll}
            onChange={(e) => updateField('overtime', e.target.value)}
            className={`${styles.priceInput} ${errSet.has('overtime') ? styles.pkgFieldError : ''}`}
          />
          <span className={styles.perHourLabel} style={reqAll ? { opacity: 0.35 } : undefined}>
            Per Hour
          </span>
        </div>

        {/* Divider before the wedding-only cocktail/ceremony blocks. */}
        {!reqAll && isWedding && <div className={styles.pkgDivider} style={{ margin: '1.1rem 0' }} />}

        {/* Cocktail block — WEDDING ONLY. Hidden when reqAll. General and
            Mitzvah packages do not offer a cocktail-hour option. */}
        {!reqAll && isWedding && (
          <div className={styles.cocktailBlock}>
            <div className={styles.cocktailBanner}>Cocktail Hour</div>
            <label className={styles.cocktailRow}>
              <input
                type="checkbox"
                className={styles.cocktailCheckbox}
                checked={(pkg as { cocktailIncluded?: boolean }).cocktailIncluded !== false}
                onChange={(e) => updateExtra('cocktailIncluded', e.target.checked)}
              />
              <span className={styles.cocktailPrompt}>
                Cocktail hour music included in reception price?
              </span>
            </label>
            {(pkg as { cocktailIncluded?: boolean }).cocktailIncluded === false && (
              <div className={styles.cocktailPriceWrap}>
                <span className={styles.priceRowLabel}>Cocktail Hour Price (per hour):</span>
                <span className={styles.priceCurrency}>{cur}</span>
                <input
                  type="number"
                  onWheel={(e) => e.currentTarget.blur()}
                  min={0}
                  placeholder="0"
                  value={String((pkg as { cocktailPrice?: string | number }).cocktailPrice ?? '')}
                  onChange={(e) => updateExtra('cocktailPrice', e.target.value)}
                  className={styles.priceInput}
                />
              </div>
            )}
          </div>
        )}

        {/* Music For Ceremony block — WEDDING ONLY, INDEPENDENT of cocktail hour.
            Hidden when reqAll. Included by default; when unchecked the DJ enters
            a flat ceremony fee that's added to the package price if the host
            wants ceremony music. */}
        {!reqAll && isWedding && (
          <div className={styles.cocktailBlock}>
            <div className={styles.cocktailBanner}>Music For Ceremony</div>
            <label className={styles.cocktailRow}>
              <input
                type="checkbox"
                className={styles.cocktailCheckbox}
                checked={(pkg as { ceremonyIncluded?: boolean }).ceremonyIncluded !== false}
                onChange={(e) => updateExtra('ceremonyIncluded', e.target.checked)}
              />
              <span className={styles.cocktailPrompt}>
                Ceremony music included in reception price?
              </span>
            </label>
            {(pkg as { ceremonyIncluded?: boolean }).ceremonyIncluded === false && (
              <div className={styles.cocktailPriceWrap}>
                <span className={styles.priceRowLabel}>Ceremony Price:</span>
                <span className={styles.priceCurrency}>{cur}</span>
                <input
                  type="number"
                  onWheel={(e) => e.currentTarget.blur()}
                  min={0}
                  placeholder="0"
                  value={String((pkg as { ceremonyPrice?: string | number }).ceremonyPrice ?? '')}
                  onChange={(e) => updateExtra('ceremonyPrice', e.target.value)}
                  className={styles.priceInput}
                />
              </div>
            )}
          </div>
        )}

        {!reqAll && (
          <div style={{ margin: '.4rem 0 0' }}>
            <button
              type="button"
              onClick={() => setShowOutsideNote((v) => !v)}
              style={{ width: '100%', background: 'rgba(10,10,16,.6)', border: '1px solid var(--border)', borderRadius: 8, padding: '.65rem .8rem', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '.5rem', color: 'var(--neon)', fontSize: '.74rem', fontFamily: "'DM Sans', sans-serif", fontWeight: 600, textAlign: 'left' }}
            >
              <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>How is pricing calculated if the hours of the event selected are outside the listed options?</span>
              <span style={{ fontSize: '.8rem', flexShrink: 0 }}>{showOutsideNote ? '▾' : '▸'}</span>
            </button>
            {showOutsideNote && (
              <p style={{ fontSize: '.72rem', lineHeight: 1.5, color: 'var(--muted)', margin: '.4rem 0 0' }}>
                If a host books fewer hours than your shortest option, they&rsquo;re quoted that shortest option&rsquo;s price (rounded up to your nearest rate). If they book more than your longest option, the extra time is charged at your hourly overtime rate.
                <br /><br />
                <span style={{ color: '#fff' }}>Example:</span> you list 4 hours at {cur}500 and 6 hours at {cur}800, with {cur}100/hr overtime. A 3-hour booking is quoted {cur}500 (your 4-hour rate). A 7-hour booking is quoted {cur}900 ({cur}800 plus one hour of overtime).
              </p>
            )}
          </div>
        )}
      </div>

      <div className={styles.pkgDivider} />

      {/* Photos — up to 4 slots. Slot 1 is the main photo shown on the
          package card; slots 2-4 are extra samples shown as thumbnails in
          the booking-form lightbox. */}
      <div className={styles.pkgFieldGroup}>
        <div className={styles.photoHeaderRow}>
          <label className={styles.pkgFieldLabel}>Package Setup Photos</label>
        </div>
        <div className={styles.photoSlotGrid}>
          {/* Filled photos first, as thumbnails. */}
          {[0, 1, 2, 3].map((slot) => {
            const url = photoAtSlot(slot);
            if (!url) return null;
            return (
              <div key={slot} className={styles.photoSlot}>
                <div className={styles.photoPreviewWrap}>
                  {isVideoUrl(url) ? (
                    <video
                      src={url}
                      className={styles.photoSlotImg}
                      muted
                      playsInline
                      controls
                      preload="metadata"
                      // Seek a hair past 0 so the browser paints a real first
                      // frame as the thumbnail instead of a black rectangle.
                      onLoadedMetadata={(e) => { const v = e.currentTarget; try { if (v.currentTime < 0.1) v.currentTime = 0.1; } catch { /* ignore */ } }}
                    />
                  ) : (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img src={url} alt={slot === 0 ? 'Main package photo' : `Package photo ${slot + 1}`} className={styles.photoSlotImg} />
                  )}
                  <div className={styles.photoIconActions}>
                    <label className={styles.photoIconBtn} title="Replace photo or video">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" />
                      </svg>
                      <input type="file" accept="image/*,video/mp4" onChange={(e) => handlePhotoUpload(e, slot)} style={{ display: 'none' }} />
                    </label>
                    <button type="button" onClick={() => removePhoto(slot)} className={styles.photoIconBtn} title="Delete photo">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  </div>
                  {slot === 0 && <span className={styles.photoMainBadge}>Main</span>}
                </div>
              </div>
            );
          })}

          {/* One "add" affordance for the next empty slot, to the right of the
              filled photos. The FIRST add (no photos yet) is a bordered box
              with a hint; subsequent adds are just a bare "+". Hidden once all
              4 slots are filled. */}
          {(() => {
            const nextSlot = [0, 1, 2, 3].find((s) => !photoAtSlot(s));
            if (nextSlot === undefined) return null; // all 4 filled
            const isFirst = nextSlot === 0;
            return (
              <div className={styles.photoSlot}>
                {isFirst ? (
                  <label className={styles.photoSlotEmpty}>
                    <input type="file" accept="image/*,video/mp4" onChange={(e) => handlePhotoUpload(e, nextSlot)} style={{ display: 'none' }} />
                    <span className={styles.photoSlotPlus}>+</span>
                    <span className={styles.photoSlotHint}>Add photo or video</span>
                    <span className={styles.photoSlotSize}>Image or MP4 · 30MB</span>
                  </label>
                ) : (
                  <label className={styles.photoSlotAddBare} title="Add photo or video">
                    <input type="file" accept="image/*,video/mp4" onChange={(e) => handlePhotoUpload(e, nextSlot)} style={{ display: 'none' }} />
                    <span className={styles.photoSlotPlusBare}>+</span>
                  </label>
                )}
              </div>
            );
          })()}
        </div>
        <div className={styles.photoAreaHint}>Add up to 4 photos or videos (MP4, 30MB each)</div>
        {uploadStatus.kind !== 'idle' && (
          <div
            className={`${styles.uploadStatus} ${
              uploadStatus.kind === 'uploading' ? styles.uploadStatusUploading
                : uploadStatus.kind === 'done' ? styles.uploadStatusDone
                : styles.uploadStatusError
            }`}
          >
            {uploadStatus.msg}
          </div>
        )}
      </div>
    </>
  );

  if (hideOwnHeader) {
    return inner;
  }

  return (
    <div className={styles.pkgCard}>
      <div className={styles.pkgHeader}>
        <div className={styles.pkgHeaderTitle}>Package {idx + 1}</div>
        {totalCount > 1 && (
          <button
            type="button"
            onClick={onRemove}
            className={styles.pkgRemoveBtn}
            title="Remove package"
          >
            ✕
          </button>
        )}
      </div>
      {inner}
    </div>
  );
}
