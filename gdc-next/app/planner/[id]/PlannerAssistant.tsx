'use client';

// PlannerAssistant — a floating helper for the HOST filling out their Planner &
// Playlist. It knows this planner's fields and the event type (server-side) and
// walks the host through answering each question. Self-contained inline styles
// so it sits cleanly on either planner theme (dark or light). It only advises —
// the host still types their answers into the form itself.
//
// SONG SUGGESTIONS are plain text here — the chat names song ideas, and the
// playable 30-second previews live on the planner FORM's song picker (where the
// host actually adds songs). So the chat stays a conversation, not a jukebox.
// Any stray [[SONG]]/[[SIMILAR]] marker the model emits is flattened to text.

import { useState, useRef, useEffect } from 'react';
import HelperMascot, { useMascotLauncherSize } from '@/components/HelperMascot';

type Msg = { role: 'user' | 'assistant'; content: string };

const GREETING =
  "Hi! I can help you fill out your planner. Not sure what to put for a question, or want song ideas for your event? Just ask — like “what should I put for must-play songs?”";

// The model may still drop markers like [[SONG: Title — Artist]] or
// [[SIMILAR: Artist]]. There are no cards in the chat anymore, so just turn a
// marker into readable text (the song title / "artists like X") inline.
const MARKER_RE = /\[\[(SONG|SIMILAR):\s*([^\]]+?)\s*\]\]/g;

function flattenMarkers(content: string): string {
  return content
    .replace(MARKER_RE, (_full, kind: string, body: string) =>
      kind === 'SIMILAR' ? `artists like ${body.trim()}` : body.trim(),
    )
    // Markers often sat on their own line; collapse the blank lines that leaves.
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export default function PlannerAssistant({
  plannerId,
  accent = '#1f9e74',
}: {
  plannerId: string;
  accent?: string;
}) {
  const [open, setOpen] = useState(false);
  // After the first open, the X folds the chat into a reopenable bar instead
  // of reverting to the mascot character.
  const [folded, setFolded] = useState(false);
  // On phones, start in the small folded bar rather than the full-size mascot —
  // the character takes up too much of a narrow screen. Desktop keeps the mascot.
  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches) {
      setFolded(true);
    }
  }, []);
  const launcherSize = useMascotLauncherSize(112, 76);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [msgs, open, busy]);

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    setError(null);
    const next: Msg[] = [...msgs, { role: 'user', content: text }];
    setMsgs(next);
    setInput('');
    setBusy(true);
    try {
      const res = await fetch('/api/planner-assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plannerId, messages: next }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'The helper is unavailable right now.');
      setMsgs((prev) => [...prev, { role: 'assistant', content: String(data.reply || '') }]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  if (!open && folded) {
    return (
      // Docked against the right "wall" like Spotify's mini-player — a thin
      // tab tucked to the edge that you pull out (tap) to open the chat, so it
      // sits clear of on-screen action buttons instead of over them.
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open the planner chat"
        style={{
          position: 'fixed', right: 0, bottom: '32%', zIndex: 4000,
          display: 'flex', alignItems: 'center', gap: 4,
          padding: '9px 6px 9px 10px', cursor: 'pointer',
          borderTopLeftRadius: 100, borderBottomLeftRadius: 100, borderTopRightRadius: 0, borderBottomRightRadius: 0,
          border: '1px solid rgba(0,224,164,.5)', borderRight: 'none', background: '#0e0e14', color: '#d6fff2',
          boxShadow: '-4px 6px 20px rgba(0,0,0,.5)', fontFamily: 'inherit',
        }}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#00e0a4" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
        <HelperMascot variant="planner" size={28} title="Planner helper" />
      </button>
    );
  }

  if (!open) {
    return (
      <div style={{ position: 'fixed', right: 18, bottom: 22, zIndex: 4000, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 7 }}>
        <button
          type="button"
          className="gdcMascotLauncher"
          onClick={() => setOpen(true)}
          aria-label="Open the planner assistant"
          style={{
            position: 'static',
            display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1,
            padding: 0, border: 'none', cursor: 'pointer',
            background: 'transparent', boxShadow: 'none', fontFamily: 'inherit',
          }}
        >
          <HelperMascot variant="planner" size={launcherSize} title="Planner helper" />
          <span style={{ color: '#00e0a4', fontWeight: 700, fontSize: 13, letterSpacing: .2, textShadow: '0 0 8px rgba(0,224,164,.5)' }}>Planner</span>
        </button>
        {/* Clicking (or focusing) this field opens the full chat — a one-click
            way in, same as the mascot. */}
        <input
          readOnly
          placeholder="Ask about your planner…"
          aria-label="Open the planner chat"
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          style={{ width: 170, maxWidth: 'calc(100vw - 36px)', padding: '9px 14px', borderRadius: 999, border: '1px solid rgba(0,224,164,.5)', background: '#0e0e14', color: '#d6fff2', fontSize: 13, fontFamily: 'inherit', cursor: 'pointer', textAlign: 'center', boxShadow: '0 8px 24px rgba(0,0,0,.45)' }}
        />
      </div>
    );
  }

  return (
    <div
      style={{
        position: 'fixed', right: 18, bottom: 18, zIndex: 4000,
        width: 'min(380px, calc(100vw - 24px))', height: 'min(540px, 72dvh)',
        display: 'flex', flexDirection: 'column',
        background: '#15151c', color: '#f0f0f8', borderRadius: 16, overflow: 'hidden',
        boxShadow: '0 16px 48px rgba(0,0,0,.5)', border: '1px solid rgba(255,255,255,.08)',
        fontFamily: 'inherit',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', background: '#0e0e14', borderBottom: '1px solid rgba(255,255,255,.07)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 14 }}>
          <HelperMascot variant="planner" size={28} title="Planner helper" />
          Planner Assistant
        </div>
        <button type="button" onClick={() => { setOpen(false); setFolded(true); }} aria-label="Close" style={{ background: 'none', border: 'none', color: '#9aa0b4', fontSize: 18, cursor: 'pointer', lineHeight: 1 }}>✕</button>
      </div>

      <div ref={scrollRef} style={{ flex: 1, overflowY: 'auto', padding: '14px 14px 4px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ alignSelf: 'flex-start', maxWidth: '88%', background: '#23232e', borderRadius: 12, padding: '10px 13px', fontSize: 13.5, lineHeight: 1.55, color: '#d7d7e2' }}>
          {GREETING}
        </div>
        {msgs.map((m, i) => {
          if (m.role === 'user') {
            return (
              <div key={i} style={{ alignSelf: 'flex-end', maxWidth: '88%', background: accent, color: '#fff', borderRadius: 12, padding: '10px 13px', fontSize: 13.5, lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>
                {m.content}
              </div>
            );
          }
          // Assistant: plain prose. Song ideas are text; previews live on the form.
          const text = flattenMarkers(m.content);
          return (
            <div key={i} style={{ alignSelf: 'flex-start', maxWidth: '92%', background: '#23232e', color: '#d7d7e2', borderRadius: 12, padding: '10px 13px', fontSize: 13.5, lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>
              {text}
            </div>
          );
        })}
        {busy && (
          <div style={{ alignSelf: 'flex-start', background: '#23232e', borderRadius: 12, padding: '10px 13px', fontSize: 13.5, color: '#9aa0b4' }}>Thinking…</div>
        )}
        {/* One-time disclaimer, shown once the helper has answered — so the host
            knows the suggestions are the platform's, not the DJ's. */}
        {msgs.some((m) => m.role === 'assistant') && (
          <div style={{ alignSelf: 'center', textAlign: 'center', maxWidth: '94%', color: '#8a8fa3', fontSize: 11, lineHeight: 1.5, padding: '2px 4px' }}>
            ℹ️ Suggestions and responses here are powered by Global DJ Connect and are not influenced by the DJ you&apos;ve booked.
          </div>
        )}
        {error && (
          <div style={{ alignSelf: 'flex-start', maxWidth: '88%', background: '#3a1f24', color: '#f3b9c1', borderRadius: 12, padding: '10px 13px', fontSize: 13 }}>{error}</div>
        )}
      </div>

      <div style={{ display: 'flex', gap: 8, padding: 12, borderTop: '1px solid rgba(255,255,255,.07)' }}>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
          placeholder="Ask about any question…"
          style={{ flex: 1, background: '#0e0e14', border: '1px solid rgba(255,255,255,.12)', borderRadius: 10, color: '#fff', padding: '10px 12px', fontSize: 13.5, outline: 'none', fontFamily: 'inherit' }}
        />
        <button
          type="button"
          onClick={send}
          disabled={busy || !input.trim()}
          style={{ background: accent, border: 'none', borderRadius: 10, color: '#fff', padding: '0 14px', fontWeight: 700, fontSize: 13.5, cursor: busy || !input.trim() ? 'default' : 'pointer', opacity: busy || !input.trim() ? 0.6 : 1 }}
        >
          Send
        </button>
      </div>
    </div>
  );
}
