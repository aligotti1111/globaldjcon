'use client';

// HelperMascot — the animated floating-robot characters used by the three
// in-app helpers. One component, three variants, any size:
//
//   assistant — blue, support headset + chat-bubble chest (the DJ ask-me bot)
//   booking   — purple, headset + clipboard it writes on with a pen
//   planner   — green, headphones + music-note chest
//
// The SAME mascot is used as the floating launcher (large) AND, at a small
// size, docked into the open chat panel's header — so it shrinks in place
// instead of disappearing. Pass `size` (the rendered HEIGHT in px); the width
// follows the viewBox aspect. All motion is CSS, so it stops for anyone who
// asks for reduced motion.

import { useEffect, useState, type CSSProperties } from 'react';

export type MascotVariant = 'assistant' | 'booking' | 'planner';

// Floating-launcher size that shrinks on narrow (mobile) viewports. Returns the
// desktop size until mounted, so SSR/first paint stays stable. Defaults: 92 on
// desktop, 60 on phones (<=640px).
export function useMascotLauncherSize(desktop = 92, mobile = 60): number {
  const [size, setSize] = useState(desktop);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)');
    const apply = () => setSize(mq.matches ? mobile : desktop);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [desktop, mobile]);
  return size;
}

const C: Record<MascotVariant, { line: string; body: string; screen: string; arm: string }> = {
  assistant: { line: '#3b82f6', body: '#0f1b30', screen: '#091320', arm: '#12243f' },
  booking: { line: '#8b6cff', body: '#1a1338', screen: '#120c2b', arm: '#241a4d' },
  planner: { line: '#00e0a4', body: '#0c2b25', screen: '#071a16', arm: '#0e3b33' },
};

// Scoped CSS — unique animation names so multiple mascots on a page never clash
// with each other or the host app. Rendered once per mascot (harmless dupes).
const CSS = `
@keyframes gdcMFloat{0%,100%{transform:translateY(0)}50%{transform:translateY(-6px)}}
@keyframes gdcMBlink{0%,91%,100%{transform:scaleY(1)}95%{transform:scaleY(.08)}}
@keyframes gdcMPen{0%,100%{transform:rotate(0)}50%{transform:rotate(-7deg)}}
@keyframes gdcMPulse{0%,100%{opacity:.5}50%{opacity:1}}
@keyframes gdcMBop{0%,100%{transform:translateY(0)}35%{transform:translateY(-13px)}70%{transform:translateY(-4px)}}
.gdcMascotLauncher{transition:transform .15s ease}
.gdcMascotLauncher:hover{animation:gdcMBop .55s ease-in-out infinite}
.gdcM-float{animation:gdcMFloat 3s ease-in-out infinite;transform-origin:center}
.gdcM-eye{animation:gdcMBlink 4.2s infinite;transform-box:fill-box;transform-origin:center}
.gdcM-eye2{animation:gdcMBlink 4.2s infinite .25s;transform-box:fill-box;transform-origin:center}
.gdcM-pen{animation:gdcMPen 1.9s ease-in-out infinite;transform-box:fill-box;transform-origin:bottom center}
.gdcM-dot{animation:gdcMPulse 1.4s ease-in-out infinite}
@media (prefers-reduced-motion:reduce){.gdcM-float,.gdcM-eye,.gdcM-eye2,.gdcM-pen,.gdcM-dot,.gdcMascotLauncher:hover{animation:none}}
`;

export default function HelperMascot({
  variant,
  size = 48,
  title,
  style,
  className,
}: {
  variant: MascotVariant;
  /** Rendered height in px. Width follows the aspect automatically. */
  size?: number;
  title?: string;
  style?: CSSProperties;
  className?: string;
}) {
  const c = C[variant];
  const w = (size * 104) / 196;

  return (
    <svg
      height={size}
      width={w}
      viewBox="286 26 104 196"
      role="img"
      aria-label={title || `${variant} helper`}
      className={className}
      style={style}
    >
      <style>{CSS}</style>
      <g className="gdcM-float">
        {/* legs */}
        <rect x="316" y="182" width="18" height="30" rx="9" fill={c.body} stroke={c.line} strokeWidth="2.5" />
        <rect x="346" y="182" width="18" height="30" rx="9" fill={c.body} stroke={c.line} strokeWidth="2.5" />
        {/* torso */}
        <rect x="304" y="122" width="72" height="66" rx="20" fill={c.body} />
        <rect x="304" y="122" width="72" height="66" rx="20" fill="none" stroke={c.line} strokeWidth="2.5" />

        {variant === 'booking' ? (
          <BookingBody c={c} />
        ) : (
          <SimpleArms c={c} />
        )}

        {/* head — booking bows to read its clipboard; others look ahead */}
        <g transform={variant === 'booking' ? 'rotate(-11 340 88)' : ''}>
          <rect x="304" y="60" width="72" height="54" rx="22" fill={c.body} />
          <rect x="304" y="60" width="72" height="54" rx="22" fill="none" stroke={c.line} strokeWidth="2.5" />
          <rect x="314" y="80" width="52" height="27" rx="11" fill={c.screen} />
          <circle className="gdcM-eye" cx="328" cy="96" r="5" fill={c.line} />
          <circle className="gdcM-eye2" cx="352" cy="96" r="5" fill={c.line} />
          <path d="M332 103q8 3 16 0" fill="none" stroke={c.line} strokeWidth="2.5" strokeLinecap="round" />

          {variant === 'assistant' && <Headset c={c} mic />}
          {variant === 'booking' && <Headset c={c} mic />}
          {variant === 'planner' && <Headphones c={c} />}
        </g>

        {/* antenna (straight up unless the head is bowed) */}
        {variant === 'booking' ? (
          <>
            <line x1="336" y1="62" x2="333" y2="37" stroke={c.line} strokeWidth="2.5" />
            <circle cx="332" cy="33" r="4.5" fill={c.line} />
          </>
        ) : (
          <>
            <line x1="340" y1="60" x2="340" y2="36" stroke={c.line} strokeWidth="2.5" />
            <circle cx="340" cy="32" r="4.5" fill={c.line} />
          </>
        )}

        {variant === 'assistant' && <ChatBubble c={c} />}
        {variant === 'planner' && <MusicNote c={c} />}
      </g>
    </svg>
  );
}

function SimpleArms({ c }: { c: { arm: string } }) {
  return (
    <>
      <rect x="292" y="150" width="14" height="42" rx="7" fill={c.arm} />
      <rect x="374" y="150" width="14" height="42" rx="7" fill={c.arm} />
    </>
  );
}

function Headset({ c, mic }: { c: { line: string; body: string }; mic?: boolean }) {
  return (
    <>
      <path d="M305 90a35 30 0 0 1 70 0" fill="none" stroke={c.line} strokeWidth="3.5" strokeLinecap="round" />
      <rect x="299" y="86" width="11" height="20" rx="5" fill={c.body} stroke={c.line} strokeWidth="2.5" />
      <rect x="370" y="86" width="11" height="20" rx="5" fill={c.body} stroke={c.line} strokeWidth="2.5" />
      {mic && (
        <>
          <path d="M376 106v4a6 6 0 0 1-6 6h-14" fill="none" stroke={c.line} strokeWidth="2.5" strokeLinecap="round" />
          <circle cx="355" cy="116" r="3.2" fill={c.line} />
        </>
      )}
    </>
  );
}

function Headphones({ c }: { c: { line: string; body: string } }) {
  return (
    <>
      <path d="M303 92a37 31 0 0 1 74 0" fill="none" stroke={c.line} strokeWidth="4" strokeLinecap="round" />
      <rect x="296" y="88" width="14" height="26" rx="7" fill={c.body} stroke={c.line} strokeWidth="2.5" />
      <rect x="370" y="88" width="14" height="26" rx="7" fill={c.body} stroke={c.line} strokeWidth="2.5" />
    </>
  );
}

function ChatBubble({ c }: { c: { line: string; screen: string } }) {
  return (
    <>
      <rect x="320" y="132" width="40" height="26" rx="8" fill={c.screen} stroke={c.line} strokeWidth="2" />
      <path d="M327 158l-5 8 12-4z" fill={c.screen} stroke={c.line} strokeWidth="2" strokeLinejoin="round" />
      <circle className="gdcM-dot" cx="330" cy="145" r="2.6" fill={c.line} />
      <circle className="gdcM-dot" cx="340" cy="145" r="2.6" fill={c.line} style={{ animationDelay: '.2s' }} />
      <circle className="gdcM-dot" cx="350" cy="145" r="2.6" fill={c.line} style={{ animationDelay: '.4s' }} />
    </>
  );
}

function MusicNote({ c }: { c: { line: string } }) {
  return (
    <>
      <circle cx="332" cy="152" r="6" fill={c.line} />
      <line x1="338" y1="150" x2="338" y2="130" stroke={c.line} strokeWidth="2.5" />
      <path d="M338 130q9-2 9 5" fill="none" stroke={c.line} strokeWidth="2.5" />
    </>
  );
}

// Booking: one arm cradles a clipboard (back toward us), the other writes with
// a pen that crests the top edge.
function BookingBody({ c }: { c: { line: string; body: string; arm: string } }) {
  return (
    <>
      <path d="M309 140q-9 24 -4 44q2 8 11 9L360 199" fill="none" stroke={c.arm} strokeWidth="13" strokeLinecap="round" strokeLinejoin="round" />
      <g transform="rotate(-4 339 176)">
        <rect x="320" y="150" width="38" height="50" rx="5" fill="#211743" stroke={c.line} strokeWidth="2.5" />
        <line x1="339" y1="156" x2="339" y2="194" stroke={c.line} strokeWidth="1" opacity=".4" />
        <rect x="331" y="146" width="16" height="7" rx="2.2" fill={c.body} stroke={c.line} strokeWidth="2.2" />
        <circle cx="339" cy="150" r="2" fill={c.line} />
        <circle cx="325" cy="156" r="1.6" fill={c.line} opacity=".6" />
        <circle cx="353" cy="156" r="1.6" fill={c.line} opacity=".6" />
        <circle cx="325" cy="193" r="1.6" fill={c.line} opacity=".6" />
        <circle cx="353" cy="193" r="1.6" fill={c.line} opacity=".6" />
      </g>
      <circle cx="360" cy="200" r="7" fill={c.body} stroke={c.line} strokeWidth="2.3" />
      <path d="M370 140q11 12 7 28q-2 8 -11 11" fill="none" stroke={c.arm} strokeWidth="13" strokeLinecap="round" strokeLinejoin="round" />
      <g className="gdcM-pen">
        <line x1="353" y1="148" x2="364" y2="128" stroke={c.line} strokeWidth="4.3" strokeLinecap="round" />
        <circle cx="365" cy="126" r="2.3" fill={c.line} />
        <circle cx="352" cy="150" r="6.5" fill={c.body} stroke={c.line} strokeWidth="2.3" />
      </g>
    </>
  );
}
