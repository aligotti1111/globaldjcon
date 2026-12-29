// Allowlist HTML sanitizers for owner-authored rich text (the "About" bio and
// package / add-on detail fields).
//
// These editors let the owner apply bold / italic / underline / color / size /
// font (and, for packages, bullet/number/check lists) to their own text. That
// produces a small, known set of inline HTML. Because the result is rendered
// with dangerouslySetInnerHTML — on the public profile and inside the DJ's and
// hosts' dashboards — we strip everything outside a strict allowlist so a
// malicious or tampered payload can't inject <script>, event handlers, or
// javascript: URLs that would run in a viewer's browser.
//
// The client editor also sanitizes, but that runs only in the browser and can
// be bypassed by posting straight to the API, so these MUST also run on the
// server at save time. They are pure string processing (no DOM APIs), so they
// run safely in both environments.

const BIO_TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'SPAN', 'BR', 'P', 'DIV', 'A']);
// Package/add-on rich text additionally allows list structure.
const RICH_TAGS = new Set([...BIO_TAGS, 'UL', 'OL', 'LI']);

const ALLOWED_STYLE_PROPS = [
  'color',
  'font-size',
  'font-family',
  'font-weight',
  'font-style',
  'text-decoration',
  'text-align',
];

// Only these class names survive (used by the checklist list style). Everything
// else is dropped — classes can't execute, but we keep the surface minimal.
const ALLOWED_CLASSES = new Set(['gdj-check-list']);

function sanitize(html: string | null | undefined, allowedTags: Set<string>): string {
  if (!html) return '';

  // Drop comments and any inherently dangerous elements outright.
  let out = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?(?:script|style|iframe|object|embed|link|meta|svg|math)\b[^>]*>/gi, '');

  // Walk every tag; keep only allowlisted ones with a sanitized attr set.
  out = out.replace(/<(\/?)([a-zA-Z0-9]+)((?:[^>"']|"[^"]*"|'[^']*')*)>/g, (_m, slash: string, tag: string, attrs: string) => {
    const upper = tag.toUpperCase();
    if (!allowedTags.has(upper)) return '';
    if (slash) return `</${tag.toLowerCase()}>`;

    let safeAttrs = '';

    // style="" — keep only allowlisted, url()/expression-free declarations.
    const styleMatch = attrs.match(/style\s*=\s*"([^"]*)"|style\s*=\s*'([^']*)'/i);
    if (styleMatch) {
      const raw = styleMatch[1] ?? styleMatch[2] ?? '';
      const decls = raw
        .split(';')
        .map((d) => d.trim())
        .filter(Boolean)
        .filter((d) => {
          const idx = d.indexOf(':');
          if (idx === -1) return false;
          const prop = d.slice(0, idx).trim().toLowerCase();
          const val = d.slice(idx + 1).trim().toLowerCase();
          if (!ALLOWED_STYLE_PROPS.includes(prop)) return false;
          if (/url\s*\(|expression|javascript:|@import/i.test(val)) return false;
          return true;
        });
      if (decls.length) safeAttrs += ` style="${decls.join('; ')}"`;
    }

    // class="" — keep only allowlisted class names (checklist styling).
    const classMatch = attrs.match(/class\s*=\s*"([^"]*)"|class\s*=\s*'([^']*)'/i);
    if (classMatch) {
      const names = (classMatch[1] ?? classMatch[2] ?? '')
        .split(/\s+/)
        .map((c) => c.trim())
        .filter((c) => ALLOWED_CLASSES.has(c));
      if (names.length) safeAttrs += ` class="${names.join(' ')}"`;
    }

    // href="" on <a> — only http/https/mailto.
    if (upper === 'A') {
      const hrefMatch = attrs.match(/href\s*=\s*"([^"]*)"|href\s*=\s*'([^']*)'/i);
      if (hrefMatch) {
        const href = (hrefMatch[1] ?? hrefMatch[2] ?? '').trim();
        if (/^(https?:|mailto:)/i.test(href)) {
          safeAttrs += ` href="${href.replace(/"/g, '&quot;')}" target="_blank" rel="noopener noreferrer"`;
        }
      }
    }

    return `<${tag.toLowerCase()}${safeAttrs}>`;
  });

  return out;
}

// The DJ "About" bio (inline formatting only).
export function sanitizeBioHtml(html: string | null | undefined): string {
  return sanitize(html, BIO_TAGS);
}

// Package / add-on detail rich text (inline formatting + lists).
export function sanitizeRichHtml(html: string | null | undefined): string {
  return sanitize(html, RICH_TAGS);
}
