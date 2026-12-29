'use client';

// BookingBot — the booker-facing chat helper on a DJ's public profile.
//
// Answers a potential client's questions, quotes a price RANGE from the DJ's
// packages/rate, and collects booking details. After a few free messages an
// anonymous visitor hits a wall asking them to create an account to keep going
// (enforced server-side; here we just render the CTA). Mounted by ProfileView
// only when the server says this DJ is eligible (Premium Pro+, bot on).

import { useEffect, useRef, useState } from 'react';
import styles from './bookingBot.module.css';
import { saveBookingPrefill } from '@/lib/bookingPrefill';
import HelperMascot, { useMascotLauncherSize } from '@/components/HelperMascot';

type Msg = { role: 'user' | 'assistant'; content: string };

// A URL rendered as a tap-to-copy chip — clicking copies the link to the
// clipboard and briefly confirms, instead of navigating the booker away.
function CopyLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ }
      }}
      title="Copy link"
      style={{ background: 'transparent', border: 'none', padding: 0, margin: 0, font: 'inherit', color: 'var(--neon,#00e0a4)', textDecoration: 'underline', cursor: 'pointer', wordBreak: 'break-all', display: 'inline' }}
    >
      {url}{copied ? ' ✓ copied' : ' ⧉'}
    </button>
  );
}

// Replace bare URLs in a message with a tap-to-copy chip. Trailing sentence
// punctuation is kept out of the copied URL.
function linkify(s: string): React.ReactNode {
  const parts = s.split(/(https?:\/\/[^\s]+)/g);
  return parts.map((part, i) => {
    if (!/^https?:\/\//.test(part)) return part;
    const m = part.match(/^(.*?)([.,!?)]*)$/s);
    const url = m ? m[1] : part;
    const tail = m ? m[2] : '';
    return (
      <span key={i}>
        <CopyLink url={url} />
        {tail}
      </span>
    );
  });
}

// One saved conversation PER DJ (keyed by slug) so a booker who browses from
// profile to profile keeps each chat separately and can come back to reread.
// sessionStorage: survives close/reopen + navigation, clears when the tab closes.
const storeKey = (slug: string) => `gdc_bookingbot_${slug}`;
function loadSaved(slug: string): Msg[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.sessionStorage.getItem(storeKey(slug));
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

// Remember (per DJ, for the tab session) that the booker already submitted a
// request, so the Start link stays in its done state on reopen.
const flagKey = (slug: string, k: string) => `gdc_bookingbot_${k}_${slug}`;
function loadFlag(slug: string, k: string): boolean {
  if (typeof window === 'undefined') return false;
  try { return window.sessionStorage.getItem(flagKey(slug, k)) === '1'; } catch { return false; }
}
function saveFlag(slug: string, k: string): void {
  try { window.sessionStorage.setItem(flagKey(slug, k), '1'); } catch { /* ignore */ }
}
// Which specific "Message the DJ" prompts have been sent (keyed by the message
// index they're attached to) — so a NEW ask-DJ prompt gets a fresh button
// instead of inheriting a past "sent" note.
function loadSentMsgs(slug: string): number[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.sessionStorage.getItem(flagKey(slug, 'msgset'));
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((n) => typeof n === 'number') : [];
  } catch { return []; }
}
function saveSentMsgs(slug: string, set: Set<number>): void {
  try { window.sessionStorage.setItem(flagKey(slug, 'msgset'), JSON.stringify([...set])); } catch { /* ignore */ }
}

export default function BookingBot({ slug, djName }: { slug: string; djName: string | null }) {
  const [open, setOpen] = useState(false);
  // After the first open, the X folds the chat into a small reopenable bar
  // instead of reverting to the mascot character.
  const [folded, setFolded] = useState(false);
  // On phones, start in the small folded bar rather than the full-size mascot —
  // the character takes up too much of a narrow screen. Desktop keeps the mascot.
  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches) {
      setFolded(true);
    }
  }, []);
  const launcherSize = useMascotLauncherSize(112, 76);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [prepping, setPrepping] = useState(false);
  const [messages, setMessages] = useState<Msg[]>(() => loadSaved(slug));
  // Done states: the request was actually submitted / a message was actually
  // sent (fired by the booking form + compose modal, not just a click).
  const [requestSent, setRequestSent] = useState(() => loadFlag(slug, 'reqsent'));
  // Set of message indices whose "Message the DJ" prompt has been sent.
  const [sentMsgs, setSentMsgs] = useState<Set<number>>(() => new Set(loadSentMsgs(slug)));
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // If this widget is reused for a different DJ, load that DJ's saved chat + flags.
  useEffect(() => {
    setMessages(loadSaved(slug));
    setRequestSent(loadFlag(slug, 'reqsent'));
    setSentMsgs(new Set(loadSentMsgs(slug)));
  }, [slug]);

  // Listen for the real completion signals from the booking form / compose modal.
  useEffect(() => {
    const onBooked = (e: Event) => {
      if ((e as CustomEvent).detail?.slug && (e as CustomEvent).detail.slug !== slug) return;
      saveFlag(slug, 'reqsent');
      setRequestSent(true);
    };
    const onMessaged = (e: Event) => {
      const d = (e as CustomEvent).detail || {};
      if (d.slug && d.slug !== slug) return;
      const id = typeof d.askId === 'number' ? d.askId : -1;
      setSentMsgs((prev) => {
        const next = new Set(prev);
        next.add(id);
        saveSentMsgs(slug, next);
        return next;
      });
    };
    window.addEventListener('gdc:booking-submitted', onBooked as EventListener);
    window.addEventListener('gdc:message-sent', onMessaged as EventListener);
    return () => {
      window.removeEventListener('gdc:booking-submitted', onBooked as EventListener);
      window.removeEventListener('gdc:message-sent', onMessaged as EventListener);
    };
  }, [slug]);

  // Persist this DJ's conversation under its own key.
  useEffect(() => {
    try { window.sessionStorage.setItem(storeKey(slug), JSON.stringify(messages.slice(-40))); } catch { /* ignore */ }
  }, [slug, messages]);

  const name = (djName || 'this DJ').trim();
  const greeting = `Hi! I can answer questions about booking ${name}, give you a ballpark price, and get your booking request started. What's your event?`;

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages, busy, open, locked]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 50);
  }, [open]);

  const openSignup = () => {
    window.dispatchEvent(new CustomEvent('gdc:open-auth', { detail: { mode: 'signup' } }));
  };

  const send = async () => {
    const text = input.trim();
    if (!text || busy || locked) return;
    const next: Msg[] = [...messages, { role: 'user', content: text }];
    setMessages(next);
    setInput('');
    setBusy(true);
    try {
      const r = await fetch('/api/booking-bot', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slug, messages: next }),
      });
      const j = await r.json().catch(() => ({}));
      if (j?.locked) {
        setLocked(true);
        setMessages((m) => [...m, { role: 'assistant', content: String(j.reply || 'Create a free account to keep chatting.') }]);
      } else {
        const reply = r.ok && j?.reply ? String(j.reply) : (j?.error ? String(j.error) : 'Something went wrong. Please try again.');
        setMessages((m) => [...m, { role: 'assistant', content: reply }]);
      }
    } catch {
      setMessages((m) => [...m, { role: 'assistant', content: 'Connection problem — please try again.' }]);
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  };

  // The "Start my booking request" button appears only once the chat is actually
  // about booking — the bot emits [[START_BOOKING]] when the booker has shown
  // intent and given an event type or date. Anchor the button to the FIRST
  // message carrying that marker so it lives in the flow and scrolls with it.
  const [startAnchor, setStartAnchor] = useState<number | null>(null);
  useEffect(() => {
    if (startAnchor !== null || locked) return;
    const idx = messages.findIndex((m) => m.role === 'assistant' && m.content.includes('[[START_BOOKING]]'));
    if (idx >= 0) setStartAnchor(idx);
  }, [startAnchor, locked, messages]);
  // A new DJ's chat resets the anchor.
  useEffect(() => { setStartAnchor(null); }, [slug]);

  // Pull what the bot collected into a prefill, then open the real booking
  // request form (the Booking tab) pre-filled for the client to review + submit.
  const startRequest = async () => {
    if (prepping) return;
    setPrepping(true);
    try {
      const r = await fetch('/api/booking-bot/draft', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slug, messages }),
      });
      const j = await r.json().catch(() => ({}));
      const d = (j && j.draft) || {};
      saveBookingPrefill({
        slug,
        eventType: d.eventType, eventTypeKey: d.eventTypeKey, eventSubType: d.eventSubType,
        date: d.date, startTime: d.startTime, endTime: d.endTime,
        venueName: d.venueName, venueAddress: d.venueAddress,
        fullName: d.fullName, email: d.email, phone: d.phone, notes: d.notes,
        ts: Date.now(),
      });
    } catch {
      // Even if extraction fails, still take them to the form.
      saveBookingPrefill({ slug, ts: Date.now() });
    } finally {
      setPrepping(false);
      setOpen(false);
      window.dispatchEvent(new CustomEvent('gdc:open-booking', { detail: { slug } }));
    }
  };

  // Re-open the booking form from the "already started" note — the prefill is
  // already saved, so this just closes the chat and fires the open event again.
  // Without this the hand-off note was dead text with nothing to click.
  const goToForm = () => {
    setOpen(false);
    window.dispatchEvent(new CustomEvent('gdc:open-booking', { detail: { slug } }));
  };

  return (
    <>
      {!open && !folded && (
        <div
          style={{ position: 'fixed', right: 20, bottom: 24, zIndex: 1200, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 7 }}
        >
          <button
            className="gdcMascotLauncher"
            onClick={() => setOpen(true)}
            aria-label="Assistant"
            style={{ position: 'static', background: 'transparent', border: 'none', boxShadow: 'none', padding: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1, cursor: 'pointer' }}
          >
            <HelperMascot variant="booking" size={launcherSize} title="Booking helper" />
            <span style={{ color: '#8b6cff', fontWeight: 700, fontSize: 13, letterSpacing: .2, textShadow: '0 0 8px rgba(139,108,255,.55)', fontFamily: 'inherit' }}>Booking</span>
          </button>
          {/* Clicking (or focusing) this field opens the full chat — a one-click
              way in, same as the mascot. */}
          <input
            readOnly
            placeholder="Ask about booking…"
            aria-label="Open booking chat"
            onFocus={() => setOpen(true)}
            onClick={() => setOpen(true)}
            style={{ width: 170, maxWidth: 'calc(100vw - 40px)', padding: '9px 14px', borderRadius: 999, border: '1px solid rgba(139,108,255,.5)', background: '#0c0c11', color: '#e4dcff', fontSize: 13, fontFamily: 'inherit', cursor: 'pointer', textAlign: 'center', boxShadow: '0 8px 24px rgba(0,0,0,.45)' }}
          />
        </div>
      )}

      {!open && folded && (
        // Docked against the right "wall" like Spotify's mini-player — a thin
        // tab tucked to the edge that you pull out (tap) to open the chat, so it
        // sits clear of on-screen action buttons instead of over them.
        <button
          onClick={() => setOpen(true)}
          aria-label="Open booking chat"
          style={{ position: 'fixed', right: 0, bottom: '32%', zIndex: 1200, display: 'flex', alignItems: 'center', gap: 4, padding: '9px 6px 9px 10px', borderTopLeftRadius: 100, borderBottomLeftRadius: 100, borderTopRightRadius: 0, borderBottomRightRadius: 0, border: '1px solid rgba(139,108,255,.5)', borderRight: 'none', background: '#0c0c11', color: '#e4dcff', cursor: 'pointer', boxShadow: '-4px 6px 20px rgba(0,0,0,.5)', fontFamily: 'inherit' }}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#8b6cff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
          <HelperMascot variant="booking" size={28} title="Booking helper" />
        </button>
      )}

      {open && (
        <div className={styles.panel} role="dialog" aria-label="Booking assistant">
          <div className={styles.head}>
            <div className={styles.title}>
              <HelperMascot variant="booking" size={30} title="Booking helper" style={{ marginRight: 2 }} />
              Booking {name}
            </div>
            <button className={styles.close} onClick={() => { setOpen(false); setFolded(true); }} aria-label="Close">&times;</button>
          </div>

          <div className={styles.body} ref={scrollRef}>
            <div className={`${styles.msg} ${styles.bot}`}>{greeting}</div>
            {messages.map((m, i) => {
              // The bot appends [[ASK_DJ]] when it can't answer a question about
              // the DJ. Strip it from the text and show a "Message the DJ" button.
              const askDj = m.role === 'assistant' && m.content.includes('[[ASK_DJ]]');
              // The bot appends [[REQUEST_CALL]] (only when the DJ said they're
              // open to it) so the booker can message a call/Zoom request.
              const reqCall = m.role === 'assistant' && m.content.includes('[[REQUEST_CALL]]');
              let text = m.content
                .replace(/\[\[ASK_DJ\]\]/g, '')
                .replace(/\[\[REQUEST_CALL\]\]/g, '')
                .replace(/\[\[START_BOOKING\]\]/g, '')
                .trim();
              // Safety net: the bot is told to write plain text, but strip any
              // stray markdown emphasis so **bold**/__bold__ never shows literally.
              if (m.role === 'assistant') {
                text = text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1');
              }
              return (
                <div key={i}>
                  <div className={`${styles.msg} ${m.role === 'user' ? styles.user : styles.bot}`}>{linkify(text)}</div>
                  {askDj && (sentMsgs.has(i) ? (
                    <span className={styles.sentNote}>✓ Your message was sent to {name} — they&apos;ll get back to you directly.</span>
                  ) : (
                    <button
                      className={styles.cta}
                      onClick={() => {
                        setOpen(false);
                        // Prefill the message to the DJ with the booker's own
                        // question (the most recent thing they asked) plus the
                        // assistant's reply, so they don't retype it.
                        const question = [...messages].slice(0, i).reverse()
                          .find((x) => x.role === 'user')?.content?.trim() || '';
                        const subject = question
                          ? `Question about booking: ${question.slice(0, 60)}`
                          : `Question about booking ${name}`;
                        const bodyParts = [];
                        if (question) bodyParts.push(`My question: ${question}`);
                        bodyParts.push(`(Asked through your booking assistant on your profile.)`);
                        const body = bodyParts.join('\n\n');
                        window.dispatchEvent(new CustomEvent('gdc:open-compose', { detail: { slug, subject, body, askId: i } }));
                      }}
                    >
                      Message {name} →
                    </button>
                  ))}
                  {/* Call/Zoom request — only shown when the DJ opted in and the
                      bot emitted [[REQUEST_CALL]]. Opens the same compose box,
                      prefilled as a call/Zoom request. */}
                  {reqCall && (sentMsgs.has(i) ? (
                    <span className={styles.sentNote}>✓ Your request was sent to {name} — they&apos;ll reach out to set up a call.</span>
                  ) : (
                    <button
                      className={styles.cta}
                      onClick={() => {
                        setOpen(false);
                        const subject = `Call / Zoom request before booking ${name}`;
                        const body = [
                          `I'd like to set up a quick call or Zoom to talk through my event before booking.`,
                          `(Requested through your booking assistant on your profile.)`,
                        ].join('\n\n');
                        window.dispatchEvent(new CustomEvent('gdc:open-compose', { detail: { slug, subject, body, askId: i } }));
                      }}
                    >
                      Request a call or Zoom →
                    </button>
                  ))}
                  {/* Hand-off link, anchored to this message so it scrolls with
                      the conversation instead of pinning to the bottom. */}
                  {!locked && startAnchor === i && (
                    requestSent ? (
                      <button className={styles.startBtn} onClick={goToForm}>
                        ✓ Request started for {name} — review &amp; submit it on the form →
                      </button>
                    ) : (
                      <button className={styles.startBtn} onClick={startRequest} disabled={prepping}>
                        {prepping ? 'Preparing…' : 'Start my booking request →'}
                      </button>
                    )
                  )}
                </div>
              );
            })}
            {busy && <div className={`${styles.msg} ${styles.bot} ${styles.typing}`}>…</div>}
            {locked && (
              <button className={styles.cta} onClick={openSignup}>Create a free account</button>
            )}
          </div>

          {!locked && (
            <div className={styles.foot}>
              <textarea
                ref={inputRef}
                className={styles.input}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder="Type your question…"
                rows={1}
                maxLength={1500}
              />
              <button className={styles.send} onClick={send} disabled={busy || !input.trim()} aria-label="Send">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" />
                </svg>
              </button>
            </div>
          )}
          <div className={styles.disclaimer}>Gives estimates · the DJ confirms every booking</div>
        </div>
      )}
    </>
  );
}
