'use client';

// Cloudflare Turnstile — a reusable, near-invisible CAPTCHA widget.
//
// WHY THIS EXISTS
// Supabase Auth's bot protection is account-wide: once Turnstile is enabled in
// the Supabase dashboard, EVERY auth endpoint (sign-up, sign-in, OTP send,
// password recovery) requires a `captchaToken`. So every place that calls
// supabase.auth.{signUp,signInWithPassword,signInWithOtp,resetPasswordForEmail}
// renders one of these and passes the token it produces via `options.captchaToken`.
//
// DESIGN
// - Appearance is "interaction-only": for the overwhelming majority of real
//   visitors nothing is shown at all — the widget verifies silently and hands
//   back a token. Only a visitor Cloudflare judges risky ever sees a checkbox.
// - Tokens are SINGLE-USE and expire (~300s). So the flow is always:
//   getToken() → use it in one auth call → reset() to arm a fresh one.
// - It DEGRADES OPEN: if the script is blocked or the site key is missing,
//   getToken() resolves to undefined and the caller proceeds without a token.
//   That means deploying this code while Supabase's toggle is still OFF changes
//   nothing (the undefined/ignored token is harmless); the gate only becomes
//   real once the Supabase toggle is flipped — by which point tokens are
//   already being sent everywhere.
//
// USAGE
//   const ts = useRef<TurnstileHandle>(null);
//   <Turnstile ref={ts} />
//   const captchaToken = await ts.current?.getToken();
//   await supabase.auth.signInWithPassword({ email, password, options: { captchaToken } });
//   ts.current?.reset();

import {
  forwardRef, useEffect, useImperativeHandle, useRef, useState,
} from 'react';

// Public site key — safe to ship to the browser (that's its whole job). The
// env var lets it be rotated without a code change; the literal is the current
// widget so the build still works if the env var isn't set.
const SITE_KEY =
  process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || '0x4AAAAAAGuTM3k6SEltlV_K';

const SCRIPT_SRC =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

export interface TurnstileHandle {
  /**
   * Resolve the current Turnstile token, waiting up to ~8s for the widget to
   * finish verifying if it hasn't already. Resolves to undefined if Turnstile
   * is unavailable (script blocked, no site key) so callers fail open.
   */
  getToken(): Promise<string | undefined>;
  /** Discard the used token and arm a fresh one for the next attempt. */
  reset(): void;
}

interface TurnstileAPI {
  render(
    el: HTMLElement,
    opts: {
      sitekey: string;
      appearance?: 'always' | 'execute' | 'interaction-only';
      callback?: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
      'timeout-callback'?: () => void;
      retry?: 'auto' | 'never';
    },
  ): string;
  reset(widgetId?: string): void;
  remove(widgetId?: string): void;
  getResponse(widgetId?: string): string | undefined;
}

declare global {
  interface Window {
    turnstile?: TurnstileAPI;
    __gdcTurnstileScript?: Promise<void>;
  }
}

/** Load the Cloudflare script exactly once per page. Resolves when ready. */
function loadScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.turnstile) return Promise.resolve();
  if (window.__gdcTurnstileScript) return window.__gdcTurnstileScript;

  window.__gdcTurnstileScript = new Promise<void>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${SCRIPT_SRC}"]`,
    );
    if (existing) {
      if (window.turnstile) { resolve(); return; }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => resolve(), { once: true });
      return;
    }
    const s = document.createElement('script');
    s.src = SCRIPT_SRC;
    s.async = true;
    s.defer = true;
    // Fail open on a load error — resolve anyway so getToken() returns undefined
    // rather than hanging a sign-in behind a blocked third-party script.
    s.addEventListener('load', () => resolve(), { once: true });
    s.addEventListener('error', () => resolve(), { once: true });
    document.head.appendChild(s);
  });
  return window.__gdcTurnstileScript;
}

export const Turnstile = forwardRef<
  TurnstileHandle,
  { className?: string; appearance?: 'always' | 'execute' | 'interaction-only' }
>(
  function Turnstile({ className, appearance = 'interaction-only' }, ref) {
    const boxRef = useRef<HTMLDivElement>(null);
    const widgetId = useRef<string | null>(null);
    const token = useRef<string>('');
    const [ready, setReady] = useState(false);

    useEffect(() => {
      let cancelled = false;
      loadScript().then(() => {
        if (cancelled || !boxRef.current || !window.turnstile) {
          setReady(true); // nothing to wait for — fail open
          return;
        }
        try {
          widgetId.current = window.turnstile.render(boxRef.current, {
            sitekey: SITE_KEY,
            appearance,
            retry: 'auto',
            callback: (t) => { token.current = t; },
            'expired-callback': () => { token.current = ''; },
            'error-callback': () => { token.current = ''; },
            'timeout-callback': () => { token.current = ''; },
          });
        } catch {
          /* render can throw if the element is detached — fail open */
        }
        setReady(true);
      });
      return () => {
        cancelled = true;
        try {
          if (widgetId.current && window.turnstile) {
            window.turnstile.remove(widgetId.current);
          }
        } catch { /* ignore */ }
      };
    }, []);

    useImperativeHandle(ref, () => ({
      async getToken() {
        // If Turnstile never loaded, fail open.
        if (!window.turnstile) return undefined;
        // Already have one from the callback.
        if (token.current) return token.current;
        // Otherwise wait briefly for the silent challenge to complete.
        for (let i = 0; i < 80; i++) {
          const live =
            token.current ||
            (widgetId.current
              ? window.turnstile.getResponse(widgetId.current)
              : '') ||
            '';
          if (live) { token.current = live; return live; }
          await new Promise((r) => setTimeout(r, 100));
        }
        return token.current || undefined;
      },
      reset() {
        token.current = '';
        try {
          if (widgetId.current && window.turnstile) {
            window.turnstile.reset(widgetId.current);
          }
        } catch { /* ignore */ }
      },
    }), []);

    // interaction-only renders nothing for most visitors, so the box collapses
    // to zero height. It only takes space on the rare occasion a visitor must
    // tick a checkbox. aria-hidden is wrong here (it can become interactive).
    return <div ref={boxRef} className={className} data-ts-ready={ready} />;
  },
);
