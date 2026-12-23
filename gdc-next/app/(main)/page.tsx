'use client';

// Marketing homepage (globaldjconnect.com/). Renders inside the (main)
// layout so it inherits the real Header/MobileMenu/Footer. CSS scoped under
// .gdc-landing. DJ directory is at /djs.

import { useEffect, useState, memo } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '@/components/AuthProvider';
import RedeemCodeBox from './subscribe/RedeemCodeBox';

// The marketing fonts (Bebas Neue, DM Sans, Space Mono) are loaded once in the
// root layout via a <link> to Google Fonts — the same families listed there.
// We deliberately do NOT use next/font here: its build-time font download fails
// intermittently in CI ("next/font … Cannot read properties of null"). The CSS
// below wires --disp/--body/--mono straight to the family names.

const LANDING_CSS = String.raw`
.gdc-landing{
    --bg:#000; --card:#0c0c11; --card-2:#111118; --ink:#fff; --muted:#8b8b96; --faint:#5c5c68;
    --neon:#00f5c4; --amber:#f5e642; --line:rgba(255,255,255,.08); --line-2:rgba(255,255,255,.15);
    --mono:'Space Mono',monospace; --disp:'Bebas Neue',sans-serif; --body:'DM Sans',sans-serif;
  }
.gdc-landing.gdc-signedin .price .plan:first-child{display:none!important}
/* Hosts don't subscribe — hide the whole pricing section for a signed-in host. */
.gdc-landing.gdc-host #pricing{display:none!important}
/* Team members act on the owner's account and don't subscribe → hide pricing. */
.gdc-landing.gdc-teammate #pricing{display:none!important}
/* Pricing heading swaps: logged-out invites you to create a free profile; a
   signed-in DJ already has one, so it reads as choosing a subscription. */
.gdc-landing .pn-in{display:none}
.gdc-landing.gdc-signedin .pn-out{display:none}
.gdc-landing.gdc-signedin .pn-in{display:block}
/* Show only the feature rows for the account's DJ type (logged-out sees both). */
.gdc-landing.gdc-mobile .plan li.club-only{display:none}
.gdc-landing.gdc-club .plan li.mob-only{display:none}
/* The "(Mobile DJs)" / "(Club/Bar DJs)" qualifier is only useful to a
   logged-out visitor seeing every row. Once signed into that account type,
   the row is obviously theirs — drop the parenthetical. */
.gdc-landing.gdc-mobile .plan li.mob-only .tq{display:none}
.gdc-landing.gdc-club .plan li.club-only .tq{display:none}
/* The plan a subscriber is already on — dim, non-clickable label. */
.gdc-landing .plan .btn.is-current{opacity:.65;pointer-events:none;background:transparent;border:1px solid var(--line);color:var(--neon)}
.gdc-landing *, .gdc-landing{box-sizing:border-box;margin:0;padding:0}
.gdc-landing{scroll-behavior:smooth}
.gdc-landing{background:var(--bg);color:var(--ink);font-family:var(--body);line-height:1.55;-webkit-font-smoothing:antialiased;overflow-x:hidden}
/* Sectioned homepage — two subtle dark tones ALTERNATING, hard edges, so every
   section boundary is clearly its own (one flat tone stops, the next begins). */
.gdc-landing .hero{background:#07090e}
.gdc-landing #built{background:#0c1019}
.gdc-landing #bookingrequested{background:#000}
.gdc-landing #dashsample{background:#000}
.gdc-landing #features{background:#07090e}
.gdc-landing #financesample{background:#000}
.gdc-landing #how{background:#07090e}
.gdc-landing #pricing{background:#0c1019}
.gdc-landing a{color:inherit;text-decoration:none}
.gdc-landing .wrap{max-width:1200px;margin:0 auto;padding:0 26px}
.gdc-landing .label{font-family:var(--mono);font-size:.72rem;letter-spacing:.14em;text-transform:uppercase;color:var(--faint)}
.gdc-landing .btn{display:inline-flex;align-items:center;gap:.5rem;font-family:var(--mono);font-weight:700;font-size:.8rem;letter-spacing:.08em;text-transform:uppercase;padding:.85rem 1.5rem;border-radius:100px;border:1px solid transparent;cursor:pointer;transition:.18s}
.gdc-landing .btn:active{transform:translateY(1px)}
.gdc-landing .btn-neon{background:var(--neon);color:#000}
.gdc-landing .btn-neon:hover{box-shadow:0 8px 34px rgba(0,245,196,.35);transform:translateY(-1px)}
.gdc-landing .btn-ghost{background:transparent;color:var(--ink);border-color:var(--line-2)}
.gdc-landing .btn svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.gdc-landing .siteright .btn{border-radius:10px;padding:.72rem 1.15rem;font-size:.72rem;letter-spacing:.06em}
.gdc-landing .btn-ghost:hover{border-color:var(--neon);color:var(--neon)}
.gdc-landing header.site{position:sticky;top:0;z-index:60;background:rgba(0,0,0,.82);backdrop-filter:blur(12px);border-bottom:1px solid var(--line)}
.gdc-landing .siterow{display:flex;align-items:flex-end;justify-content:space-between;padding:18px 0 16px}
.gdc-landing .logo-eye{font-family:var(--mono);font-size:.66rem;letter-spacing:.2em;text-transform:uppercase;color:var(--muted);display:flex;align-items:center;gap:.5rem;margin-bottom:.35rem}
.gdc-landing .logo-eye .d{width:6px;height:6px;border-radius:50%;background:var(--neon);box-shadow:0 0 8px var(--neon)}
.gdc-landing .wordmark{font-family:var(--disp);font-size:2.5rem;line-height:.85;letter-spacing:.015em;background:linear-gradient(135deg,#f0f0f8 30%,var(--neon) 100%);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;color:transparent}
.gdc-landing .siteright{display:flex;align-items:center;gap:1.4rem}
.gdc-landing .siteright a.link{font-family:var(--mono);font-size:.74rem;letter-spacing:.1em;text-transform:uppercase;color:var(--muted)}
.gdc-landing .siteright a.link:hover{color:var(--ink)}
.gdc-landing .burger{display:none;flex-shrink:0;width:36px;height:32px;border:1px solid #1e1e30;border-radius:6px;background:transparent;cursor:pointer;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:0}
.gdc-landing .burger span{display:block;width:15px;height:2px;background:var(--ink);border-radius:2px}
.gdc-landing .burgermenu{display:none;flex-direction:column;margin:0 16px 12px;background:#0c0c0f;border:1px solid var(--line-2);border-radius:10px;overflow:hidden}
.gdc-landing .burgermenu.open{display:flex}
.gdc-landing .burgermenu a{padding:.9rem 1rem;font-family:var(--mono);font-size:.72rem;letter-spacing:.06em;text-transform:uppercase;color:var(--ink);border-bottom:1px solid var(--line)}
.gdc-landing .burgermenu a:last-child{border-bottom:0}
.gdc-landing .burgermenu a:hover{background:rgba(255,255,255,.04);color:var(--neon)}
@media(max-width:760px){
.gdc-landing .wordmark{font-size:1.9rem}
.gdc-landing .siteright .link{display:none}
}
@media(max-width:640px){
.gdc-landing .siterow{display:grid;grid-template-columns:52px 1fr 52px;align-items:center;gap:0;padding:14px 0}
.gdc-landing .burger{display:flex;justify-self:start;margin-left:14px}
.gdc-landing .logo-eye{display:none}
.gdc-landing .siteright{display:none}
.gdc-landing .wordmark{font-size:1.55rem;text-align:center}
}
.gdc-landing /* HERO with image */
  .hero{position:relative;padding:98px 0 64px;overflow:hidden}
.gdc-landing .hero-bg{position:absolute;inset:0;z-index:0;background:url('/hero.webp') center right/cover}
.gdc-landing .hero-bg::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,#000 0%,#000 33%,rgba(0,0,0,.72) 60%,rgba(0,0,0,.32) 100%),linear-gradient(0deg,#000 2%,transparent 32%,transparent 78%,rgba(0,0,0,.6) 100%)}
.gdc-landing .herogrid{position:relative;z-index:1;display:grid;grid-template-columns:1.1fr .9fr;gap:48px;align-items:center}
@media(max-width:920px){
.gdc-landing .herogrid{grid-template-columns:1fr;gap:36px}
/* On mobile the 2-column layout collapses, so the image positioned to the
   right edge under a left-to-right black gradient just reads as an empty
   black hero. Center the image and switch to a bottom-up scrim so the photo
   actually shows while keeping the text legible. */
.gdc-landing .hero-bg{background-position:center center}
.gdc-landing .hero-bg::after{background:linear-gradient(0deg,#000 6%,rgba(0,0,0,.45) 48%,rgba(0,0,0,.2) 100%)}
}
.gdc-landing .hero h1{font-family:var(--disp);font-size:clamp(3rem,7.2vw,5.8rem);line-height:.9;letter-spacing:.01em;margin:1rem 0 1.1rem}
.gdc-landing .hero h1 .a{color:var(--neon)}
.gdc-landing .hero h1 .b{color:var(--amber)}
.gdc-landing .hero .heroline{font-family:var(--mono);font-weight:700;font-size:clamp(.85rem,1.5vw,1.05rem);letter-spacing:.12em;text-transform:uppercase;line-height:1.3;margin:.2rem 0 1.2rem;color:#fff}
.gdc-landing .hero .heroline .a{color:var(--amber)}
.gdc-landing .hero p.lede{font-family:'Archivo',sans-serif;font-size:1.14rem;color:#cfcfd6;max-width:40ch;margin-bottom:1.8rem}
.gdc-landing .hero .lede .hl{color:var(--neon);font-weight:700}
.gdc-landing .hero-cta{display:flex;gap:.75rem;flex-wrap:wrap;margin-bottom:1.7rem}
.gdc-landing .kpis{display:flex;gap:2rem;flex-wrap:wrap}
.gdc-landing .kpi .n{font-family:var(--disp);font-size:2rem;line-height:1;color:var(--neon)}
.gdc-landing .kpi .l{font-family:var(--mono);font-size:.62rem;letter-spacing:.14em;text-transform:uppercase;color:var(--faint);margin-top:.2rem}
.gdc-landing .stepbar{border-bottom:1px solid var(--line);background:rgba(255,255,255,.015);padding:30px 0}
.gdc-landing .hero-steps{display:flex;flex-wrap:wrap;gap:.3rem 1.6rem;align-items:center;justify-content:center;text-align:center;font-family:var(--disp);letter-spacing:.02em;text-transform:uppercase;color:var(--ink);line-height:1}
.gdc-landing .hero-steps b{font-weight:400;font-size:clamp(1.5rem,3.4vw,2.7rem)}
.gdc-landing .hero-steps i{color:var(--neon);font-style:normal;font-size:clamp(1.3rem,2.6vw,2.1rem)}
@media(max-width:600px){
.gdc-landing .hero-steps{flex-direction:column;gap:.7rem}
.gdc-landing .hero-steps b{font-size:2.3rem}
.gdc-landing .hero-steps i{transform:rotate(90deg);font-size:1.6rem}
}
.gdc-landing .capbar{border-bottom:1px solid var(--line);background:rgba(255,255,255,.015);padding:34px 0}
.gdc-landing .capcards{display:grid;grid-template-columns:repeat(6,1fr);gap:14px;max-width:1260px;margin:0 auto}
.gdc-landing .capcard{background:var(--card);border:1px solid var(--line);border-radius:14px;overflow:hidden;display:flex;flex-direction:column;cursor:pointer;transition:border-color .18s,transform .18s,box-shadow .18s}
.gdc-landing .capcard:hover,.gdc-landing .capcard:focus-visible{border-color:rgba(0,245,196,.6);transform:translateY(-3px);box-shadow:0 0 0 1px rgba(0,245,196,.25),0 10px 30px rgba(0,245,196,.12);outline:none}
.gdc-landing .capcard.active{border-color:var(--neon);box-shadow:0 0 0 1px rgba(0,245,196,.45),0 10px 30px rgba(0,245,196,.16)}
.gdc-landing .cappanel{position:relative;max-width:1260px;margin:0 auto;max-height:0;overflow:hidden;padding:0 56px 0 4px;transition:max-height .7s cubic-bezier(.16,1,.3,1),margin-top .7s cubic-bezier(.16,1,.3,1),padding .7s cubic-bezier(.16,1,.3,1);pointer-events:none}
.gdc-landing .cappanel.open{max-height:600px;margin-top:18px;padding-top:4px;padding-bottom:6px;pointer-events:auto}
.gdc-landing .cappanel-inner{transform:translateY(-14px);opacity:0;transition:transform .55s cubic-bezier(.16,1,.3,1) .08s,opacity .45s ease .08s}
.gdc-landing .cappanel.open .cappanel-inner{transform:translateY(0);opacity:1}
.gdc-landing .cappanel-x{position:absolute;top:0;right:12px;background:none;border:none;color:var(--muted);font-size:1.5rem;line-height:1;cursor:pointer;padding:4px 8px;transition:color .15s}
.gdc-landing .cappanel-x:hover{color:var(--ink)}
.gdc-landing .cappanel-body{display:none}
.gdc-landing .cappanel-body.show{display:block;animation:capfade .4s ease both}
@keyframes capfade{from{opacity:0}to{opacity:1}}
.gdc-landing .cappanel-body h4{font-family:var(--disp);font-weight:400;letter-spacing:.02em;font-size:1.5rem;color:var(--neon);margin:0 0 10px}
.gdc-landing .cappanel-body p{font-family:var(--body);font-size:.92rem;line-height:1.6;color:#d4d4dc;margin:0;max-width:980px}
.gdc-landing .cappanel-body p + p{margin-top:16px}
.gdc-landing .capcard .ph{aspect-ratio:3/2;background:#0a0d13;overflow:hidden}
.gdc-landing .capcard .ph img{width:100%;height:100%;object-fit:cover;display:block}
.gdc-landing .capcard h3{font-family:var(--disp);font-weight:400;letter-spacing:.02em;font-size:1.22rem;line-height:1.05;color:var(--neon);margin:13px 14px 5px}
.gdc-landing .capcard p{font-family:var(--body);font-size:.78rem;line-height:1.45;color:#c9c9d2;margin:0 14px 15px}
@media(max-width:860px){.gdc-landing .capcards{grid-template-columns:1fr;gap:12px}.gdc-landing .capcard{flex-direction:row}.gdc-landing .capcard .ph{flex:0 0 120px;aspect-ratio:auto}.gdc-landing .capcard .txt{display:flex;flex-direction:column;justify-content:center}.gdc-landing .capcard h3{margin:12px 14px 4px}}
.gdc-landing /* compare / contrast table */
  .cmp{display:grid;grid-template-columns:1fr 1fr;max-width:960px;margin:0 auto;border-top:1px solid var(--line-2)}
.gdc-landing .cmp .h{font-family:var(--disp);font-size:1.9rem;letter-spacing:.02em;padding:0 22px 16px;display:flex;flex-direction:column;gap:.15rem}
.gdc-landing .cmp .h small{font-family:var(--mono);font-size:.58rem;letter-spacing:.1em;text-transform:uppercase;color:var(--faint)}
.gdc-landing .cmp .h.mobile{color:var(--neon)}
.gdc-landing .cmp .h.club{color:var(--amber)}
.gdc-landing .cmp .c{padding:16px 22px;border-top:1px solid var(--line);color:var(--ink);font-size:.98rem;position:relative}
.gdc-landing .cmp .c.pad{padding-left:38px}
.gdc-landing .cmp .c.pad::before{content:"";position:absolute;left:22px;top:21px;width:7px;height:7px;border-radius:50%}
.gdc-landing .cmp .c.mobile.pad::before{background:var(--neon)}
.gdc-landing .cmp .c.club.pad::before{background:var(--amber)}
.gdc-landing .cmp .c.diff{background:rgba(255,255,255,.02)}
.gdc-landing .cmp > .mobile{border-right:1px solid var(--line-2)}
@media(max-width:640px){
.gdc-landing .cmp{grid-template-columns:1fr}
.gdc-landing .cmp > .mobile{border-right:0}
/* On the homepage sample booking cards, no fields sit across from each other
   on mobile EXCEPT the Start/End time pair (.two) — stack the address+country
   rows so each field gets its own line. */
.gdc-landing .hp .addr{grid-template-columns:1fr}
.gdc-landing .hp .addr2{grid-template-columns:1fr}
}
.gdc-landing /* host preview mini-cards under each flow */
  .cmp .prevcell{padding:22px;border-top:1px solid var(--line);align-self:start}
.gdc-landing .prevlabel{font-family:var(--mono);font-size:.58rem;letter-spacing:.12em;text-transform:uppercase;color:var(--faint);margin-bottom:12px}
.gdc-landing .hprev{background:#050507;border:1px solid var(--line-2);border-radius:16px;padding:16px 16px 18px}
.gdc-landing .hprev .htitle{font-family:var(--disp);font-size:1.15rem;letter-spacing:.02em;margin-bottom:2px}
.gdc-landing .hprev .hsub{font-family:var(--body);font-size:.7rem;color:var(--faint);margin-bottom:12px;line-height:1.4}
.gdc-landing .hprev .lab{font-family:var(--mono);font-size:.52rem;letter-spacing:.13em;text-transform:uppercase;color:var(--neon);margin:.7rem 0 .32rem}
.gdc-landing .hprev .lab.s{color:var(--faint)}
.gdc-landing .hprev .sel{position:relative;background:rgba(255,255,255,.02);border:1px solid rgba(0,245,196,.5);border-radius:9px;padding:.55rem 1.6rem .55rem .7rem;font-size:.85rem;color:var(--ink)}
.gdc-landing .hprev .sel::after{content:'▾';position:absolute;right:.7rem;top:50%;transform:translateY(-50%);color:var(--neon);font-size:.7rem}
.gdc-landing .hprev .row2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.gdc-landing .hprev .field{position:relative;background:rgba(255,255,255,.015);border:1px solid var(--line);border-radius:9px;padding:.55rem 3.4rem .55rem .7rem;font-size:.85rem;color:var(--muted)}
.gdc-landing .hprev .field .sample{position:absolute;right:.7rem;top:50%;transform:translateY(-50%);font-family:var(--mono);font-size:.5rem;letter-spacing:.14em;text-transform:uppercase;color:var(--neon)}
.gdc-landing .hprev .pkg{margin-top:6px;border-radius:12px;overflow:hidden;border:1px solid var(--line-2)}
.gdc-landing .hprev .pkg .ph{display:flex;justify-content:space-between;align-items:center;background:#eef0f2;color:#0a0a0f;font-family:var(--disp);font-size:1.02rem;letter-spacing:.03em;padding:.5rem .8rem}
.gdc-landing .hprev .pkg .ph b{color:#0aa77e;font-weight:400}
.gdc-landing .hprev .pkg .bd2{position:relative;background:#0a0a0f;padding:.7rem .8rem 1.2rem;font-size:.78rem;color:var(--muted);line-height:1.75}
.gdc-landing .hprev .pkg .chk{position:absolute;right:.7rem;bottom:.7rem;width:18px;height:18px;border-radius:50%;background:#fff;color:#0a0a0f;font-size:.58rem;display:flex;align-items:center;justify-content:center}
.gdc-landing .cmp .club .hprev .lab{color:var(--amber)}
.gdc-landing .cmp .club .hprev .lab.s{color:var(--faint)}
.gdc-landing .cmp .club .hprev .sel{border-color:rgba(245,230,66,.5)}
.gdc-landing .cmp .club .hprev .sel::after{color:var(--amber)}
.gdc-landing .cmp .club .hprev .field .sample{color:var(--amber)}
.gdc-landing /* clickable button under each flow + full-size lightbox */
  .prevbtn{margin-top:2px;display:inline-flex;align-items:center;gap:.55rem;font-family:var(--mono);font-size:.66rem;letter-spacing:.08em;text-transform:uppercase;font-weight:700;background:transparent;border:1px solid var(--neon);color:var(--neon);border-radius:100px;padding:.65rem 1.1rem;cursor:pointer;transition:.15s}
.gdc-landing .prevbtn:hover{background:var(--neon);color:#000}
.gdc-landing .prevbtn .dot{font-size:.6rem}
.gdc-landing .cmp .club .prevbtn{border-color:var(--amber);color:var(--amber)}
.gdc-landing .cmp .club .prevbtn:hover{background:var(--amber);color:#050507}
.gdc-landing .lb{position:fixed;inset:0;background:rgba(0,0,0,.85);-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);z-index:200;display:none;align-items:flex-start;justify-content:center;padding:5vh 16px;overflow:auto}
.gdc-landing .lb.open{display:flex}
.gdc-landing .lb .sheet{width:100%;max-width:560px;background:#000;border:1px solid var(--line-2);border-radius:18px;padding:24px 22px 26px;position:relative;box-shadow:0 30px 80px rgba(0,0,0,.6)}
.gdc-landing .lb .x{position:absolute;top:14px;right:16px;background:none;border:none;color:var(--muted);font-size:1.4rem;cursor:pointer;line-height:1;z-index:2;width:30px;height:30px;border:1px solid var(--line);border-radius:8px;display:flex;align-items:center;justify-content:center}
.gdc-landing .lb .x:hover{color:var(--ink);border-color:var(--line-2)}
.gdc-landing /* real booking-request form (matches live modal) — compact, .gdc-landing sample-filled */
  .hp{font-family:var(--body)}
.gdc-landing .hp .ey{font-family:var(--mono);font-size:.56rem;letter-spacing:.16em;text-transform:uppercase;color:var(--faint)}
.gdc-landing .hp .t{font-family:var(--disp);font-size:1.4rem;letter-spacing:.02em;color:var(--neon);margin:.2rem 0 .2rem}
.gdc-landing .hp .demo{font-family:var(--mono);font-size:.54rem;letter-spacing:.12em;text-transform:uppercase;color:var(--faint);margin-bottom:.9rem}
.gdc-landing .hp .demo b{color:var(--neon);font-weight:700;font-size:.66rem}
.gdc-landing .hp .lb2{display:block;font-family:var(--mono);font-size:.55rem;letter-spacing:.1em;text-transform:uppercase;color:#b7b7c2;margin:.72rem 0 .28rem}
.gdc-landing .hp .lb2 i{font-style:normal;text-transform:none;letter-spacing:0;color:var(--faint);font-family:var(--body);font-size:.7rem}
.gdc-landing .hp .lb2 .val{float:right;font-family:var(--body);letter-spacing:0;text-transform:none;color:#fff;font-weight:700;font-size:.86rem}
.gdc-landing .hp .help{font-size:.68rem;color:var(--faint);margin-top:.25rem}
.gdc-landing .hp .fld, .gdc-landing .hp .sel{width:100%;height:40px;display:flex;align-items:center;background:#0c0c11;border:1px solid var(--line);border-radius:7px;padding:.46rem .65rem;font-size:.85rem;color:#fff;line-height:1.35}
.gdc-landing .hp textarea.fld, .gdc-landing .hp .fld[style*="min-height"]{height:auto}
.gdc-landing .hp .sel{position:relative;padding-right:1.8rem}
.gdc-landing .hp .sel.gray{color:#8a8a94}
.gdc-landing .hp .sel::after{content:'▾';position:absolute;right:.7rem;top:50%;transform:translateY(-50%);color:#9a9aa4;font-size:.68rem}
.gdc-landing .hp .two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.gdc-landing .hp .addr{display:grid;grid-template-columns:auto 1fr;gap:8px}
.gdc-landing .hp .addr .sel{white-space:nowrap;padding-right:1.6rem}
.gdc-landing .hp .stepper{display:flex;align-items:center;justify-content:space-between}
.gdc-landing .hp .stepper .ar{color:var(--faint);font-size:.62rem;line-height:.85}
.gdc-landing /* sample packages + price */
  .hp .pkgbox{display:block;margin-top:.5rem;padding:0;border:1px solid var(--line-2);border-radius:10px;overflow:hidden}
.gdc-landing .hp .pkghd{display:flex;justify-content:space-between;align-items:center;width:100%;background:#eef0f2;color:#0a0a0f;padding:.5rem .75rem;font-family:var(--disp);font-size:1.15rem;letter-spacing:.03em}
.gdc-landing .hp .pkghd b{color:#0aa77e;font-weight:400}
.gdc-landing .hp .pkgbox{cursor:pointer;transition:border-color .15s,box-shadow .15s}
.gdc-landing .hp .pkgbox.on{border-color:var(--neon);box-shadow:0 0 0 2px rgba(0,245,196,.22)}
.gdc-landing .hp .pkgbox .chk{display:none}
.gdc-landing .hp .pkgbox.on .chk{display:inline}
.gdc-landing .hp .pkgbox + .pkgbox{margin-top:.5rem}
.gdc-landing .hp select.selin{width:100%;height:40px;background:#0c0c11;border:1px solid var(--line);border-radius:7px;padding:.46rem 1.9rem .46rem .65rem;font-size:.85rem;color:#fff;font-family:var(--body);-webkit-appearance:none;appearance:none;cursor:pointer;background-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='7' viewBox='0 0 10 7'><path d='M1 1l4 4 4-4' fill='none' stroke='%239a9aa4' stroke-width='1.6'/></svg>");background-repeat:no-repeat;background-position:right .7rem center}
.gdc-landing .hp select.selin:focus{outline:none;border-color:var(--neon)}
.gdc-landing .hp .wcard{background:#04120c;border:1px solid rgba(0,245,196,.35);border-radius:12px;padding:16px 18px;margin-top:.7rem}
.gdc-landing .hp .wey{font-family:var(--mono);font-size:.6rem;letter-spacing:.13em;text-transform:uppercase;color:var(--neon);margin-bottom:.6rem}
.gdc-landing .hp .wq{font-size:.98rem;color:#fff;margin-bottom:.7rem}
.gdc-landing .hp .wyn{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.gdc-landing .hp .wyn button{display:flex;align-items:center;justify-content:center;gap:.5rem;background:#0c0c0f;border:1px solid rgba(255,255,255,.08);border-radius:8px;padding:.8rem;color:#dcdce2;font-family:var(--body);font-size:.85rem;cursor:pointer}
.gdc-landing .hp .wyn button::before{content:"";width:14px;height:14px;border-radius:50%;border:1.5px solid #7a7a86;flex-shrink:0}
.gdc-landing .hp .wyn button.on{color:#fff}
.gdc-landing .hp .wyn button.on::before{border-color:var(--neon);background:var(--neon);box-shadow:inset 0 0 0 2px #0c0c0f}
.gdc-landing .hp .wsub{margin-top:1rem}
.gdc-landing .hp .wsub .wq{margin-top:.9rem}
.gdc-landing .hp .wsub select.selin{height:48px;border-radius:8px;font-size:.9rem;padding-left:.8rem;border-color:rgba(255,255,255,.08)}
.gdc-landing .hp .pkghd .pkr{display:inline-flex;align-items:center;gap:.5rem}
.gdc-landing .hp .pkghd .chk{font-family:var(--mono);font-size:.5rem;letter-spacing:.08em;text-transform:uppercase;color:#0aa77e;font-weight:700}
.gdc-landing .hp .pkgli{list-style:none;margin:0;padding:.6rem .75rem;background:#000;font-size:.8rem;color:#c7c7d1;line-height:1.8}
.gdc-landing .hp .pkgli li{position:relative;padding-left:15px}
.gdc-landing .hp .pkgli li::before{content:"•";position:absolute;left:1px;color:#0aa77e}
.gdc-landing .hp .adlabel{font-size:.72rem;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--neon);margin:.9rem 0 .5rem}
.gdc-landing .hp .adrow{display:flex;align-items:center;gap:10px;width:100%;padding:10px;border-radius:12px;cursor:pointer;background:rgba(255,255,255,.03);border:1.5px solid rgba(255,255,255,.12);transition:border-color .15s}
.gdc-landing .hp .adrow + .adrow{margin-top:8px}
.gdc-landing .hp .adrow.on{border-color:var(--neon)}
.gdc-landing .hp .adthumb{width:52px;height:52px;flex:0 0 auto;border-radius:8px;background-size:cover;background-position:center;background-repeat:no-repeat}
.gdc-landing .hp .admid{flex:1;min-width:0}
.gdc-landing .hp .adtop{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.gdc-landing .hp .adtitle{font-weight:700;font-size:.9rem;color:#fff}
.gdc-landing .hp .adprice{font-weight:700;font-size:.9rem;color:#fff;white-space:nowrap}
.gdc-landing .hp .addesc{font-size:.75rem;color:#9aa0b4;line-height:1.45;margin-top:3px}
.gdc-landing .hp .adchk{width:22px;height:22px;flex:0 0 auto;border-radius:6px;border:2px solid rgba(255,255,255,.3);display:flex;align-items:center;justify-content:center;color:#0b0b10;font-size:.85rem;font-weight:900}
.gdc-landing .hp .adrow.on .adchk{border-color:var(--neon);background:var(--neon)}
.gdc-landing .hp .adrow.on .adchk::after{content:"✓"}
.gdc-landing .hp .quote{margin-top:.7rem;border:1px solid var(--line-2);border-radius:10px;padding:.75rem .8rem}
.gdc-landing .hp .quote .ln{display:flex;justify-content:space-between;font-size:.8rem;color:#b7b7c2;padding:.16rem 0}
.gdc-landing .hp .quote .ln.tot{color:#fff;font-weight:600;border-top:1px solid var(--line);margin-top:.28rem;padding-top:.42rem}
.gdc-landing .hp .quote .ln.bal{color:var(--neon);font-weight:600}
.gdc-landing .hp textarea.fld{min-height:64px;resize:none;font-family:var(--body)}
.gdc-landing .hp .submit{margin-top:1rem;width:100%;background:var(--neon);color:#04120d;border:none;border-radius:100px;padding:.72rem;font-family:var(--mono);font-size:.7rem;font-weight:700;letter-spacing:.1em;text-transform:uppercase;cursor:pointer}
.gdc-landing .hp.amber .t{color:var(--amber)}
.gdc-landing .hp.amber .demo b{color:var(--amber)}
.gdc-landing .hp.amber .quote .ln.bal{color:var(--amber)}
.gdc-landing .hp.amber .submit{background:var(--amber);color:#0a0a05}
.gdc-landing /* club booking form pieces */
  .hp .pills3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px}
.gdc-landing .hp .pill{background:#0c0c11;border:1px solid var(--line);border-radius:8px;padding:.55rem;text-align:center;font-size:.85rem;color:#c7c7d1;cursor:pointer}
.gdc-landing .hp .pill.on{border-color:var(--amber);color:var(--amber);font-weight:600}
.gdc-landing .hp .addr2{display:grid;grid-template-columns:1fr auto;gap:8px}
.gdc-landing .hp .addr2 .sel{white-space:nowrap;padding-right:1.6rem}
.gdc-landing .hp .eq{display:block;width:100%;background:#0c0c11;border:1px solid var(--line);border-radius:8px;padding:.6rem;text-align:center;font-size:.85rem;color:#9a9aa4;margin-bottom:8px;cursor:pointer}
.gdc-landing .hp .rate-na{border:1px solid rgba(255,77,77,.5);background:rgba(255,77,77,.08);border-radius:10px;padding:.9rem;margin-top:.5rem;font-size:.82rem;line-height:1.4;color:#ff5a5a;text-align:center}
.gdc-landing .hp .eq.on{color:#fff;border-color:var(--amber);background:rgba(245,230,66,.08);box-shadow:0 0 0 1px rgba(245,230,66,.35)}
.gdc-landing .hp .eq.on[data-eq="na"]{color:#ff8a8a;border-color:#ff5a5a;background:rgba(255,77,77,.08);box-shadow:0 0 0 1px rgba(255,77,77,.3)}
.gdc-landing .hp .rate{border:1px solid var(--line-2);border-radius:10px;padding:.85rem .9rem;margin-top:.5rem}
.gdc-landing .hp .rate .est{display:flex;justify-content:space-between;align-items:center;margin-bottom:.55rem}
.gdc-landing .hp .rate .est span{font-family:var(--mono);font-size:.56rem;letter-spacing:.12em;text-transform:uppercase;color:#8b8b96}
.gdc-landing .hp .rate .est b{font-family:var(--disp);font-size:1.6rem;color:var(--amber);letter-spacing:.02em}
.gdc-landing .hp .rate .ln{display:flex;justify-content:space-between;font-size:.8rem;color:#b7b7c2;padding:.16rem 0}
.gdc-landing .hp .rate .ln.tot{color:#fff;font-weight:600;border-top:1px solid var(--line);margin-top:.28rem;padding-top:.42rem}
.gdc-landing .hp .rate .ln.bal{color:var(--amber);font-weight:600}
.gdc-landing .flow-list{list-style:none;margin:.4rem 0 0}
.gdc-landing .flow-list li{position:relative;padding:.55rem 0 .55rem 1.5rem;border-top:1px solid var(--line);color:var(--ink);font-size:.96rem;font-family:var(--body)}
.gdc-landing .flow-list li:first-child{border-top:0}
.gdc-landing .flow-list li::before{content:"";position:absolute;left:0;top:.95rem;width:7px;height:7px;border-radius:50%;background:var(--neon)}
.gdc-landing .type.club .flow-list li::before{background:var(--amber)}
.gdc-landing .djcard{position:relative;background:rgba(12,12,17,.82);backdrop-filter:blur(10px);border:1px solid rgba(0,245,196,.18);border-radius:16px;overflow:hidden;box-shadow:0 40px 100px rgba(0,0,0,.7),0 0 60px rgba(0,245,196,.06)}
.gdc-landing .djcard .top{padding:20px;display:flex;align-items:center;gap:14px;position:relative}
.gdc-landing .djcard .av{width:60px;height:60px;border-radius:14px;background:#111 center/cover}
.gdc-landing .djcard .tag{position:absolute;top:16px;right:16px;font-family:var(--mono);font-size:.6rem;letter-spacing:.1em;text-transform:uppercase;background:rgba(0,245,196,.14);color:var(--neon);border:1px solid rgba(0,245,196,.3);padding:.3rem .55rem;border-radius:100px}
.gdc-landing .djcard .nm{font-family:var(--disp);font-size:1.7rem;line-height:1}
.gdc-landing .djcard .loc{font-family:var(--mono);font-size:.66rem;color:var(--muted);margin-top:.2rem}
.gdc-landing .djcard .body{padding:0 20px 8px}
.gdc-landing .pkg{display:flex;align-items:center;justify-content:space-between;padding:12px 0;border-top:1px solid var(--line)}
.gdc-landing .pkg .p{font-family:var(--mono);font-size:.72rem;color:var(--muted)}
.gdc-landing .pkg .v{font-family:var(--disp);font-size:1.35rem}
.gdc-landing .djcard .foot{padding:14px 20px 20px}
.gdc-landing .djcard .book{width:100%;justify-content:center}
.gdc-landing .strip{border-top:1px solid var(--line);border-bottom:1px solid var(--line);padding:20px 0;overflow:hidden;-webkit-mask:linear-gradient(90deg,transparent,#000 12%,#000 88%,transparent)}
.gdc-landing .strip .track{display:flex;gap:52px;white-space:nowrap;animation:sx 24s linear infinite;font-family:var(--mono);font-size:.78rem;letter-spacing:.16em;text-transform:uppercase;color:var(--faint)}
@keyframes sx{to{transform:translateX(-50%)}}
.gdc-landing section{padding:92px 0}
.gdc-landing .shead{text-align:center;max-width:720px;margin:0 auto 54px}
.gdc-landing .shead h2{font-family:var(--disp);font-size:clamp(2.4rem,5vw,3.6rem);line-height:.95;letter-spacing:.01em;margin:.7rem 0 .7rem}
.gdc-landing .shead p{color:var(--muted);font-size:1.06rem}
@media(min-width:1240px){
.gdc-landing #features .shead h2{white-space:normal;overflow:visible}
/* Desktop: keep "Everything needed from start to finish" on ONE line. The
   centered .shead is normally capped at 720px, which forces the wrap — widen
   it here and let the heading run nowrap (the paragraph re-centers under it). */
@media(min-width:981px){
.gdc-landing #features .shead{max-width:1040px}
.gdc-landing #features .shead h2{white-space:nowrap;font-size:clamp(2.4rem,4.4vw,3.4rem)}
.gdc-landing #features .shead p{max-width:720px;margin-left:auto;margin-right:auto}
}
}
.gdc-landing /* TWO DJ TYPES + pipelines */
  /* 3 steps */
  .steps3{padding:74px 0 0}
.gdc-landing .s3grid{display:grid;grid-template-columns:1fr auto 1fr auto 1fr;align-items:stretch;gap:14px}
.gdc-landing .s3{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:26px 24px}
.gdc-landing .s3 .n{font-family:var(--disp);font-size:2.4rem;color:var(--neon);line-height:1}
.gdc-landing .s3 h4{font-family:var(--disp);font-size:1.45rem;letter-spacing:.01em;margin:.35rem 0 .35rem}
.gdc-landing .s3 p{color:var(--muted);font-size:.9rem}
.gdc-landing .s3arrow{color:var(--neon);font-size:1.7rem;align-self:center}
@media(max-width:820px){
.gdc-landing .s3grid{grid-template-columns:1fr}
.gdc-landing .s3arrow{transform:rotate(90deg);justify-self:center}
}
.gdc-landing /* keep the two pipelines side-by-side for comparison */
  .types{display:grid;grid-template-columns:1fr 1fr;gap:20px}
@media(max-width:600px){
.gdc-landing .types{grid-template-columns:1fr}
}
.gdc-landing .type{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:30px 28px;position:relative;overflow:hidden}
.gdc-landing .type.mobile{border-color:rgba(0,245,196,.28)}
.gdc-landing .type.club{border-color:rgba(245,230,66,.28)}
.gdc-landing .type .pill{font-family:var(--mono);font-size:.66rem;font-weight:700;letter-spacing:.1em;text-transform:uppercase;padding:.4rem .85rem;border-radius:100px;display:inline-block}
.gdc-landing .type.mobile .pill{background:var(--neon);color:#000}
.gdc-landing .type.club .pill{background:var(--amber);color:#050507}
.gdc-landing .type h3{font-family:var(--disp);font-size:2.1rem;letter-spacing:.01em;margin:.9rem 0 .35rem}
.gdc-landing .type p{color:var(--muted);font-size:.95rem;margin-bottom:1.6rem;max-width:34ch}
.gdc-landing .type .plt{font-family:var(--mono);font-size:.62rem;letter-spacing:.12em;text-transform:uppercase;color:var(--faint);margin-bottom:1rem}
.gdc-landing .pipeline{display:flex;align-items:flex-start}
.gdc-landing .pnode{flex:1;min-width:0;text-align:center;position:relative;padding:0 2px}
.gdc-landing .pnode .circ{width:46px;height:46px;border-radius:50%;border:1px solid var(--line-2);background:var(--card-2);display:grid;place-items:center;margin:0 auto;position:relative;z-index:1}
.gdc-landing .type.mobile .pnode .circ svg{stroke:var(--neon)}
.gdc-landing .type.club .pnode .circ svg{stroke:var(--amber)}
.gdc-landing .pnode .circ svg{width:20px;height:20px;fill:none}
.gdc-landing .pnode .plab{font-family:var(--mono);font-size:.58rem;letter-spacing:.04em;text-transform:uppercase;color:var(--muted);margin-top:.55rem;line-height:1.3}
.gdc-landing .pnode:not(:last-child)::after{content:"";position:absolute;top:23px;left:50%;width:100%;height:2px;z-index:0}
.gdc-landing .type.mobile .pnode:not(:last-child)::after{background:linear-gradient(90deg,rgba(0,245,196,.7),rgba(0,245,196,.15))}
.gdc-landing .type.club .pnode:not(:last-child)::after{background:linear-gradient(90deg,rgba(245,230,66,.7),rgba(245,230,66,.15))}
.gdc-landing .types-note{font-family:'Archivo',sans-serif;text-align:center;color:var(--muted);font-size:.95rem;margin-top:12px}
.gdc-landing .types-note b{color:var(--ink)}
.gdc-landing /* two-flow glow cards — colored header, .gdc-landing no box */
  .flowcards{display:flex;align-items:flex-start;gap:0;max-width:940px;margin:0 auto;border-top:1px solid var(--line-2)}
.gdc-landing .flowcards .flane{position:relative;padding:0 30px 0;counter-reset:step;display:block;flex:1 1 0;min-width:0;transition:flex-grow .45s cubic-bezier(.22,1,.36,1)}
.gdc-landing .flowcards .flane.open{flex-grow:1}
.gdc-landing .flowcards .flane.mobile{border-right:1px solid var(--line-2)}
.gdc-landing .flowcards .fh{position:relative;font-family:var(--disp);font-size:1.9rem;letter-spacing:.02em;display:flex;flex-direction:column;gap:.12rem;padding:15px 22px;margin:0 -30px 0;border-bottom:2px solid}
.gdc-landing .flowcards .fh small{font-family:var(--mono);font-size:.58rem;letter-spacing:.1em;text-transform:uppercase;color:var(--faint)}
.gdc-landing .flowcards .flane.mobile .fh{background:linear-gradient(180deg,rgba(0,245,196,.12),transparent);color:var(--neon);border-bottom-color:rgba(0,245,196,.35)}
.gdc-landing .flowcards .flane.club .fh{background:linear-gradient(180deg,rgba(245,230,66,.12),transparent);color:var(--amber);border-bottom-color:rgba(245,230,66,.35)}
.gdc-landing .flowcards .fhbtn{position:absolute;top:16px;right:20px;display:inline-flex;align-items:center;font-family:var(--mono);font-weight:700;font-size:.8rem;letter-spacing:.06em;text-transform:uppercase;background:none;border:none;padding:0;cursor:pointer;text-decoration:none;transition:opacity .15s}
.gdc-landing .flowcards .flane.mobile .fhbtn{color:var(--neon)}
.gdc-landing .flowcards .flane.club .fhbtn{color:var(--amber)}
.gdc-landing .flowcards .fhbtn:hover{opacity:.7}
.gdc-landing.gdc-signedin .flowcards .fhbtn{display:none}
.gdc-landing .flowcards .fli{counter-increment:step;padding:16px 0;border-top:1px solid var(--line);font-size:.86rem;font-weight:500;line-height:1.5;color:#c9c9d3;letter-spacing:.005em;display:grid;grid-template-columns:auto 1fr;column-gap:18px;align-items:center}
.gdc-landing .flowcards .fli:first-of-type{border-top:0}
.gdc-landing .flowcards .fli .smk{display:block;text-align:center;min-width:56px;padding-right:16px;line-height:1;font-family:var(--mono);font-weight:700;font-size:.46rem;letter-spacing:.16em;text-transform:uppercase;color:var(--faint)}
.gdc-landing .flowcards .fli .smk::after{content:counter(step,decimal-leading-zero);display:block;font-family:var(--disp);font-weight:400;font-size:1.95rem;letter-spacing:.02em;margin-top:3px}
.gdc-landing .flowcards .flane.mobile .fli .smk{border-right:2px solid var(--neon)}
.gdc-landing .flowcards .flane.club .fli .smk{border-right:2px solid var(--amber)}
.gdc-landing .flowcards .flane.mobile .fli .smk::after{color:var(--neon)}
.gdc-landing .flowcards .flane.club .fli .smk::after{color:var(--amber)}
.gdc-landing .flowcards .fli.topalign{align-items:flex-start}
.gdc-landing .flowcards .finote{margin-top:14px;font-size:.72rem;line-height:1.45;color:var(--faint);font-style:italic;font-weight:400}
.gdc-landing .flowcards .viewsample{display:inline;margin-left:8px;white-space:nowrap;font-family:var(--mono);font-weight:700;font-size:.58rem;letter-spacing:.1em;text-transform:uppercase;cursor:pointer}
.gdc-landing .flowcards .flane.mobile .viewsample{color:var(--neon)}
.gdc-landing .flowcards .flane.club .viewsample{color:var(--amber)}
.gdc-landing .flowcards .fbtn{margin-top:20px;display:inline-flex;align-items:center;gap:.55rem;font-family:var(--mono);font-size:.66rem;letter-spacing:.08em;text-transform:uppercase;font-weight:700;background:transparent;border:1px solid var(--neon);color:var(--neon);border-radius:100px;padding:.65rem 1.1rem;cursor:pointer;transition:.15s}
.gdc-landing .flowcards .fbtn:hover{background:var(--neon);color:#000}
.gdc-landing .flowcards .flane.club .fbtn{border-color:var(--amber);color:var(--amber)}
.gdc-landing .flowcards .flane.club .fbtn:hover{background:var(--amber);color:#050507}
.gdc-landing .flowcards .fh{cursor:pointer;user-select:none}
.gdc-landing .flowcards .fhtitle{position:relative;align-self:center;text-align:center;display:inline-block;white-space:nowrap}
.gdc-landing .flowcards .fh small{display:none}
.gdc-landing .flowcards .fh{overflow:hidden}
.gdc-landing .flowcards .flane.open .fhtitle{align-self:center;text-align:center;padding-left:1.2em;padding-right:1.2em;margin-left:0}
.gdc-landing .flowcards .flane.open .fh small{text-align:center}
.gdc-landing .flowcards .fhtoggle{position:absolute;right:22px;bottom:14px;width:11px;height:11px;border-right:2px solid currentColor;border-bottom:2px solid currentColor;transform:rotate(45deg);transition:transform .3s ease;opacity:.75}
.gdc-landing .flowcards .flane.open .fhtoggle{transform:rotate(-135deg);bottom:10px}
.gdc-landing .flowcards:has(.flane.open) .fh{border-top:3px solid;align-items:center;text-align:center}
.gdc-landing .flowcards:has(.flane.open) .flane.mobile .fh{border-top-color:var(--neon)}
.gdc-landing .flowcards:has(.flane.open) .flane.club .fh{border-top-color:var(--amber)}
.gdc-landing .flowcards:has(.flane.open) .flane.mobile{border-right:0}
.gdc-landing .flowcards .fbody{max-height:0;overflow:hidden}
.gdc-landing .flowcards .flane.open .fbody{max-height:1400px;padding-bottom:26px}
.gdc-landing .flowcards .flane.mobile.open .fbody{margin-left:-30px;width:calc(200% + 120px)}
.gdc-landing .flowcards .flane.club.open .fbody{margin-left:calc(-100% - 90px);width:calc(200% + 120px)}
.gdc-landing .flowcards .flane.open .fbody .fli{max-width:720px;margin-left:auto;margin-right:auto}
/* Unique open: the steps slide in from their own side (Mobile=left, Club=right),
   with a soft color wash behind them so it reads as that side without a frame. */
@keyframes gdcStepsInLeft{from{opacity:0;transform:translateX(-26px)}to{opacity:1;transform:none}}
@keyframes gdcStepsInRight{from{opacity:0;transform:translateX(26px)}to{opacity:1;transform:none}}
.gdc-landing .flowcards .flane.mobile.open .fbody{animation:gdcStepsInLeft .4s cubic-bezier(.22,1,.36,1) both;background:linear-gradient(180deg,rgba(0,245,196,.08),transparent 55%)}
.gdc-landing .flowcards .flane.club.open .fbody{animation:gdcStepsInRight .4s cubic-bezier(.22,1,.36,1) both;background:linear-gradient(180deg,rgba(245,230,66,.08),transparent 55%)}
@media(max-width:640px){
.gdc-landing .flowcards{flex-direction:column}
.gdc-landing .flowcards .flane{display:block;flex:0 0 auto}
.gdc-landing .flowcards .flane.open{flex-grow:0}
.gdc-landing .flowcards .flane.mobile{border-right:0;border-bottom:1px solid var(--line-2)}
.gdc-landing .flowcards:has(.flane.open) .fh{border-top:0}
.gdc-landing .flowcards .flane.open .fbody{margin-left:0;width:auto}
}
.gdc-landing /* features */
  .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
@media(max-width:900px){
.gdc-landing .grid{grid-template-columns:1fr 1fr}
}
@media(max-width:580px){
.gdc-landing .grid{grid-template-columns:1fr}
}
.gdc-landing .fcard{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:26px;transition:.22s}
.gdc-landing .fcard:hover{border-color:rgba(0,245,196,.35);transform:translateY(-3px)}
.gdc-landing .fcard .ic{width:46px;height:46px;border-radius:12px;background:rgba(0,245,196,.1);border:1px solid rgba(0,245,196,.22);display:grid;place-items:center;margin-bottom:16px}
.gdc-landing .fcard .ic svg{width:22px;height:22px;stroke:var(--neon)}
.gdc-landing .ficon{width:48px;height:48px;max-width:48px;border-radius:12px;object-fit:cover;display:block;margin-bottom:16px}
.gdc-landing .fcard h3{font-family:var(--disp);font-size:1.5rem;letter-spacing:.01em;margin-bottom:.35rem}
.gdc-landing .fcard p{color:var(--muted);font-size:.92rem}
.gdc-landing .fcard .pays{display:flex;flex-wrap:wrap;gap:7px;margin-top:14px}
.gdc-landing .fcard .pays span{font-family:var(--mono);font-size:.62rem;letter-spacing:.06em;text-transform:uppercase;padding:.35rem .6rem;border:1px solid var(--line-2);border-radius:100px;color:var(--muted)}
.gdc-landing .fcard .use{display:inline-block;margin-top:13px;font-family:var(--mono);font-size:.56rem;letter-spacing:.06em;text-transform:uppercase;padding:.3rem .6rem;border-radius:100px}
.gdc-landing .use.mobile{background:rgba(0,245,196,.12);color:var(--neon);border:1px solid rgba(0,245,196,.32)}
.gdc-landing .use.club{background:rgba(245,230,66,.12);color:var(--amber);border:1px solid rgba(245,230,66,.32)}
.gdc-landing .use.both{background:rgba(255,255,255,.05);color:var(--muted);border:1px solid var(--line-2)}
.gdc-landing /* features as a clean list (layout C) */
  .flist{border-top:1px solid var(--line);max-width:1000px;margin:0 auto}
.gdc-landing .flist .r{display:flex;gap:18px;align-items:center;padding:18px 6px;border-bottom:1px solid var(--line);position:relative}
.gdc-landing .flist .r img{width:50px;height:50px;border-radius:12px;object-fit:cover;flex-shrink:0}
.gdc-landing .flist h3{font-family:var(--disp);font-size:1.3rem;letter-spacing:.01em;min-width:220px}
.gdc-landing .flist p{color:var(--muted);font-size:.82rem;line-height:1.5;flex:1;margin:0}
.gdc-landing .flist .titlecol{min-width:170px}
.gdc-landing .flist .tg{position:absolute;bottom:8px;right:2px;font-family:var(--mono);font-size:.44rem;letter-spacing:.06em;text-transform:uppercase;font-weight:700;border-radius:5px;padding:.16rem .44rem;white-space:nowrap;line-height:1.3;z-index:2}
.gdc-landing .flist .tg.mobile{background:var(--neon);color:#04120d}
.gdc-landing .flist .tg.club{background:var(--amber);color:#0a0a05}
.gdc-landing .flist .tg.both{background:rgba(255,255,255,.08);color:var(--muted)}
@media(max-width:640px){
.gdc-landing .flist .r{flex-wrap:wrap}
.gdc-landing .flist h3{min-width:0;flex-basis:calc(100% - 60px)}
.gdc-landing .flist p{flex-basis:100%}
}
.gdc-landing .flist .paylist{display:block;margin-top:10px;font-family:var(--mono);font-size:.66rem;letter-spacing:.05em;text-transform:uppercase;color:var(--faint)}
.gdc-landing .flist .paylist b{font-weight:700;color:var(--ink)}
.gdc-landing .flist .paylist i{color:var(--faint);font-style:normal;margin:0 .5rem}
.gdc-landing .flist .paylist .pm-sub{color:var(--ink)}
.gdc-landing .flist .samplelink{color:var(--neon);font-family:var(--mono);font-weight:700;font-size:.62rem;letter-spacing:.08em;text-transform:uppercase;cursor:pointer;white-space:nowrap}
.gdc-landing .flist .samplelink.club{color:var(--amber)}
.gdc-landing .flist .r.framed{border:1.5px solid var(--neon);border-radius:14px;padding:18px 6px;margin:6px 0;box-shadow:0 0 0 1px rgba(0,245,196,.12),0 0 30px rgba(0,245,196,.12);background:linear-gradient(180deg,rgba(0,245,196,.05),transparent)}
.gdc-landing .flist .r.framed-amber{border:1.5px solid var(--amber);border-radius:14px;padding:18px 6px;margin:6px 0;box-shadow:0 0 0 1px rgba(245,230,66,.12),0 0 30px rgba(245,230,66,.12);background:linear-gradient(180deg,rgba(245,230,66,.05),transparent)}
.gdc-landing .roletbl.club th{color:var(--amber)}
.gdc-landing .roletbl.club .yes{color:var(--amber)}
.gdc-landing /* roles permission sample */
  .rolewrap .rolehd{font-family:var(--disp);font-size:1.5rem;letter-spacing:.02em;margin-bottom:16px}
.gdc-landing .roletbl{width:100%;border-collapse:collapse}
.gdc-landing .roletbl th{font-family:var(--mono);font-size:.6rem;letter-spacing:.1em;text-transform:uppercase;color:var(--neon);text-align:center;padding:0 6px 12px}
.gdc-landing .roletbl th.lbl{text-align:left}
.gdc-landing .roletbl td{padding:9px 6px;border-top:1px solid var(--line);text-align:center;font-size:1rem}
.gdc-landing .roletbl td.lbl{text-align:left;color:#e6e6ec;font-size:.85rem;font-family:var(--body)}
.gdc-landing .roletbl .yes{color:var(--neon)}
.gdc-landing .roletbl .no{color:#ff6b6b}
.gdc-landing .rolenote{font-size:.72rem;color:var(--faint);margin-top:14px}
.gdc-landing /* demo */
  .demo-sec{background:radial-gradient(1000px 380px at 50% -10%,rgba(0,245,196,.06),transparent),#040406}
.gdc-landing .demoshell{max-width:520px;margin:0 auto;background:var(--card);border:1px solid var(--line-2);border-radius:18px;overflow:hidden;box-shadow:0 40px 90px rgba(0,0,0,.6)}
.gdc-landing .dhead{display:flex;align-items:center;gap:.55rem;padding:15px 20px;border-bottom:1px solid var(--line)}
.gdc-landing .dhead .b{font-family:var(--disp);font-size:1.2rem;letter-spacing:.02em;display:flex;align-items:center;gap:.5rem}
.gdc-landing .dhead .b .m{width:26px;height:26px;border-radius:8px;background:#111 center/cover}
.gdc-landing .dhead .tag{margin-left:auto;font-family:var(--mono);font-size:.62rem;letter-spacing:.08em;text-transform:uppercase;color:var(--faint);border:1px solid var(--line);padding:.24rem .55rem;border-radius:100px}
.gdc-landing .prog{display:flex;gap:6px;padding:16px 20px 2px}
.gdc-landing .prog i{flex:1;height:5px;border-radius:99px;background:rgba(255,255,255,.09);transition:.3s}
.gdc-landing .prog i.on{background:var(--neon)}
.gdc-landing .dbody{padding:22px 20px 6px;min-height:302px}
.gdc-landing .dbody .sl{font-family:var(--mono);font-size:.66rem;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--neon);margin-bottom:.5rem}
.gdc-landing .dbody h3{font-family:var(--disp);font-size:1.9rem;letter-spacing:.01em;margin-bottom:1.1rem}
.gdc-landing .lab{font-family:var(--mono);font-size:.66rem;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);margin-bottom:.5rem}
.gdc-landing .chips{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px}
.gdc-landing .chip{font-family:var(--mono);font-size:.72rem;letter-spacing:.04em;text-transform:uppercase;padding:.58rem .9rem;border-radius:100px;border:1px solid var(--line-2);background:rgba(255,255,255,.02);cursor:pointer;transition:.14s}
.gdc-landing .chip:hover{border-color:rgba(0,245,196,.5)}
.gdc-landing .chip.sel{background:var(--neon);border-color:var(--neon);color:#000;font-weight:700}
.gdc-landing .fld{width:100%;padding:.82rem .95rem;border-radius:11px;border:1px solid var(--line-2);background:rgba(255,255,255,.02);color:var(--ink);font-family:var(--body);font-size:.95rem;margin-bottom:14px}
.gdc-landing .fld:focus{outline:none;border-color:var(--neon)}
.gdc-landing .quote{background:rgba(255,255,255,.02);border:1px solid var(--line);border-radius:13px;padding:16px 18px;margin-bottom:16px}
.gdc-landing .ql{display:flex;justify-content:space-between;padding:.36rem 0;font-size:.92rem;color:var(--muted)}
.gdc-landing .ql b{color:var(--ink);font-family:var(--mono);font-weight:700}
.gdc-landing .qtot{border-top:1px dashed var(--line-2);margin-top:.4rem;padding-top:.6rem !important}
.gdc-landing .qtot span:first-child{font-family:var(--disp);font-size:1.2rem;letter-spacing:.02em;color:var(--ink)}
.gdc-landing .qtot b{color:var(--neon);font-family:var(--disp);font-size:1.4rem}
.gdc-landing .pm{display:flex;gap:8px;margin-bottom:16px}
.gdc-landing .pm div{flex:1;text-align:center;font-family:var(--mono);font-size:.7rem;letter-spacing:.05em;text-transform:uppercase;padding:.72rem;border-radius:100px;border:1px solid var(--line-2);background:rgba(255,255,255,.02);cursor:pointer;transition:.14s}
.gdc-landing .pm div.sel{border-color:var(--neon);background:rgba(0,245,196,.12);color:var(--neon)}
.gdc-landing .dfoot{display:flex;align-items:center;gap:.7rem;padding:6px 20px 22px}
.gdc-landing .dfoot .back{margin-right:auto;font-family:var(--mono);font-size:.72rem;letter-spacing:.06em;text-transform:uppercase;color:var(--faint);background:none;border:0;cursor:pointer}
.gdc-landing .dfoot .back:hover{color:var(--ink)}
.gdc-landing .succ{text-align:center;padding:4px 0}
.gdc-landing .succ .ok{width:64px;height:64px;border-radius:50%;background:rgba(0,245,196,.14);border:1px solid rgba(0,245,196,.3);display:grid;place-items:center;margin:4px auto 14px}
.gdc-landing .summ{text-align:left;background:rgba(255,255,255,.02);border:1px solid var(--line);border-radius:13px;padding:14px 16px;margin:14px 0}
.gdc-landing .summ .r{display:flex;justify-content:space-between;padding:.3rem 0;font-size:.88rem;color:var(--muted)}
.gdc-landing .summ .r b{color:var(--ink);font-family:var(--mono);font-weight:700}
.gdc-landing .fadein{animation:fu .34s cubic-bezier(.2,.8,.2,1)}
@keyframes fu{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
.gdc-landing /* setup walkthrough bits */
  .setwrap{border:1px solid var(--line);border-radius:12px;overflow:hidden;margin-bottom:14px}
.gdc-landing .setrow{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:.7rem .9rem;border-top:1px solid var(--line);font-size:.9rem;color:var(--muted)}
.gdc-landing .setrow:first-child{border-top:0}
.gdc-landing .setrow b{color:var(--ink);font-family:var(--mono);font-weight:700;font-size:.78rem;letter-spacing:.03em}
.gdc-landing .paysel{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.gdc-landing .paysel span{font-family:var(--mono);font-size:.58rem;letter-spacing:.04em;text-transform:uppercase;padding:.26rem .5rem;border-radius:100px;border:1px solid var(--neon);color:var(--neon)}
.gdc-landing .pkgrow{display:flex;justify-content:space-between;align-items:center;padding:.65rem .9rem;border:1px solid var(--line);border-radius:11px;margin-bottom:8px;font-family:var(--mono);font-size:.82rem;color:var(--muted)}
.gdc-landing .pkgrow .v{font-family:var(--disp);font-size:1.25rem;color:var(--ink);letter-spacing:.02em}
.gdc-landing .ctr{border:1px solid var(--line);border-radius:11px;padding:14px 16px;font-size:.8rem;color:var(--muted);line-height:1.55;background:rgba(255,255,255,.02);position:relative;max-height:150px;overflow:hidden;margin-bottom:14px}
.gdc-landing .ctr::after{content:"";position:absolute;left:0;right:0;bottom:0;height:46px;background:linear-gradient(transparent,var(--card))}
.gdc-landing .ctr h5{font-family:var(--disp);font-size:1.1rem;color:var(--ink);letter-spacing:.02em;margin-bottom:.4rem}
.gdc-landing .dim{color:var(--muted)}
.gdc-landing .livebox{text-align:center}
.gdc-landing .livebox .url{font-family:var(--mono);font-size:.92rem;color:var(--neon);background:rgba(0,245,196,.1);border:1px solid rgba(0,245,196,.3);border-radius:100px;padding:.55rem 1rem;display:inline-block;margin:.5rem 0 1.1rem}
.gdc-landing .mini-pipe{display:flex;margin-top:8px}
.gdc-landing .mini-pipe .pn{flex:1;text-align:center;position:relative;font-family:var(--mono);font-size:.55rem;letter-spacing:.03em;text-transform:uppercase;color:var(--muted)}
.gdc-landing .mini-pipe .pn .c{width:34px;height:34px;border-radius:50%;border:1px solid var(--neon);background:rgba(0,245,196,.12);display:grid;place-items:center;margin:0 auto 6px;color:var(--neon);font-family:var(--disp);font-size:.95rem}
.gdc-landing .mini-pipe .pn:not(:last-child)::after{content:"";position:absolute;top:16px;left:50%;width:100%;height:2px;background:linear-gradient(90deg,var(--neon),rgba(0,245,196,.2));z-index:0}
/* Sleek/premium look: separate rounded cards, each tinted with its tier --accent
   (a hero band up top), the name in the price's font, and a Most Popular
   treatment (accent border + glow + top-right label). */
.gdc-landing .price{display:grid;grid-template-columns:repeat(5,1fr);gap:14px;max-width:1220px;margin:0 auto;align-items:stretch}
@media(max-width:980px){
.gdc-landing .price{grid-template-columns:repeat(2,1fr)}
}
@media(max-width:560px){
.gdc-landing .price{grid-template-columns:1fr}
}
/* Signed in → Free card is hidden, so drop the grid to 4 columns. */
@media(min-width:981px){
.gdc-landing.gdc-signedin .price{grid-template-columns:repeat(4,1fr)}
}
/* Each tier is its own floating card, tinted by --accent. */
.gdc-landing .plan{--accent:var(--muted);position:relative;display:flex;flex-direction:column;background:var(--card);border:1px solid var(--line);border-radius:20px;overflow:hidden;box-shadow:0 1px 0 rgba(255,255,255,.04) inset,0 24px 48px -32px rgba(0,0,0,.9);transition:transform .2s cubic-bezier(.2,.8,.2,1),border-color .2s}
.gdc-landing .plan:hover{transform:translateY(-3px);border-color:rgba(255,255,255,.14)}
/* Per-tier accent colors. */
.gdc-landing .plan.free{--accent:#cfd6d4;background:linear-gradient(180deg,#171a20 0%,#171a20 45%,#0c0c11 80%)}
.gdc-landing .plan.starter{--accent:#9aa3a0}
.gdc-landing .plan.pro{--accent:#00e0a4}
.gdc-landing .plan.premium{--accent:#31d0ff}
.gdc-landing .plan.enterprise{--accent:#f5c451}
/* Featured (Most Popular) card — accent border + glow. */
.gdc-landing .plan.pro{border-color:color-mix(in srgb,var(--accent) 55%,transparent);box-shadow:0 0 0 1px color-mix(in srgb,var(--accent) 25%,transparent),0 30px 60px -34px color-mix(in srgb,var(--accent) 45%,transparent)}
.gdc-landing .plan.pro:hover{border-color:color-mix(in srgb,var(--accent) 70%,transparent)}
/* Hero band — tinted with the tier accent. */
.gdc-landing .plan .hero{position:relative;padding:24px 22px 20px;background:radial-gradient(120% 120% at 15% 0%,color-mix(in srgb,var(--accent) 22%,transparent),transparent 60%),linear-gradient(180deg,color-mix(in srgb,var(--accent) 12%,transparent),transparent);border-bottom:1px solid var(--line)}
.gdc-landing .plan .hero::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:1px;background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--accent) 70%,transparent),transparent)}
.gdc-landing .plan .body{display:flex;flex-direction:column;flex:1;padding:20px 22px 22px}
/* Plan name — same font as the price (--disp), accent-colored eyebrow. */
.gdc-landing .plan .pn{font-family:var(--body);font-weight:700;font-size:.82rem;letter-spacing:.1em;text-transform:uppercase;color:var(--accent);line-height:1}
.gdc-landing .plan .amt{font-family:var(--body);font-weight:600;font-size:2.5rem;letter-spacing:-.03em;margin:.5rem 0 .1rem;color:#fff}
.gdc-landing .plan .amt span{font-family:var(--mono);font-size:.66rem;color:var(--faint)}
/* Monthly / Annual billing toggle. The plan cards carry BOTH prices as .p-mo /
   .p-yr spans; a class on .price (bill-mo | bill-yr) swaps which shows, so the
   flip is pure CSS and every card updates at once. .amt wrappers must be re-sized
   to the big price font because the generic ".amt span" rule above would shrink
   them. */
.gdc-landing .plan .amt .p-mo,.gdc-landing .plan .amt .p-yr{font-family:var(--body);font-weight:600;font-size:2.5rem;letter-spacing:-.03em;color:#fff}
.gdc-landing .price .p-yr{display:none}
.gdc-landing .price.bill-yr .p-mo{display:none}
.gdc-landing .price.bill-yr .p-yr{display:inline}
.gdc-landing .billtoggle{display:inline-flex;gap:0;margin-top:1.1rem;border:1px solid var(--line-2);border-radius:100px;padding:4px;background:rgba(255,255,255,.03)}
.gdc-landing .billopt{font-family:var(--mono);font-weight:700;font-size:.72rem;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);background:transparent;border:none;border-radius:100px;padding:.6rem 1.1rem;cursor:pointer;display:inline-flex;align-items:center;gap:.4rem;transition:.15s}
.gdc-landing .billopt.on{background:var(--neon);color:#000}
.gdc-landing .billopt .save{font-size:.6rem;color:var(--neon)}
.gdc-landing .billopt.on .save{color:#000}
.gdc-landing .plan .yr{font-family:var(--mono);font-size:.58rem;letter-spacing:.05em;color:var(--faint);text-transform:uppercase}
.gdc-landing .plan ul{list-style:none;margin:0 0 18px;flex:1}
/* Block layout with the check absolutely positioned at the left, so the label
   text AND its "(Mobile DJs)" / "(Club/Bar DJs)" qualifier flow as ordinary
   wrapping text. (The old flexbox made the qualifier a separate flex item that
   wrapped into a broken second column.) When the qualifier doesn't fit it drops
   to the next line, hugging under the label. */
.gdc-landing .plan li{padding:.4rem 0 .4rem 22px;position:relative;color:var(--ink);font-size:.8rem;line-height:1.35;text-transform:capitalize}
.gdc-landing .plan li svg{position:absolute;left:0;top:calc(.4rem + 3px);width:15px;height:15px;stroke:var(--neon);fill:none}
/* Qualifier tag: smaller, kept on one line (wraps as a whole under the label),
   colour-coded — green for Mobile-DJ features, amber for Club/Bar-DJ features. */
.gdc-landing .plan li .tq{font-size:.7rem;font-weight:600;white-space:nowrap}
.gdc-landing .plan li.mob-only .tq{color:var(--neon)}
.gdc-landing .plan li.club-only .tq{color:var(--amber)}
/* New / increased for this tier — bold + neon green. Regular rows stay white. */
.gdc-landing .plan li.hot{color:var(--neon);font-weight:700}
.gdc-landing .plan li.hot svg{stroke:var(--neon)}
/* Not included on this tier — dim row + dim X. */
.gdc-landing .plan li.off{color:var(--faint)}
.gdc-landing .plan li.off svg{stroke:var(--faint);opacity:.5}
.gdc-landing .plan li.no{color:var(--faint);font-style:italic;padding-left:22px;position:relative}
.gdc-landing .plan li.no::before{content:"—";position:absolute;left:2px;color:var(--faint)}
/* Raised $ on the price, matching /subscribe. */
.gdc-landing .plan .amt .cur{font-size:1.35rem;vertical-align:top;margin-right:1px;color:#fff;font-family:var(--body);font-weight:600}
.gdc-landing .plan .btn{width:100%;justify-content:center;margin-top:auto}
.gdc-landing .best{position:absolute;top:16px;right:18px;z-index:2;font-family:var(--mono);font-size:.62rem;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--accent);background:none;padding:0;border-radius:0}
/* When a subscriber views the pricing, the neon-green featured treatment ALSO
   marks the plan they manage (their current tier). "Most Popular" stays on Pro. */
/* Current-plan treatment matches the manage-subscription page: the card keeps
   its OWN tier color (e.g. Premium Pro stays blue) and only picks up a neon
   "current" border/glow — we do NOT override --accent here, which would recolor
   the whole card green. */
.gdc-landing .plan.is-current-plan{border-color:color-mix(in srgb,#00e0a4 55%,transparent);box-shadow:0 0 0 1px color-mix(in srgb,#00e0a4 25%,transparent),0 30px 60px -34px color-mix(in srgb,#00e0a4 45%,transparent)}
.gdc-landing .band{position:relative;overflow:hidden;border:1px solid var(--line-2);border-radius:22px;padding:66px 40px;text-align:center;background:radial-gradient(700px 300px at 50% 0,rgba(0,245,196,.1),transparent)}
.gdc-landing .band h2{font-family:var(--disp);font-size:clamp(2.4rem,5vw,3.6rem);letter-spacing:.01em;margin-bottom:.6rem}
.gdc-landing .band p{color:var(--muted);margin-bottom:1.6rem;font-size:1.04rem}
.gdc-landing footer{border-top:1px solid var(--line);padding:34px 0}
.gdc-landing .frow{display:flex;justify-content:space-between;flex-wrap:wrap;gap:14px;align-items:center;font-family:var(--mono);font-size:.72rem;letter-spacing:.08em;text-transform:uppercase;color:var(--faint)}
.gdc-landing .frow a:hover{color:var(--ink)}
.gdc-landing .frow .wm{font-family:var(--disp);font-size:1.2rem;letter-spacing:.02em;color:var(--muted)}
.gdc-landing /* how it works (text) */
  .howtabs{display:flex;gap:8px;justify-content:center;margin-bottom:28px}
.gdc-landing .howtab{font-family:var(--mono);font-size:.72rem;letter-spacing:.06em;text-transform:uppercase;padding:.62rem 1.2rem;border-radius:100px;border:1px solid var(--line-2);background:rgba(255,255,255,.02);color:var(--muted);cursor:pointer;transition:.15s}
.gdc-landing .howtab.on{background:var(--neon);border-color:var(--neon);color:#000;font-weight:700}
.gdc-landing .howcard{max-width:680px;margin:0 auto;background:var(--card);border:1px solid var(--line);border-radius:18px;padding:30px 32px}
.gdc-landing .howstep{display:grid;grid-template-columns:26px 1fr;gap:14px;align-items:start;min-height:52px;padding:6px 0}
.gdc-landing .howstep .num{font-family:var(--disp);font-size:1.4rem;color:var(--neon);line-height:1.1}
.gdc-landing .howstep .t{font-size:.92rem;color:var(--ink);padding-top:2px}
.gdc-landing .howstep .optional{color:var(--faint);font-size:.8rem;font-family:var(--mono);letter-spacing:.04em}
.gdc-landing .hownote{margin-top:auto;padding:18px 0 0;border-top:1px solid var(--line);color:var(--muted);font-size:.93rem;line-height:1.55;min-height:88px}
@media(max-width:760px){
.gdc-landing .hownote{min-height:0}
}
.gdc-landing .hownote b{color:var(--ink)}
.gdc-landing .howgrid{display:grid;grid-template-columns:1fr 1fr;gap:16px;max-width:920px;margin:0 auto}
@media(max-width:760px){
.gdc-landing .howgrid{grid-template-columns:1fr}
}
.gdc-landing .howcol{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:26px 28px;display:flex;flex-direction:column;overflow:hidden}
.gdc-landing .howh{font-family:var(--disp);font-size:1.7rem;letter-spacing:.01em;margin:-26px -28px 20px;padding:16px 28px;border-radius:18px 18px 0 0}
.gdc-landing .howcol.mobile .howh{background:var(--neon);color:#04120d}
.gdc-landing .howcol.club .howh{background:var(--amber);color:#141200}
.gdc-landing .howcol.club .howstep .num{color:var(--amber)}
.gdc-landing .reveal{opacity:0;transform:translateY(22px);transition:.7s cubic-bezier(.2,.8,.2,1)}
.gdc-landing .reveal.in{opacity:1;transform:none}
.gdc-landing .searchbar{border-bottom:1px solid var(--line);background:#000}
.gdc-landing .searchbar .wrap{display:flex;align-items:center;gap:4px;padding-top:16px;padding-bottom:16px;max-width:none;margin:0;padding-left:4rem;padding-right:4rem;position:relative}
/* Owner setup stepper. Default: in the flow, right of the search box. */
.gdc-landing #gdc-setup-slot{justify-content:flex-end}
/* While the setup stepper is showing, give the search row extra height so its
   three rows (title, track, labels) have vertical breathing room and never
   touch the top/bottom edge. Scoped to the stepper-active state only. */
.gdc-landing .searchbar .wrap.gdc-checklist-active{padding-top:28px;padding-bottom:28px}
/* WIDE screens only: there's room for the search box AND a page-centered
   checklist, so absolutely center it across the whole row. */
@media(min-width:1261px){
.gdc-landing #gdc-setup-slot{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);flex:none;justify-content:center;pointer-events:none;max-width:calc(100% - 8rem)}
.gdc-landing #gdc-setup-slot>*{pointer-events:auto}
}
/* NARROWER than that: a centered checklist would collide with the search box.
   So when the first-time checklist is active, hide the search box entirely and
   give the whole row to the (centered) checklist. */
@media(max-width:1260px){
.gdc-landing .searchbar .wrap.gdc-checklist-active .searchfield,
.gdc-landing .searchbar .wrap.gdc-checklist-active .searchbtn{display:none}
.gdc-landing .searchbar .wrap.gdc-checklist-active #gdc-setup-slot{justify-content:center}
}
@media(max-width:900px){
.gdc-landing .searchbar .wrap{padding-left:1.2rem;padding-right:1.2rem}
}
.gdc-landing .searchfield{width:300px;max-width:100%;display:flex;align-items:center;gap:.6rem;padding:.5rem .9rem;background:#0c0c11;border:1px solid rgba(255,255,255,.14);border-radius:12px;transition:border-color .2s,box-shadow .2s}
.gdc-landing .searchfield:focus-within{border-color:var(--neon);box-shadow:0 0 0 4px rgba(0,245,196,.1)}
.gdc-landing .searchfield svg{width:18px;height:18px;stroke:var(--faint);fill:none;flex-shrink:0}
.gdc-landing .searchfield input{flex:1;background:none;border:none;outline:none;color:var(--ink);font-family:var(--body);font-size:.95rem;min-width:0}
.gdc-landing .searchfield input::placeholder{color:var(--faint)}
.gdc-landing .searchfield input:-webkit-autofill, .gdc-landing .searchfield input:-webkit-autofill:hover, .gdc-landing .searchfield input:-webkit-autofill:focus, .gdc-landing .searchfield input:-webkit-autofill:active{-webkit-text-fill-color:var(--ink);-webkit-box-shadow:0 0 0 1000px #0c0c11 inset;caret-color:var(--ink);transition:background-color 9999s ease-in-out 0s}
.gdc-landing .searchfield .flagpick{flex-shrink:0;display:inline-flex;align-items:center;gap:3px;cursor:pointer;position:relative}
.gdc-landing .searchfield .flagcur{font-size:1.05rem;line-height:1}
.gdc-landing .searchfield .flagcaret{width:10px;height:7px;color:var(--faint);flex-shrink:0}
.gdc-landing .searchfield .flagsel{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;border:0;-webkit-appearance:none;appearance:none}
.gdc-landing .searchfield .flagsel option{background:#0c0c11;color:var(--ink);font-size:1rem}
.gdc-landing .searchbtn{flex-shrink:0;width:38px;height:38px;display:flex;align-items:center;justify-content:center;background:none;border:none;border-radius:0;cursor:pointer;font-size:20px;line-height:1;padding:0}
.gdc-landing .searchbtn svg{width:18px;height:18px;stroke:var(--neon);fill:none}
/* "Booking Requested" section: two figures side by side (phone left, laptop
   right), both images the SAME height (width auto → scaled, never cropped). */
/* Option 3 — framed step cards: each image on a dark card with a thin neon
   border + soft glow, caption on top. */
.gdc-landing .brgrid{display:flex;flex-wrap:wrap;gap:22px;align-items:stretch;justify-content:center;max-width:1160px;margin:0 auto}
/* The laptop card grows to fill the leftover width; the phone card keeps its
   natural size — so the computer renders as large as the row allows. */
.gdc-landing .brgrid figure{margin:0;display:flex;flex-direction:column;align-items:center;gap:6px;background:linear-gradient(180deg,#0c0c11,#000);border:1px solid rgba(0,245,196,.28);border-radius:18px;padding:14px 14px 18px;box-shadow:0 0 40px rgba(0,245,196,.10)}
.gdc-landing .brgrid .brstep{font-family:var(--mono);font-size:.62rem;font-weight:700;letter-spacing:.24em;text-transform:uppercase;color:var(--neon)}
.gdc-landing .brgrid figcaption{font-family:var(--disp);font-size:clamp(1.3rem,2.2vw,1.8rem);letter-spacing:.02em;text-transform:uppercase;color:var(--ink);text-align:center;margin-bottom:8px}
.gdc-landing .brgrid img{height:320px;width:auto;max-width:100%;border-radius:10px;display:block}
.gdc-landing .brgrid .brimgwrap{position:relative;display:inline-block;line-height:0}
/* Neon tapered arrow connecting Step 1 → Step 2 (centered between the cards).
   Same gradient-tail arrow as the "drop into your dashboard" one, rotated to
   point right while the cards sit side by side. */
.gdc-landing .brgrid .brarrow{display:flex;align-items:center;justify-content:center;flex:0 0 auto;align-self:center;color:var(--neon)}
.gdc-landing .brgrid .brarrow svg{width:34px;height:58px;transform:rotate(-90deg);filter:drop-shadow(0 0 10px rgba(0,245,196,.5))}
/* Connector under the two step cards → the interactive dashboard sample (Step 3). */
.gdc-landing .brnext{display:flex;flex-direction:column;align-items:center;gap:12px;margin:34px auto 0;color:var(--neon)}
.gdc-landing .brnext .brnextlabel{font-family:var(--mono);font-size:.6rem;letter-spacing:.16em;text-transform:uppercase;color:var(--muted)}
.gdc-landing .brnext svg{width:40px;height:70px;filter:drop-shadow(0 0 10px rgba(0,245,196,.5))}
.gdc-landing #dashsample .brstep3{display:inline-block;font-family:var(--mono);font-size:.62rem;font-weight:700;letter-spacing:.24em;text-transform:uppercase;color:var(--neon);margin-bottom:10px}
.gdc-landing #financesample .finsample{max-width:1040px;margin:8px auto 0}
.gdc-landing #financesample .finsample img{display:block;width:100%;height:auto}
/* Subtle role tag over each image: Host on the phone, DJ on the laptop. */
.gdc-landing .brgrid .brtag{position:absolute;right:12px;top:12px;font-family:var(--mono);font-size:.5rem;letter-spacing:.22em;text-transform:uppercase;color:rgba(255,255,255,.55);background:rgba(0,0,0,.4);padding:3px 8px;border-radius:5px;line-height:1}
@media(max-width:760px){.gdc-landing .brgrid{gap:16px}.gdc-landing .brgrid .brarrow{width:100%}.gdc-landing .brgrid .brarrow svg{transform:none}.gdc-landing .brgrid figure{width:100%;padding:12px 12px 16px}.gdc-landing .brgrid .brimgwrap{width:100%;height:260px;display:flex;align-items:center;justify-content:center;overflow:hidden}.gdc-landing .brgrid img{height:auto;width:auto;max-width:100%;max-height:100%}}`;

const LANDING_BODY = String.raw`

<div class="searchbar">
  <div class="wrap">
    <form class="searchfield" role="search" onsubmit="var q=this.q.value.trim();location.href='/djs'+(q?('?q='+encodeURIComponent(q)):'');return false;">
      <svg viewBox="0 0 24 24" stroke-width="2.2"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>
      <input type="text" name="q" placeholder="Search by zip or DJ name…" aria-label="Search by zip or DJ name">
      <label class="flagpick" aria-label="Country">
        <span class="flagcur">🇺🇸</span>
        <svg class="flagcaret" viewBox="0 0 12 8" aria-hidden="true"><path d="M1 1l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>
        <select class="flagsel" name="cc" onchange="this.closest('.flagpick').querySelector('.flagcur').textContent=this.selectedOptions[0].text.trim().split(' ')[0]">
          <option value="us">🇺🇸 United States</option>
          <option value="gb">🇬🇧 United Kingdom</option>
          <option value="ca">🇨🇦 Canada</option>
          <option value="au">🇦🇺 Australia</option>
          <option value="de">🇩🇪 Germany</option>
          <option value="fr">🇫🇷 France</option>
          <option value="nl">🇳🇱 Netherlands</option>
          <option value="es">🇪🇸 Spain</option>
          <option value="it">🇮🇹 Italy</option>
          <option value="br">🇧🇷 Brazil</option>
          <option value="mx">🇲🇽 Mexico</option>
          <option value="jp">🇯🇵 Japan</option>
          <option value="za">🇿🇦 South Africa</option>
          <option value="nz">🇳🇿 New Zealand</option>
          <option value="ie">🇮🇪 Ireland</option>
          <option value="se">🇸🇪 Sweden</option>
          <option value="no">🇳🇴 Norway</option>
          <option value="dk">🇩🇰 Denmark</option>
          <option value="be">🇧🇪 Belgium</option>
          <option value="ch">🇨🇭 Switzerland</option>
          <option value="pt">🇵🇹 Portugal</option>
        </select>
      </label>
    </form>
    <button class="searchbtn" type="button" aria-label="Use my location" title="Use my location" onclick="var b=this;if(!navigator.geolocation){alert('Your browser does not support location.');return;}b.style.opacity='.5';navigator.geolocation.getCurrentPosition(function(p){location.href='/djs?lat='+p.coords.latitude+'&lng='+p.coords.longitude;},function(err){b.style.opacity='1';if(err&&err.code===1){alert('Location is blocked for this site. Enable it in your browser: click the lock icon in the address bar → Site settings → Location → Allow, then tap the pin again.');}else{location.href='/djs?near=1';}},{enableHighAccuracy:true,timeout:10000});">
      📍
    </button>
    <!-- Owner setup stepper portals in here so it shares the search row. -->
    <div id="gdc-setup-slot" style="flex:1;min-width:0;display:flex;justify-content:center;overflow:visible"></div>
  </div>
</div>

<!-- HERO (DJ-first) -->
<section class="hero">
  <div class="hero-bg"></div>
  <div class="wrap herogrid">
    <div>
      <div class="label">Built for working DJs</div>
      <h1>THE <span class="a">ENTIRE BOOKING PROCESS</span> IN ONE PLATFORM</h1>
      <p class="lede">Global DJ Connect turns the booking process into one link or QR code you share with clients — instant quotes, contracts and deposits handled, money straight to your account. <b class="hl">0% platform cut.</b></p>
      <div class="hero-cta">
        <a class="btn btn-neon pn-out" href="#" onclick="if(window.__gdcAuthed){location.href='/subscribe';}else{window.dispatchEvent(new CustomEvent('gdc:open-auth',{detail:{mode:'signup'}}));}return false;">Create your DJ page →</a>
        <a class="btn btn-ghost" href="#how">See how it works</a>
      </div>
    </div>
  </div>
</section>

<div class="capbar">
  <div class="wrap"><div class="capcards"><div class="capcard" role="button" tabindex="0" data-cap="profile" onclick="openCap('profile',this)" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openCap('profile',this);}"><div class="ph"><img src="/cap-profile.webp" alt="" loading="lazy"></div><div class="txt"><h3>DJ Profile</h3><p>Your shareable DJ profile.</p></div></div><div class="capcard" role="button" tabindex="0" data-cap="booking" onclick="openCap('booking',this)" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openCap('booking',this);}"><div class="ph"><img src="/cap-booking.webp" alt="" loading="lazy"></div><div class="txt"><h3>Booking Engine</h3><p>A live availability calendar with one click to send booking request.</p></div></div><div class="capcard" role="button" tabindex="0" data-cap="contracts" onclick="openCap('contracts',this)" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openCap('contracts',this);}"><div class="ph"><img src="/cap-contracts.webp" alt="" loading="lazy"></div><div class="txt"><h3>Contracts &amp; Event Details</h3><p>E-Sign Contracts.</p></div></div><div class="capcard" role="button" tabindex="0" data-cap="payments" onclick="openCap('payments',this)" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openCap('payments',this);}"><div class="ph"><img src="/cap-payments.webp" alt="" loading="lazy"></div><div class="txt"><h3>Payments</h3><p>Deposits, balance request with branded invoices and receipts.</p></div></div><div class="capcard" role="button" tabindex="0" data-cap="business" onclick="openCap('business',this)" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openCap('business',this);}"><div class="ph"><img src="/cap-business.webp" alt="" loading="lazy"></div><div class="txt"><h3>Business &amp; Insights</h3><p>Finance dashboard, reports and projections.</p></div></div><div class="capcard" role="button" tabindex="0" data-cap="assistant" onclick="openCap('assistant',this)" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openCap('assistant',this);}"><div class="ph"><img src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20261109_085408_74da6168-2eeb-4a14-ade5-47450a436801.png" alt="" loading="lazy"></div><div class="txt"><h3>AI Assistant</h3><p>AI helpers for you and your clients.</p></div></div></div>
  <div class="cappanel" id="cappanel"><button class="cappanel-x" aria-label="Close" onclick="closeCap()">&times;</button>
    <div class="cappanel-inner">
    <div class="cappanel-body" data-cap="profile"><h4>DJ Profile</h4><p>Your public profile is your home base on Global DJ Connect — reached by QR code, a URL link, or found through search of the site. Add photos, bio, mixes, video and social links so hosts get the full picture of what you offer their event. The booking calendar is the centerpiece, and a host or promoter can send a booking request with one click.</p></div>
    <div class="cappanel-body" data-cap="booking"><h4>Booking Engine</h4><p>The host picks event type, date, time and venue, and your pricing builds the quote automatically — the details and quote are then sent to you for approval. Prefer not to display prices? Turn on &ldquo;request a price&rdquo; instead: the host enters their info and selects their requirements, and a booking request is emailed to you to add a price.</p></div>
    <div class="cappanel-body" data-cap="contracts"><h4>Contracts &amp; Event Details</h4><p>Built-in e-sign contracts: upload your own and set the fields once, and each booking auto-populates its details onto the contract, ready for you to approve and send in one click. No contract? Work off a pre-built one. Once signed, both parties are emailed a copy. Event details carry through too — send a planner &amp; playlist for mobile events, or a technical &amp; hospitality rider and a guest list for club/bar nights.</p></div>
    <div class="cappanel-body" data-cap="payments"><h4>Payments</h4><p><b>Deposit:</b> Set the deposit % you require and Global DJ Connect calculates it for each booking — click Request Deposit and the host is emailed a request with every payment option you accept.</p><p><b>Balance:</b> The balance auto-calculates after the deposit and is sent to the host in one click. Once it&rsquo;s marked paid, a branded receipt is emailed automatically. For mobile DJs, overtime can be sent separately, with a total receipt covering the event and the overtime.</p><p>Money is sent straight to your account — we never take a % of the transaction. Credit card, PayPal, Venmo, Cash App, Zelle, Check or Cash.</p></div>
    <div class="cappanel-body" data-cap="business"><h4>Business &amp; Insights</h4><p>A finance dashboard with reports and projections keeps the business side in view. Every completed event moves to past bookings with its contract, planner or rider, guest list and receipts still attached. Create promo codes or a site-wide discount, sync all bookings to your Google or Apple calendar, and embed your live availability calendar on your own website.</p></div>
    <div class="cappanel-body" data-cap="assistant"><h4>AI Assistant</h4><p>Two AI assistants, powered by Global DJ Connect. On your public profile, an <b>AI Booking Assistant</b> answers your clients&rsquo; questions — pricing ranges, what&rsquo;s included, equipment, travel, payment options — and starts their booking request for you to approve. In your dashboard, <b>Your AI Assistant</b> answers questions about your own bookings and earnings and helps you find anything in the app. Both are read-only, never take payment or confirm a booking on their own, and you control them from your settings.</p></div>
    </div>
  </div></div>
</div>

<!-- TWO DJ TYPES + THEIR PIPELINES -->
<section id="built">
  <div class="wrap">
    <div class="shead reveal">
      <div class="label">Choose your lane</div>
      <h2>TWO SEPARATE BOOKING FLOWS</h2>
      <p>Pick the flow for the type of DJ you are. <span style="color:var(--neon);font-weight:600">Mobile DJs</span> book events via packages, while <span style="color:var(--amber);font-weight:600">Club/Bar DJs</span> book with specific equipment requirements and a choice of flat or hourly rate.</p>
    </div>
    <div class="flowcards reveal">
      <div class="flane mobile">
        <div class="fh" onclick="toggleFlane(this)"><span class="fhtitle">Mobile DJs</span><small>Booking Process</small><a class="fhbtn" href="/signup?type=dj&amp;dj=mobile" onclick="event.stopPropagation()">Sign Up</a><span class="fhtoggle" aria-hidden="true"></span></div>
        <div class="fbody">
        <div class="fli"><span class="smk">Step</span><div>Host selects date, time &amp; venue. The packages display and rates calculate. The host selects a package. The booking request is sent to you for a decision. <a class="viewsample" onclick="openLB('lbMobile')">Booking request sample</a></div></div>
        <div class="fli"><span class="smk">Step</span>You approve or deny the request</div>
        <div class="fli"><span class="smk">Step</span>Contract selected, signed &amp; sent</div>
        <div class="fli"><span class="smk">Step</span>Request deposit to lock in the date</div>
        <div class="fli"><span class="smk">Step</span>Planner &amp; playlist sent to the host</div>
        <div class="fli"><span class="smk">Step</span>Invoice internally generated and sent at your discretion</div>
        <div class="fli topalign"><span class="smk">Step</span>Receipt auto‑sent once invoice is marked paid</div>
        </div>
      </div>
      <div class="flane club">
        <div class="fh" onclick="toggleFlane(this)"><span class="fhtitle">Club / Bar DJs</span><small>Booking Process</small><a class="fhbtn" href="/signup?type=dj&amp;dj=club" onclick="event.stopPropagation()">Sign Up</a><span class="fhtoggle" aria-hidden="true"></span></div>
        <div class="fbody">
        <div class="fli"><span class="smk">Step</span><div>Host / promoter selects a date and equipment option. The rate is calculated and the booking request is sent to you for decision <a class="viewsample" onclick="openLB('lbClub')">Booking request sample</a></div></div>
        <div class="fli"><span class="smk">Step</span>You approve, deny, or counter‑offer the request</div>
        <div class="fli"><span class="smk">Step</span>Contract selected, signed &amp; sent</div>
        <div class="fli"><span class="smk">Step</span>Rider sent to host / promoter</div>
        <div class="fli"><span class="smk">Step</span>Guest list collected for the night</div>
        <div class="fli"><span class="smk">Step</span>Invoice internally generated and sent at your discretion</div>
        <div class="fli topalign"><span class="smk">Step</span><div>Receipt auto‑sent once invoice is marked paid<div class="finote">Deposit can be added to the booking pipeline but typically not required for club/bar bookings.</div></div></div>
        </div>
      </div>
    </div>
  </div>
</section>

<!-- BOOKING DASHBOARD SAMPLE (interactive) -->
<!-- BOOKING REQUESTED — photo of a client requesting a booking, placed ABOVE
     the "Your Booking Dashboard" sample section. -->
<section id="bookingrequested" style="padding:40px 0 8px">
  <div class="wrap">
    <div class="shead reveal">
      <div class="label">The process</div>
      <h2>HOW IT WORKS</h2>
    </div>
    <div class="brgrid reveal">
      <figure>
        <span class="brstep">Step 1</span>
        <figcaption>Booking Requested</figcaption>
        <div class="brimgwrap"><img src="/booking-requested.webp" alt="A client requesting a booking on a DJ's Global DJ Connect page" loading="lazy" decoding="async"><span class="brtag">Host</span></div>
      </figure>
      <div class="brarrow" aria-hidden="true">
        <svg viewBox="0 0 46 80"><defs><linearGradient id="brarrowg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#00f5c4" stop-opacity="0"/><stop offset="1" stop-color="#00f5c4"/></linearGradient></defs><rect x="19" y="0" width="8" height="52" fill="url(#brarrowg)"/><path d="M23 78 L4 46 H42 Z" fill="#00f5c4"/></svg>
      </div>
      <figure>
        <span class="brstep">Step 2</span>
        <figcaption>Approve Booking</figcaption>
        <div class="brimgwrap"><img src="/approve-booking.webp" alt="A DJ approving a booking request in their Global DJ Connect dashboard" loading="lazy" decoding="async"><span class="brtag">DJ</span></div>
      </figure>
    </div>
    <div class="brnext reveal">
      <span class="brnextlabel">Approved bookings drop into your dashboard</span>
      <svg viewBox="0 0 46 80" aria-hidden="true"><defs><linearGradient id="brnextg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#00f5c4" stop-opacity="0"/><stop offset="1" stop-color="#00f5c4"/></linearGradient></defs><rect x="19" y="0" width="8" height="52" fill="url(#brnextg)"/><path d="M23 78 L4 46 H42 Z" fill="#00f5c4"/></svg>
    </div>
  </div>
</section>

<section id="dashsample" style="padding:56px 0 24px">
  <div class="wrap">
    <div class="shead reveal">
      <span class="brstep3">Steps 3 &ndash; 7</span>
      <div class="label">See how the pipeline works</div>
      <h2>YOUR BOOKING DASHBOARD</h2>
      <p>Once you approve a booking, the booking can then be found in your Booking Dashboard. The icons are used to deploy everything needed during the booking process — keeping you organized with up-to-the-moment status on each item in the pipeline.</p>
    </div>
    <div class="gdc-dash">
      <div id="gdc-dash-mount"></div>
      <div class="resetbar"><button class="reset" onclick="resetAll()">↻ Reset sample</button></div>
    </div>
  </div>
</section>

<!-- FEATURES -->
<section id="features">
  <div class="wrap">
    <div class="shead reveal">
      <div class="label">The platform</div>
      <h2>EVERYTHING NEEDED FROM START TO FINISH</h2>
      <p>Global DJ Connect replaces the DMs, spreadsheets, invoices and chasing. The features below can be customized or excluded to your liking in the booking settings.</p>
    </div>
    <div class="flist">
      <div class="r reveal"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20260826_084816_351e51b1-cf96-42a8-ae49-b8f568baabea.png" alt=""><h3>DJ Profile</h3><p>Your public profile is your home base on Global DJ Connect — it can be accessed via QR code, URL link, or found through search of the website. Add photos, bio, mixes, video, and social media links to give potential hosts the best understanding of what you have to offer their event. The booking calendar is the centerpiece of the profile, and a host/promoter can send a booking request with one click.</p></div>
      <div class="r reveal"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20260826_084816_351e51b1-cf96-42a8-ae49-b8f568baabea.png" alt=""><h3>Booking Engine</h3><p>Host picks event type, date, time and venue, and your pricing builds the quote automatically — the details and quote are then sent to you for approval. Prefer not to display prices? Turn on "request a price" instead: the host enters their info and selects their requirements, and a booking request is emailed to you to add a price.</p></div>
      <div class="r reveal"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20260902_073219_a8d7f0f0-f682-4cf4-9414-a8e7a82d39ea.png" alt=""><h3>Contracts &amp; e‑sign</h3><p>Built‑in e‑sign system. Upload your own contract and set the fields once — with each booking, our system auto‑populates the booking's details onto the contract, ready for you to approve and send in one click. No contract? Work off Global DJ Connect's pre‑built contracts. Once signed, both parties are emailed a copy.</p></div>
      <div class="r reveal"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20260826_084816_9832a838-15f6-4770-be32-2edcc0b10107.png" alt=""><h3>Deposits</h3><p>Set the deposit % you require in booking settings. Global DJ Connect calculates the deposit for each booking — click Request Deposit in your dashboard and the host is emailed a request with every payment option you accept.</p></div>
      <div class="r reveal"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20260826_084816_9832a838-15f6-4770-be32-2edcc0b10107.png" alt=""><h3>Balance</h3><p>The balance is auto‑calculated after the deposit and sent to the host in one click. Once it's marked paid, a receipt is emailed to the host automatically. <b>For mobile DJs:</b> if overtime is added to your event, you can send it separately — a total receipt covering the event and the overtime is sent once it's marked paid.</p></div>
      <div class="r reveal"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20260826_084816_6dbc45c3-62c6-49e3-b040-e63dca786535.png" alt=""><h3>Get paid</h3><p>We don't middle‑man your deposits or balances. Money is sent directly to your account and we never take a % of the transaction. Note: depending on the method, the payment processor may charge its own transaction fee.<span class="paylist"><b class="pm-stripe">Credit card</b><i>·</i><b class="pm-paypal">PayPal</b><i>·</i><b class="pm-venmo">Venmo</b><i>·</i><b class="pm-cashapp">Cash App</b><i>·</i><b class="pm-zelle">Zelle</b><i>·</i><b class="pm-check">Check</b><i>·</i><b class="pm-cash">Cash</b></span></p></div>
      <div class="r reveal"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20260826_084816_351e51b1-cf96-42a8-ae49-b8f568baabea.png" alt=""><h3>Manual booking</h3><p>Booked a gig off‑platform? Add it with one click — enter the date, venue and rate and it drops alongside your online bookings. From there you can add the host's email, send a contract, request a deposit, invoice. The manual booking will act just as a normal booking through the platform.</p></div>
      <div class="r reveal"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20260826_090555_9783c217-7752-446f-b96e-871e543cdac6.png" alt=""><h3>Discounts &amp; promo codes</h3><p>Create promo codes with a % off or exact dollar amount, or set a site‑wide % discount off all bookings. Includes an exclusion option for select dates (e.g. New Year's Eve).</p></div>
      <div class="r reveal framed"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20260826_084917_664ddc37-4986-4420-ab8e-10d1889ac023.png" alt=""><div class="titlecol"><span class="tg mobile">Mobile DJ only</span><h3>Planner &amp; playlist</h3></div><p>Customize a planner for each event and send it with one click for all future events. It auto‑saves the moment the host starts filling it in, so they don't have to do it all at once. Track the total % complete to the minute from your booking dashboard, and send a reminder email any time.</p></div>
      <div class="r reveal framed"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20261109_070602_31158670-618d-404c-9168-7c89920981da.png" alt=""><div class="titlecol"><span class="tg mobile">Mobile DJ only</span><h3>AI Planner Assistant</h3></div><p>A friendly AI helper right on your client&rsquo;s Planner &amp; Playlist page that walks them through every question and suggests song ideas tailored to their event — first‑dance picks for a wedding, kid‑friendly sets for a birthday, clean corporate vibes, and more. Powered by Global DJ Connect: it only explains the form and never fills it in for them. Free on every paid plan — toggle it on or off in your settings.</p></div>
      <div class="r reveal framed-amber"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20260826_084816_83fb9f5b-de14-4737-9b42-a37962810cd2.png" alt=""><div class="titlecol"><span class="tg club">Club/Bar DJ only</span><h3>Rider</h3></div><p>Send the host / promoter your technical &amp; hospitality rider. Customize it within Global DJ Connect, or upload a pre‑made rider — either way it sends straight through Global DJ Connect.</p></div>
      <div class="r reveal framed-amber"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20260826_084816_27083888-d22d-4bb4-9149-ef297714a195.png" alt=""><div class="titlecol"><span class="tg club">Club/Bar DJ only</span><h3>Guest list</h3></div><p>Add and sort the guest list, then send it to the host through Global DJ Connect so they can confirm names have been approved.</p></div>
      <div class="r reveal"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20260826_084816_d83ad708-0d07-45a7-ba99-fb6fdbc21b09.png" alt=""><h3>Calendar sync</h3><p>Connect all bookings to your Google or Apple calendar with "Sync to Calendar." Once synced, all existing and future bookings are added to your calendar automatically.</p></div>
      <div class="r reveal"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20260826_084816_d83ad708-0d07-45a7-ba99-fb6fdbc21b09.png" alt=""><h3>Embed calendar</h3><p>Embed your live availability calendar on your own website — clients see your open and booked dates in real time.</p></div>
      <div class="r reveal"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20260830_083159_d9cea88f-a41f-45fd-88eb-92c421afd6eb.png" alt=""><h3>Team</h3><p>Give authorized personnel access to your Global DJ Connect account with separate logins and role‑based restrictions — Assistant, Manager, or Admin. <a class="samplelink" onclick="openLB('lbTeamMobile')">Mobile DJ account sample</a> · <a class="samplelink club" onclick="openLB('lbTeamClub')">Club/Bar DJ account sample</a></p></div>
      <div class="r reveal"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20261109_070602_31158670-618d-404c-9168-7c89920981da.png" alt=""><h3>AI Booking Assistant</h3><p>An AI chat helper on your public profile that answers the client/host questions — price ranges, what&rsquo;s included, equipment, travel and payment options — information in the chat is transferred onto the booking request page for the host to submit a request with ease. (Premium Pro and up subscribers)</p></div>
      <div class="r reveal"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20261109_070602_31158670-618d-404c-9168-7c89920981da.png" alt=""><h3>Your AI Assistant</h3><p>An AI helper inside your dashboard that answers questions about your own bookings and earnings — &ldquo;who owes me money?&rdquo;, &ldquo;what&rsquo;s on the books next month?&rdquo; — and helps you find anything in the app. Read‑only: it never sends, changes or shares anything. On every paid plan; toggle it on or off in your settings.</p></div>
      <div class="r reveal"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20260826_084816_85726c22-c72e-478d-9d61-4f1981265900.png" alt=""><h3>SMS &amp; Email</h3><p>By default every request sends an email update; opt in for SMS notifications as a secondary reminder.</p></div>
      <div class="r reveal"><img loading="lazy" decoding="async" src="https://d8j0ntlcm91z4.cloudfront.net/user_3I7KWF53YRk0UtD2aF2XnRfCPCI/hf_20260826_084816_9832a838-15f6-4770-be32-2edcc0b10107.png" alt=""><h3>Past bookings</h3><p>Every completed event moves to your past bookings, keeping a full record — contract, planner or rider, guest list, and receipts all stay attached. Re‑download any document, invoice overtime after the fact, or reference past details when a repeat client books again.</p></div>
    </div>
  </div>
</section>

<!-- FINANCE SAMPLE -->
<section id="financesample" style="padding:40px 0 70px">
  <div class="wrap">
    <div class="shead reveal">
      <div class="label">Know your numbers</div>
      <h2>FINANCE &amp; EARNINGS</h2>
      <p>Every booking, deposit and balance rolls up into one report — total earnings, collected vs. expected, tax, and a breakdown by event type. Filter by date range and export to CSV.</p>
    </div>
    <div class="finsample reveal">
      <img loading="lazy" decoding="async" src="/finance-earnings.webp" alt="Finance and earnings report">
    </div>
  </div>
</section>

<!-- HOW IT WORKS (text) -->
<section id="how">
  <div class="wrap">
    <div class="shead reveal">
      <div class="label">How it works</div>
      <h2>ACCOUNT SETUP STEPS</h2>
      <p>Whether you’re a mobile or club/bar DJ, you’re live in minutes.</p>
    </div>
    <div class="howgrid reveal">
      <div class="howcol mobile">
        <h3 class="howh">Mobile DJ</h3>
        <div class="howstep"><div class="num">1</div><div class="t">Create your profile</div></div>
        <div class="howstep"><div class="num">2</div><div class="t">Edit your booking settings</div></div>
        <div class="howstep"><div class="num">3</div><div class="t">Add your packages &amp; prices</div></div>
        <div class="howstep"><div class="num">4</div><div class="t">Add your contract — or use ours</div></div>
        <div class="howstep"><div class="num">5</div><div class="t">Add the payment methods you accept</div></div>
        <div class="howstep"><div class="num">6</div><div class="t">Set up your planner &amp; playlist templates</div></div>
        <div class="hownote">Total setup takes <b>10–12 minutes</b>. Once everything’s set up, bookings, contracts, planners &amp; invoices are as simple as a click of the mouse.</div>
      </div>
      <div class="howcol club">
        <h3 class="howh">Club · Bar DJ</h3>
        <div class="howstep"><div class="num">1</div><div class="t">Create your profile</div></div>
        <div class="howstep"><div class="num">2</div><div class="t">Edit your booking settings</div></div>
        <div class="howstep"><div class="num">3</div><div class="t">Add the equipment you require or are willing to supply</div></div>
        <div class="howstep"><div class="num">4</div><div class="t">Select your rate type — Flat Rate or Hourly — and add your rates</div></div>
        <div class="howstep"><div class="num">5</div><div class="t">Add your contract — or use ours <span class="optional">(optional)</span></div></div>
        <div class="howstep"><div class="num">6</div><div class="t">Add your rider <span class="optional">(optional)</span></div></div>
        <div class="hownote">Fewer steps — most club &amp; bar DJs are live in under <b>10 minutes</b>.</div>
      </div>
    </div>
  </div>
</section>

<!-- PRICING -->
<section id="pricing">
  <div class="wrap">
    <div class="shead reveal">
      <div class="label">Pricing</div>
      <h2 class="pn-out">CREATE A FREE DJ PROFILE</h2><h2 class="pn-in">CHOOSE YOUR SUBSCRIPTION</h2>
      <p>You only pay your card processor's normal fee — we never take a percentage of what you earn. Yearly billing = 2 months free.</p>
      <div class="billtoggle">
        <button type="button" class="billopt on" onclick="gdcBill('mo',this)">Monthly</button>
        <button type="button" class="billopt" onclick="gdcBill('yr',this)">Annual <span class="save">2 months free</span></button>
      </div>
    </div>
    <div class="price bill-mo">
      <div class="plan free reveal">
        <div class="hero">
        <div class="pn">Profile</div><div class="amt">Free</div>
        <div class="yr">&nbsp;</div>
        </div>
        <div class="body">
        <ul>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Profile &amp; directory listing</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Shareable profile link</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> 4 photos · 1 video · 1 mix</li>
          <li class="no">No bookings, quotes or contracts</li>
        </ul>
        <a class="btn btn-ghost" href="#" onclick="if(window.__gdcAuthed){location.href='/subscribe';}else{window.dispatchEvent(new CustomEvent('gdc:open-auth',{detail:{mode:'signup'}}));}return false;">Get started free</a>
        </div>
      </div>
      <div class="plan starter reveal">
        <div class="hero">
        <div class="pn">Starter</div><div class="amt"><span class="p-mo"><span class="cur">$</span>14.99<span class="per"> / month</span></span><span class="p-yr"><span class="cur">$</span>149.90<span class="per"> / year</span></span></div>
        <div class="yr"><span class="p-mo">or $149.90 / yr</span><span class="p-yr">$12.49 / mo · billed annually</span></div>
        </div>
        <div class="body">
        <ul>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Booking engine</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> 5x e-signed contracts / month</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> AI Assistant</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> 10 photos</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Unlimited videos</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Unlimited mixes</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Collect deposits &amp; balances</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Auto receipts</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Finance &amp; earnings reports</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Inbox messaging</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> QR code to your profile</li>
          <li class="off"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M18 6 6 18M6 6l12 12"/></svg> Embeddable calendar</li>
          <li class="off"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M18 6 6 18M6 6l12 12"/></svg> Team logins</li>
          <li class="mob-only"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Planner &amp; Playlist <span class="tq">(Mobile DJs)</span></li>
          <li class="mob-only"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> AI Planner Assistant <span class="tq">(Mobile DJs)</span></li>
          <li class="club-only"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> DJ Rider <span class="tq">(Club/Bar DJs)</span></li>
          <li class="club-only"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Guest list <span class="tq">(Club/Bar DJs)</span></li>
        </ul>
        <a class="btn btn-ghost" href="#" onclick="return gdcChoosePlan(1);">Choose Starter</a>
        </div>
      </div>
      <div class="plan pro reveal">
        <span class="best">Most popular</span>
        <div class="hero">
        <div class="pn">Pro</div><div class="amt"><span class="p-mo"><span class="cur">$</span>29.99<span class="per"> / month</span></span><span class="p-yr"><span class="cur">$</span>299.90<span class="per"> / year</span></span></div>
        <div class="yr"><span class="p-mo">or $299.90 / yr</span><span class="p-yr">$24.99 / mo · billed annually</span></div>
        </div>
        <div class="body">
        <ul>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Booking engine</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> 30x e-signed contracts / month</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> AI Assistant</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> 100 photos</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Embeddable calendar</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> 2 team logins</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Collect deposits &amp; balances</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Auto receipts</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Finance &amp; earnings reports</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Inbox messaging</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> QR code to your profile</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Unlimited videos</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Unlimited mixes</li>
          <li class="mob-only"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Planner &amp; Playlist <span class="tq">(Mobile DJs)</span></li>
          <li class="mob-only"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> AI Planner Assistant <span class="tq">(Mobile DJs)</span></li>
          <li class="club-only"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> DJ Rider <span class="tq">(Club/Bar DJs)</span></li>
          <li class="club-only"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Guest list <span class="tq">(Club/Bar DJs)</span></li>
        </ul>
        <a class="btn btn-neon" href="#" onclick="return gdcChoosePlan(2);">Choose Pro</a>
        </div>
      </div>
      <div class="plan premium reveal">
        <div class="hero">
        <div class="pn">Premium Pro</div><div class="amt"><span class="p-mo"><span class="cur">$</span>49.99<span class="per"> / month</span></span><span class="p-yr"><span class="cur">$</span>499.90<span class="per"> / year</span></span></div>
        <div class="yr"><span class="p-mo">or $499.90 / yr</span><span class="p-yr">$41.66 / mo · billed annually</span></div>
        </div>
        <div class="body">
        <ul>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Booking engine</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> 100x e-signed contracts / month</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> AI Assistant</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> AI Booking Assistant <span class="tq">(on your profile)</span></li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> 350 photos + albums</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> 5 team logins</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Collect deposits &amp; balances</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Auto receipts</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Finance &amp; earnings reports</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Inbox messaging</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> QR code to your profile</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Unlimited videos</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Unlimited mixes</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Embeddable calendar</li>
          <li class="mob-only"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Planner &amp; Playlist <span class="tq">(Mobile DJs)</span></li>
          <li class="mob-only"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> AI Planner Assistant <span class="tq">(Mobile DJs)</span></li>
          <li class="club-only"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> DJ Rider <span class="tq">(Club/Bar DJs)</span></li>
          <li class="club-only"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Guest list <span class="tq">(Club/Bar DJs)</span></li>
        </ul>
        <a class="btn btn-ghost" href="#" onclick="return gdcChoosePlan(3);">Choose Premium Pro</a>
        </div>
      </div>
      <div class="plan enterprise reveal">
        <div class="hero">
        <div class="pn">Enterprise</div><div class="amt"><span class="p-mo"><span class="cur">$</span>99.99<span class="per"> / month</span></span><span class="p-yr"><span class="cur">$</span>999.90<span class="per"> / year</span></span></div>
        <div class="yr"><span class="p-mo">or $999.90 / yr</span><span class="p-yr">$83.33 / mo · billed annually</span></div>
        </div>
        <div class="body">
        <ul>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Booking engine</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> 250x e-signed contracts / month</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> AI Assistant</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> AI Booking Assistant <span class="tq">(on your profile)</span></li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> 1000 photos + albums</li>
          <li class="hot"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> 15 team logins</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Collect deposits &amp; balances</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Auto receipts</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Finance &amp; earnings reports</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Inbox messaging</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> QR code to your profile</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Unlimited videos</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Unlimited mixes</li>
          <li><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Embeddable calendar</li>
          <li class="mob-only"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Planner &amp; Playlist <span class="tq">(Mobile DJs)</span></li>
          <li class="mob-only"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> AI Planner Assistant <span class="tq">(Mobile DJs)</span></li>
          <li class="club-only"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> DJ Rider <span class="tq">(Club/Bar DJs)</span></li>
          <li class="club-only"><svg viewBox="0 0 24 24" stroke-width="2.4"><path d="M20 6 9 17l-5-5"/></svg> Guest list <span class="tq">(Club/Bar DJs)</span></li>
        </ul>
        <a class="btn btn-ghost" href="#" onclick="return gdcChoosePlan(4);">Choose Enterprise</a>
        </div>
      </div>
    </div>
  </div>
</section>




<!-- HOST PREVIEW LIGHTBOXES -->
<div class="lb" id="lbMobile" onclick="if(event.target===this)closeLB('lbMobile')">
  <div class="sheet">
    <button class="x" type="button" onclick="closeLB('lbMobile')" aria-label="Close">×</button>
    <div class="hp">
      <div class="ey">Booking request</div>
      <div class="t">Saturday, August 15, 2026</div>
      <div class="demo"><b>Interactive sample</b> — this is exactly what a host fills out</div>

      <label class="lb2">Your name</label>
      <div class="fld">Jane Doe</div>

      <label class="lb2">Phone number</label>
      <div class="fld">(917) 555-0142</div>

      <label class="lb2">Type of event</label>
      <select class="selin" id="mEvent">
        <option data-s="0">Anniversary</option>
        <option data-s="0">Wedding</option>
        <option data-s="0">Birthday</option>
        <option data-s="50">Sweet 16</option>
        <option data-s="100">Corporate event</option>
        <option data-s="75">Holiday party</option>
      </select>

      <label class="lb2">Venue name</label>
      <div class="fld">The Grand Ballroom</div>

      <label class="lb2">Venue address</label>
      <div class="addr"><div class="sel">🇺🇸&nbsp;US</div><div class="fld">123 Celebration Ave, Staten Island, NY</div></div>

      <label class="lb2">Room details <i>(optional)</i></label>
      <div class="fld">Main Hall</div>

      <label class="lb2">Estimated number of guests</label>
      <div class="fld stepper"><span>150</span><span class="ar">▲<br>▼</span></div>

      <div class="two" style="margin-top:.4rem">
        <div><label class="lb2" id="lblStart" style="margin-top:0">Event start time</label>
          <select class="selin" id="mStart">
            <option value="16">4:00 PM</option><option value="17">5:00 PM</option>
            <option value="18" selected>6:00 PM</option><option value="19">7:00 PM</option>
            <option value="20">8:00 PM</option><option value="21">9:00 PM</option>
          </select></div>
        <div><label class="lb2" id="lblEnd" style="margin-top:0">Event end time</label>
          <select class="selin" id="mEnd">
            <option value="21">9:00 PM</option><option value="22">10:00 PM</option>
            <option value="23" selected>11:00 PM</option><option value="24">12:00 AM</option>
            <option value="25">1:00 AM</option><option value="26">2:00 AM</option>
          </select></div>
      </div>

      <div id="wedOpts" style="display:none">
        <div class="wcard" id="wCocktail">
          <div class="wey">Cocktail hour</div>
          <div class="wq">Is music needed for cocktail hour?</div>
          <div class="wyn main"><button type="button" class="wy" onclick="wYN('wCocktail',1)">YES</button><button type="button" class="wn on" onclick="wYN('wCocktail',0)">NO</button></div>
          <div class="wsub" id="wCocktailSub" style="display:none">
            <label class="lb2">Cocktail start time</label>
            <select class="selin" onchange="this.classList.toggle('filled',this.selectedIndex>0)"><option>Select time…</option><option>4:00 PM</option><option>4:30 PM</option><option>5:00 PM</option><option>5:30 PM</option></select>
            <div class="wq" style="margin-top:.9rem">Is the cocktail hour in the same room as the reception?</div>
            <div class="wyn"><button type="button" class="wy on" onclick="togBtn(this)">YES</button><button type="button" class="wn" onclick="togBtn(this)">NO</button></div>
          </div>
        </div>
        <div class="wcard" id="wCeremony">
          <div class="wey">Music for ceremony</div>
          <div class="wq">Is music needed for the ceremony?</div>
          <div class="wyn main"><button type="button" class="wy" onclick="wYN('wCeremony',1)">YES</button><button type="button" class="wn on" onclick="wYN('wCeremony',0)">NO</button></div>
          <div class="wsub" id="wCeremonySub" style="display:none">
            <label class="lb2">Ceremony start time</label>
            <select class="selin" onchange="this.classList.toggle('filled',this.selectedIndex>0)"><option>Select time…</option><option>3:00 PM</option><option>3:30 PM</option><option>4:00 PM</option><option>4:30 PM</option></select>
            <div class="wq" style="margin-top:.9rem">Is the ceremony in the same room as the reception?</div>
            <div class="wyn"><button type="button" class="wy on" onclick="togBtn(this)">YES</button><button type="button" class="wn" onclick="togBtn(this)">NO</button></div>
          </div>
        </div>
      </div>

      <label class="lb2">Available packages <span class="val" style="font-weight:400;color:#8a8a94;font-size:.62rem">tap to choose</span></label>
      <div class="pkgbox on" id="pkGold" onclick="selPkg('gold')">
        <div class="pkghd"><span>Gold Package</span> <span class="pkr"><span class="chk">✓ Selected</span><b id="bGold">$600</b></span></div>
        <ul class="pkgli"><li>Full PA &amp; lighting rig</li><li>MC &amp; live requests</li><li>Dance-floor lighting</li><li>Setup &amp; breakdown</li></ul>
      </div>
      <div class="pkgbox" id="pkSilver" onclick="selPkg('silver')">
        <div class="pkghd"><span>Silver Package</span> <span class="pkr"><span class="chk">✓ Selected</span><b id="bSilver">$450</b></span></div>
        <ul class="pkgli"><li>PA system</li><li>MC &amp; live requests</li><li>Setup &amp; breakdown</li></ul>
      </div>

      <div class="adlabel">Add-ons/Extras</div>
      <div class="adrow" id="ad_booth" onclick="selAddon('booth')">
        <span class="adthumb" style='background-image:url("data:image/jpeg;base64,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")'></span>
        <span class="admid">
          <span class="adtop"><span class="adtitle">Photo Booth</span><span class="adprice">+$250</span></span>
          <span class="addesc">Open-air booth with props and unlimited prints for 3 hours.</span>
        </span>
        <span class="adchk"></span>
      </div>
      <div class="adrow" id="ad_sparks" onclick="selAddon('sparks')">
        <span class="adthumb" style='background-image:url("data:image/jpeg;base64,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")'></span>
        <span class="admid">
          <span class="adtop"><span class="adtitle">Cold Spark Fountains</span><span class="adprice">+$300</span></span>
          <span class="addesc">Two indoor-safe spark units for the first dance or grand entrance.</span>
        </span>
        <span class="adchk"></span>
      </div>

      <div class="quote">
        <div class="ln"><span>Subtotal</span><span id="qSub">$600.00</span></div>
        <div class="ln" id="qAddonLn" style="display:none"><span>Add-ons</span><span id="qAddon">$0.00</span></div>
        <div class="ln"><span>Tax (8.875%)</span><span id="qTax">$53.25</span></div>
        <div class="ln tot"><span>Total</span><span id="qTot">$653.25</span></div>
        <div class="ln"><span>Deposit due now (15%)</span><span id="qDep">$97.99</span></div>
        <div class="ln bal"><span>Balance day of event</span><span id="qBal">$555.26</span></div>
      </div>

      <label class="lb2">Message <i>(optional)</i></label>
      <div class="fld">Celebrating our 25th — looking for an upbeat mix.</div>
      <button class="submit" type="button">Send booking request</button>
    </div>
  </div>
</div>
<div class="lb" id="lbClub" onclick="if(event.target===this)closeLB('lbClub')">
  <div class="sheet">
    <button class="x" type="button" onclick="closeLB('lbClub')" aria-label="Close">×</button>
    <div class="hp amber">
      <div class="ey">Booking request</div>
      <div class="t">Saturday, November 2, 2026</div>
      <div class="demo"><b>Interactive sample</b> — this is exactly what a promoter fills out</div>

      <label class="lb2">Your name</label>
      <div class="fld">Alex Rivera</div>

      <label class="lb2">Phone number <span class="val">(917) 555-2020</span></label>

      <label class="lb2">Event type</label>
      <div class="pills3"><div class="pill" onclick="selPill(this)">Bar</div><div class="pill on" onclick="selPill(this)">Club</div><div class="pill" onclick="selPill(this)">Other</div></div>

      <label class="lb2">Set type</label>
      <select class="selin">
        <option>Opening Set</option>
        <option selected>Headliner</option>
        <option>Closing Set</option>
        <option>Opening – Close</option>
        <option>Opening &amp; Closing</option>
      </select>

      <label class="lb2">Venue</label>
      <div class="fld">Neon Room</div>
      <div class="addr2" style="margin-top:8px"><div class="fld">88 Downtown Ave, New York, NY</div><div class="sel">🇺🇸&nbsp;US</div></div>

      <label class="lb2">Set times</label>
      <div class="two">
        <div><label class="lb2" style="margin-top:0;color:var(--faint)">Set start</label>
          <select class="selin" id="cStart" onchange="calcClub()">
            <option value="20">8:00 PM</option><option value="21">9:00 PM</option>
            <option value="22" selected>10:00 PM</option><option value="23">11:00 PM</option>
            <option value="24">12:00 AM</option>
          </select></div>
        <div><label class="lb2" style="margin-top:0;color:var(--faint)">Set end</label>
          <select class="selin" id="cEnd" onchange="calcClub()">
            <option value="24">12:00 AM</option><option value="25">1:00 AM</option>
            <option value="26" selected>2:00 AM</option><option value="27">3:00 AM</option>
            <option value="28">4:00 AM</option>
          </select></div>
      </div>

      <label class="lb2">Equipment for venue</label>
      <div class="eq" data-rate="na" onclick="selEq(this)">DJ Provides System + Decks</div>
      <div class="eq" data-rate="375" onclick="selEq(this)">DJ Provides Decks</div>
      <div class="eq on" data-rate="300" onclick="selEq(this)">Venue Provides All</div>

      <label class="lb2">Rate</label>
      <div class="rate" id="cRate">
        <div class="ln"><span id="cHrsLbl">4-hour set</span><span id="cHrs">$1,200.00</span></div>
        <div class="ln tot"><span>Total</span><span id="cTot">$1,200.00</span></div>
        <div class="ln bal"><span>Due night of event</span><span id="cBal">$1,200.00</span></div>
      </div>
      <div class="rate-na" id="cNA" style="display:none">This DJ doesn't accept bookings with this equipment option.</div>

      <label class="lb2">Notes <i>(optional)</i></label>
      <div class="fld">Saturday headline slot — open format, high energy.</div>
      <button class="submit" type="button">Send booking request</button>
    </div>
  </div>
</div>
<div class="lb" id="lbTeamMobile" onclick="if(event.target===this)closeLB('lbTeamMobile')">
  <div class="sheet">
    <button class="x" type="button" onclick="closeLB('lbTeamMobile')" aria-label="Close">×</button>
    <div class="rolewrap">
      <div class="rolehd">What each role can do <small style="font-family:var(--mono);font-size:.55rem;letter-spacing:.12em;color:var(--neon);text-transform:uppercase">· Mobile</small></div>
      <table class="roletbl">
        <tr><th class="lbl"></th><th>Admin</th><th>Manager</th><th>Assistant</th></tr>
        <tr><td class="lbl">View bookings</td><td class="yes">✓</td><td class="yes">✓</td><td class="yes">✓</td></tr>
        <tr><td class="lbl">Send planners &amp; playlists</td><td class="yes">✓</td><td class="yes">✓</td><td class="yes">✓</td></tr>
        <tr><td class="lbl">Edit the DJ profile<span style="display:block;font-size:.6rem;color:var(--muted);margin-top:3px;line-height:1.4;font-weight:400">Photos &amp; albums · bio · banner &amp; logo · tabs · FAQs · staff · press</span></td><td class="yes">✓</td><td class="yes">✓</td><td class="yes">✓</td></tr>
        <tr><td class="lbl">Send invoices &amp; receipts</td><td class="yes">✓</td><td class="yes">✓</td><td class="yes">✓</td></tr>
        <tr><td class="lbl">Accept or deny bookings</td><td class="yes">✓</td><td class="yes">✓</td><td class="no">✕</td></tr>
        <tr><td class="lbl">Create manual bookings</td><td class="yes">✓</td><td class="yes">✓</td><td class="no">✕</td></tr>
        <tr><td class="lbl">Send &amp; sign contracts</td><td class="yes">✓</td><td class="yes">✓</td><td class="no">✕</td></tr>
        <tr><td class="lbl">Request deposit &amp; balance</td><td class="yes">✓</td><td class="yes">✓</td><td class="no">✕</td></tr>
        <tr><td class="lbl">Edit planner &amp; playlist templates</td><td class="yes">✓</td><td class="yes">✓</td><td class="no">✕</td></tr>
        <tr><td class="lbl">Create discounts &amp; promo codes</td><td class="yes">✓</td><td class="yes">✓</td><td class="no">✕</td></tr>
        <tr><td class="lbl">Manage team (invite &amp; remove staff)</td><td class="yes">✓</td><td class="no">✕</td><td class="no">✕</td></tr>
        <tr><td class="lbl">Change billing or booking settings</td><td class="no">✕</td><td class="no">✕</td><td class="no">✕</td></tr>
      </table>
      <div class="rolenote">Only you (the Owner) control billing, the subscription, and booking settings.</div>
    </div>
  </div>
</div>
<div class="lb" id="lbTeamClub" onclick="if(event.target===this)closeLB('lbTeamClub')">
  <div class="sheet">
    <button class="x" type="button" onclick="closeLB('lbTeamClub')" aria-label="Close">×</button>
    <div class="rolewrap">
      <div class="rolehd">What each role can do <small style="font-family:var(--mono);font-size:.55rem;letter-spacing:.12em;color:var(--amber);text-transform:uppercase">· Club / Bar</small></div>
      <table class="roletbl club">
        <tr><th class="lbl"></th><th>Admin</th><th>Manager</th><th>Assistant</th></tr>
        <tr><td class="lbl">View bookings</td><td class="yes">✓</td><td class="yes">✓</td><td class="yes">✓</td></tr>
        <tr><td class="lbl">Update flyer, send riders &amp; guest lists</td><td class="yes">✓</td><td class="yes">✓</td><td class="yes">✓</td></tr>
        <tr><td class="lbl">Edit the DJ profile<span style="display:block;font-size:.6rem;color:var(--muted);margin-top:3px;line-height:1.4;font-weight:400">Photos &amp; albums · bio · banner &amp; logo · tabs · FAQs · staff · press</span></td><td class="yes">✓</td><td class="yes">✓</td><td class="yes">✓</td></tr>
        <tr><td class="lbl">Send invoices &amp; receipts</td><td class="yes">✓</td><td class="yes">✓</td><td class="yes">✓</td></tr>
        <tr><td class="lbl">Accept, deny or counter bookings</td><td class="yes">✓</td><td class="yes">✓</td><td class="no">✕</td></tr>
        <tr><td class="lbl">Create manual bookings</td><td class="yes">✓</td><td class="yes">✓</td><td class="no">✕</td></tr>
        <tr><td class="lbl">Send &amp; sign contracts</td><td class="yes">✓</td><td class="yes">✓</td><td class="no">✕</td></tr>
        <tr><td class="lbl">Request deposit &amp; balance</td><td class="yes">✓</td><td class="yes">✓</td><td class="no">✕</td></tr>
        <tr><td class="lbl">Edit rider &amp; guest-list templates</td><td class="yes">✓</td><td class="yes">✓</td><td class="no">✕</td></tr>
        <tr><td class="lbl">Create discounts &amp; promo codes</td><td class="yes">✓</td><td class="yes">✓</td><td class="no">✕</td></tr>
        <tr><td class="lbl">Manage team (invite &amp; remove staff)</td><td class="yes">✓</td><td class="no">✕</td><td class="no">✕</td></tr>
        <tr><td class="lbl">Change billing or booking settings</td><td class="no">✕</td><td class="no">✕</td><td class="no">✕</td></tr>
      </table>
      <div class="rolenote">Only you (the Owner) control billing, the subscription, and booking settings.</div>
    </div>
  </div>
</div>

`;

const LANDING_SCRIPT = String.raw`
// Monthly / Annual pricing toggle: flip a class on .price and light up the
// chosen tab. All cards swap prices together via CSS (.bill-mo | .bill-yr).
window.gdcBill=function(mode,el){
  var p=document.querySelector('#pricing .price'); if(!p) return;
  p.classList.remove('bill-mo','bill-yr'); p.classList.add(mode==='yr'?'bill-yr':'bill-mo');
  if(el&&el.parentNode){el.parentNode.querySelectorAll('.billopt').forEach(function(b){b.classList.remove('on');}); el.classList.add('on');}
};
// Clicking a paid plan card sends a logged-OUT visitor to DJ signup with that
// plan (and the interval they're viewing) preselected — the signup form reads
// ?plan / ?interval. A signed-in DJ goes to /subscribe to set it up. Plan
// numbers match the access tiers: 1 Starter, 2 Pro, 3 Premium Pro, 4 Enterprise.
window.gdcChoosePlan=function(n){
  var p=document.querySelector('#pricing .price');
  var interval=(p&&p.classList.contains('bill-yr'))?'yearly':'monthly';
  if(window.__gdcAuthed){location.href='/subscribe?plan='+n+'&interval='+interval;}
  else{location.href='/signup?type=dj&plan='+n+'&interval='+interval;}
  return false;
};
function toggleFlane(h){var l=h.closest('.flane');if(!l)return;var wasOpen=l.classList.contains('open');var wrap=l.parentNode;if(wrap){wrap.querySelectorAll('.flane.open').forEach(function(o){o.classList.remove('open');});}if(!wasOpen){l.classList.add('open');}}
function closeCap(){var p=document.getElementById('cappanel');if(p)p.classList.remove('open');document.querySelectorAll('.capcard.active').forEach(function(c){c.classList.remove('active');});}
function openCap(key,card){var p=document.getElementById('cappanel');if(!p)return;var already=card.classList.contains('active');document.querySelectorAll('.capcard.active').forEach(function(c){c.classList.remove('active');});p.querySelectorAll('.cappanel-body').forEach(function(b){b.classList.remove('show');});if(already){p.classList.remove('open');return;}card.classList.add('active');try{var cr=card.getBoundingClientRect();var pr=p.getBoundingClientRect();var x=((cr.left+cr.width/2)-pr.left)/pr.width*100;p.style.transformOrigin=Math.max(0,Math.min(100,x))+'% top';}catch(e){}var body=p.querySelector('.cappanel-body[data-cap="'+key+'"]');if(body){body.classList.add('show');p.classList.add('open');}}
function openLB(id){var e=document.getElementById(id);if(e){e.classList.add('open');document.body.style.overflow='hidden';}}
function closeLB(id){var e=document.getElementById(id);if(e){e.classList.remove('open');document.body.style.overflow='';}}
document.addEventListener('keydown',function(e){if(e.key==='Escape'){document.querySelectorAll('.lb.open').forEach(function(l){l.classList.remove('open');});document.body.style.overflow='';}});
// Scroll-reveal. THRESHOLD MUST BE 0, not .12: a section taller than the
// viewport (the booking-dashboard sample is) can never show 12% of itself at
// once, so at threshold .12 the observer never fires and the whole section
// stays at opacity:0 — a black hole you scroll into. threshold 0 fires the
// moment any pixel enters. A scroll "sweep" is the safety net: it force-reveals
// anything still hidden whose top has reached the viewport, so no section can
// ever be stranded invisible even if the observer misses it.
(function(){
  var io=null;
  function sweep(){document.querySelectorAll('.reveal:not(.in)').forEach(function(el){if(el.getBoundingClientRect().top < window.innerHeight*0.9){el.classList.add('in');}});}
  function initReveal(){
    if(!('IntersectionObserver' in window)){document.querySelectorAll('.reveal').forEach(function(el){el.classList.add('in');});return;}
    if(io){io.disconnect();}
    io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target);}})},{rootMargin:'0px 0px -8% 0px',threshold:0});
    document.querySelectorAll('.reveal:not(.in)').forEach(function(el){io.observe(el);});
    sweep();
  }
  initReveal();
  window.addEventListener('scroll',sweep,{passive:true});
  window.addEventListener('resize',sweep,{passive:true});
  // RECOVERY: React re-applies the landing markup on some re-renders (auth
  // refresh when you return to the tab, opening the sign-up modal, choosing a
  // plan). That wipes the runtime .in classes AND detaches the old observed
  // nodes, so the page goes black and never comes back. A MutationObserver
  // catches the re-applied DOM and re-runs the reveal on the fresh nodes.
  // childList only (not attributes), so our own .in class additions don't
  // retrigger it — no loop.
  if('MutationObserver' in window){
    // Watch ONLY the landing container, not the whole <body>. The recovery is
    // for React re-applying the landing innerHTML; scoping here means unrelated
    // DOM churn elsewhere — the sign-up modal opening/closing, header dropdowns —
    // no longer triggers a full-page reveal re-scan (that churn was making the
    // modal take seconds to close). Debounced to one pass per frame so a burst
    // of mutations can't stack up repeated whole-DOM scans.
    var landingRoot=document.querySelector('.gdc-landing')||document.body;
    var moPending=false;
    var mo=new MutationObserver(function(){
      if(moPending) return; moPending=true;
      requestAnimationFrame(function(){ moPending=false; if(document.querySelector('.reveal:not(.in)')){ initReveal(); } });
    });
    mo.observe(landingRoot,{childList:true,subtree:true});
  }
  document.addEventListener('visibilitychange',function(){ if(!document.hidden){ initReveal(); } });
  window.addEventListener('pageshow',initReveal);
})();

// HOW IT WORKS — text toggle (Mobile default)
(function(){
  var card=document.getElementById('howCard'); if(!card) return;
  var DATA={
    mobile:{steps:['Create your profile','Edit your booking settings','Add your packages &amp; prices','Add your contract — or use ours','Add the payment methods you accept','Set up your planner &amp; playlist templates'],
      note:'Total setup takes <b>10–12 minutes</b>. Once everything’s set up, bookings, contracts, planners &amp; invoices are as simple as a click of the mouse.'},
    club:{steps:['Create your profile','Edit your booking settings','Add the equipment you require or are willing to supply','Add your rates','Add your contract — or use ours <span class="optional">(optional)</span>','Add your rider <span class="optional">(optional)</span>'],
      note:'Fewer steps — most club &amp; bar DJs are live in under <b>10 minutes</b>.'}
  };
  function renderHow(tab){
    var d=DATA[tab]||DATA.mobile;
    card.innerHTML=d.steps.map(function(s,i){return '<div class="howstep"><div class="num">'+(i+1)+'</div><div class="t">'+s+'</div></div>';}).join('')
      +'<div class="hownote">'+d.note+'</div>';
  }
  document.querySelectorAll('.howtab').forEach(function(b){b.onclick=function(){document.querySelectorAll('.howtab').forEach(function(x){x.classList.remove('on');});b.classList.add('on');renderHow(b.dataset.tab);};});
  renderHow('mobile');
})();

// Interactive sample quote (mobile "View sample")
(function(){
  var evt=document.getElementById('mEvent'), st=document.getElementById('mStart'), en=document.getElementById('mEnd');
  if(!evt) return;
  var pkg='gold', BASE={gold:600,silver:450}, INCLUDED=5, OT_RATE=100;
  function money(n){return '$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});}
  function whole(n){return '$'+n.toLocaleString('en-US');}
  function set(id,v){var e=document.getElementById(id); if(e)e.textContent=v;}
  window.selPkg=function(p){pkg=p;
    document.getElementById('pkGold').classList.toggle("on",p==="gold");
    document.getElementById('pkSilver').classList.toggle("on",p==="silver");
    calc();};
  var ADDON={sparks:300,booth:250}, adSel={};
  window.selAddon=function(k){adSel[k]=!adSel[k];
    var el=document.getElementById('ad_'+k); if(el)el.classList.toggle('on',!!adSel[k]);
    calc();};
  var WED={wCocktail:200,wCeremony:150};
  window.togBtn=function(b){var g=b.parentNode;g.querySelectorAll('button').forEach(function(x){x.classList.remove('on');});b.classList.add('on');};
  window.wYN=function(id,yes){var c=document.getElementById(id);var m=c.querySelector('.wyn.main');
    m.querySelector('.wy').classList.toggle('on',!!yes);m.querySelector('.wn').classList.toggle('on',!yes);
    var sub=document.getElementById(id+'Sub');if(sub)sub.style.display=yes?'':'none';calc();};
  function calc(){
    var b=BASE[pkg];
    var opt=evt.options[evt.selectedIndex], surcharge=+(opt.getAttribute('data-s')||0);
    var isWed=opt.text==='Wedding';
    document.getElementById('wedOpts').style.display=isWed?'':'none';
    document.getElementById('lblStart').textContent=isWed?'Reception start time':'Event start time';
    document.getElementById('lblEnd').textContent=isWed?'Reception end time':'Event end time';
    var wed=0;
    if(isWed){for(var k in WED){var c=document.getElementById(k);if(c.querySelector('.wyn.main .wy').classList.contains('on'))wed+=WED[k];}}
    var hrs=Math.max(0,(+en.value)-(+st.value)), ot=Math.max(0,hrs-INCLUDED), otAmt=ot*OT_RATE;
    var addons=surcharge+otAmt+wed;
    set('bGold', whole(BASE.gold+addons)); set('bSilver', whole(BASE.silver+addons));
    var ad=0; for(var a in adSel){ if(adSel[a]) ad+=ADDON[a]; }
    var adLn=document.getElementById('qAddonLn'); if(adLn)adLn.style.display=ad>0?'':'none'; set('qAddon',money(ad));
    var sub=b+addons, taxable=sub+ad, tax=taxable*0.08875, tot=taxable+tax, dep=tot*0.15, bal=tot-dep;
    set('qSub',money(sub)); set('qTax',money(tax)); set('qTot',money(tot)); set('qDep',money(dep)); set('qBal',money(bal));
  }
  evt.onchange=calc; st.onchange=calc; en.onchange=calc; calc();
})();

// Interactive sample rate (club/bar "Booking request sample")
(function(){
  var cs=document.getElementById('cStart'), ce=document.getElementById('cEnd');
  if(!cs) return;
  function money(n){return '$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});}
  function whole(n){return '$'+n.toLocaleString('en-US');}
  function set(id,v){var e=document.getElementById(id); if(e)e.textContent=v;}
  window.selEq=function(el){
    document.querySelectorAll('#lbClub .eq').forEach(function(x){x.classList.remove('on');});
    el.classList.add('on'); calcClub();
  };
  window.selPill=function(el){
    el.parentNode.querySelectorAll('.pill').forEach(function(x){x.classList.remove('on');});
    el.classList.add('on');
  };
  window.calcClub=function(){
    var sel=document.querySelector('#lbClub .eq.on');
    var raw=sel?sel.getAttribute('data-rate'):'300';
    var rate=document.getElementById('cRate'), na=document.getElementById('cNA');
    if(raw==='na'){ rate.style.display='none'; na.style.display=''; return; }
    rate.style.display=''; na.style.display='none';
    var hrs=Math.max(1,(+ce.value)-(+cs.value));
    var hourly=+raw||0, tot=hrs*hourly;
    set('cEst', whole(tot));
    set('cHrsLbl', hrs+'-hour set');
    set('cHrs', money(tot));
    set('cTot', money(tot)); set('cBal', money(tot));
  };
  calcClub();
})();

`;

// The landing markup is a huge dangerouslySetInnerHTML string whose live state
// (scroll-reveal .in classes, the interactive sample's DOM) lives OUTSIDE React.
// If this re-renders, React re-applies the innerHTML and wipes all of that — the
// page goes black (reported on tab-return, opening sign-up, choosing a plan,
// each of which churns the auth context). memo() on a single boolean means it
// only ever re-renders when the signed-in state actually flips (once), not on
// every auth-object change or sibling modal toggle. The reveal script also
// self-heals via a MutationObserver as a second line of defence.
// Takes NO changing props, so memo() keeps it mounted for the life of the page:
// the huge innerHTML is written exactly once and never re-applied. Auth-dependent
// classes (gdc-signedin/host/teammate/mobile/club) are toggled on this same node
// from HomePage via classList, so resolving auth on load no longer re-renders (and
// re-paints) the markup — which was rebuilding the hero and blinking its bg image.
// Hoisted to module scope so these dangerouslySetInnerHTML objects keep a STABLE
// identity across renders. React 19 no longer compares the __html string — it re-
// sets innerHTML whenever the prop OBJECT identity changes. A fresh {__html: …}
// literal in JSX is a new object every render, so each auth-driven re-render was
// rewriting the whole <style> (re-parsing the stylesheet → re-decoding the hero
// background = the repeated blink). Stable references make React skip the DOM write.
const LANDING_CSS_HTML = { __html: LANDING_CSS };
const LANDING_BODY_HTML = { __html: LANDING_BODY };
const LandingMarkup = memo(function LandingMarkup() {
  return (
    <div
      className="gdc-landing"
      dangerouslySetInnerHTML={LANDING_BODY_HTML}
    />
  );
});

export default function HomePage() {
  // Signed-in users already have an account, so the Free plan card is noise to
  // them — hide it (the .gdc-signedin CSS above drops .price .plan:first-child).
  // The paid plans stay so they can still upgrade.
  const { user } = useAuth();
  const signedIn = !!user;
  const u = user as { role?: string; dj_type?: string | null; sub_tier?: number | null; comp_tier?: number | null } | null;
  // Hosts don't have subscriptions, so hide the pricing section for them.
  const isHost = u?.role === 'host';
  // Team members act on the owner's account and don't subscribe — hide pricing
  // from them too. isMember comes from /api/me/role (merged onto the user).
  const isTeammate = signedIn && (!!(user as unknown as { isMember?: boolean })?.isMember || u?.role === 'teammate');
  // DJ type → filter feature rows to the account's own type on the pricing cards.
  const djType: 'mobile' | 'club' | null = u?.dj_type === 'mobile' || u?.dj_type === 'club' ? u.dj_type : null;
  // The tier this DJ is currently on (paid or comped). 0 = Free / none.
  const currentTier = signedIn && u?.role === 'dj' ? Math.max(u?.sub_tier ?? 0, u?.comp_tier ?? 0) : 0;

  // Only DJ owner accounts subscribe/redeem — hosts and team members can't. Show
  // the "Apply Promo Code" box under the pricing cards for eligible DJs only.
  const canRedeem = signedIn && u?.role === 'dj' && !isTeammate;
  // The pricing cards live inside the static LANDING_BODY string (not React), so
  // we portal the redeem box into a container appended right after the .price
  // grid inside #pricing once the markup is committed.
  const [redeemHost, setRedeemHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!canRedeem) { setRedeemHost(null); return; }
    const grid = document.querySelector<HTMLElement>('#pricing .price');
    if (!grid || !grid.parentElement) return;
    const host = document.createElement('div');
    host.className = 'gdc-redeem-host';
    // Full width above the plan cards — span every grid column so the expanded
    // input+button row isn't squished into one card's width.
    host.style.width = '100%';
    host.style.gridColumn = '1 / -1';
    grid.parentElement.insertBefore(host, grid);
    setRedeemHost(host);
    return () => { host.remove(); };
  }, [canRedeem]);

  // When a % discount code is applied on the homepage, adjust the static price
  // cards in place: rewrite each plan's amount (monthly + yearly) to the
  // discounted value and prepend a struck-through original. Guarded so a repeat
  // apply doesn't compound (original stashed in data-orig once).
  function applyLandingDiscount(pct: number, appliesTo: 'monthly' | 'yearly' | 'both') {
    if (!pct || pct <= 0) return;
    // Flip the Monthly/Annual toggle to the interval the code is for so its
    // discount is visible (a yearly code → show yearly prices). The static
    // toggle buttons run gdcBill() on click; [0]=Monthly, [1]=Annual.
    const billBtns = document.querySelectorAll<HTMLElement>('#pricing .billtoggle .billopt');
    if (appliesTo === 'yearly' && billBtns[1]) billBtns[1].click();
    else if (appliesTo === 'monthly' && billBtns[0]) billBtns[0].click();
    // Discount only the price for the interval the code targets: monthly → the
    // .p-mo price, yearly → the .p-yr price, both → both.
    const sels = appliesTo === 'monthly' ? ['.p-mo'] : appliesTo === 'yearly' ? ['.p-yr'] : ['.p-mo', '.p-yr'];
    document.querySelectorAll<HTMLElement>('#pricing .plan:not(.free) .amt').forEach((amt) => {
      amt.querySelectorAll<HTMLElement>(sels.join(', ')).forEach((span) => {
        const cur = span.querySelector('.cur');
        if (!cur) return;
        const numNode = cur.nextSibling;
        if (!numNode || numNode.nodeType !== 3) return;
        if (!span.dataset.orig) span.dataset.orig = (numNode.textContent || '').trim();
        const base = parseFloat(span.dataset.orig || '');
        if (!base) return;
        numNode.textContent = (base * (1 - pct / 100)).toFixed(2);
        if (!span.querySelector('.was')) {
          const was = document.createElement('span');
          was.className = 'was';
          was.textContent = '$' + base.toFixed(2);
          was.style.cssText = 'text-decoration:line-through;opacity:.5;font-size:.5em;margin-right:6px;font-weight:400;';
          span.insertBefore(was, cur);
        }
      });
    });
  }

  // Live site-wide sale (everyone, no code): fetch it, discount the cards for
  // any live PERCENT sale, and drop a banner above the plans. A FREE (comp) sale
  // shows a "sign up free" banner to logged-out visitors.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/site-sale')
      .then((r) => r.json())
      .then((data: { percentSales?: { percentOff: number; appliesTo: 'monthly' | 'yearly' | 'both' }[]; freeSale?: { tier: number; tierLabel: string; months: number } | null }) => {
        if (cancelled) return;
        const percentSales = data?.percentSales || [];
        for (const s of percentSales) applyLandingDiscount(s.percentOff, s.appliesTo);

        // Corner ribbon on the actual granted plan card (index === tier: Free=0,
        // Starter=1, …), so the free offer sits on the plan it applies to — not
        // just the top banner. Only for logged-out visitors (the sale's audience).
        // A clip wrapper (overflow hidden, matching corner radius) crops the
        // diagonal ribbon cleanly without touching the rest of the card.
        if (!signedIn && data?.freeSale) {
          const m = data.freeSale.months;
          const cards = document.querySelectorAll<HTMLElement>('#pricing .plan');
          const card = cards[data.freeSale.tier];
          if (card && !card.querySelector('.gdc-free-ribbon')) {
            card.style.position = 'relative';
            // The ribbon lands in the same top-right corner as the "Most
            // popular" badge and would overlap it. Hide that card's badge while
            // the ribbon is up so only one corner label shows.
            const best = card.querySelector<HTMLElement>('.best');
            if (best) best.style.display = 'none';
            const clip = document.createElement('div');
            clip.className = 'gdc-free-ribbon';
            clip.style.cssText = 'position:absolute;top:0;right:0;width:150px;height:150px;overflow:hidden;pointer-events:none;border-top-right-radius:12px;z-index:2;';
            const rib = document.createElement('div');
            rib.textContent = m === 1 ? 'FIRST MONTH FREE' : `${m} MONTHS FREE`;
            // Sized so the longer "FIRST MONTH FREE" fits on one line without the
            // corner clip cropping the words; generous padding keeps both diagonal
            // tails tucked under the card edges.
            rib.style.cssText = 'position:absolute;top:27px;right:-42px;transform:rotate(45deg);white-space:nowrap;background:var(--neon,#00e0a4);color:#062b22;font-size:9px;font-weight:700;letter-spacing:.05em;padding:3px 46px;text-align:center;box-shadow:0 1px 4px rgba(0,0,0,.35);';
            clip.appendChild(rib);
            card.appendChild(clip);
          }
        }

        const grid = document.querySelector<HTMLElement>('#pricing .price');
        if (!grid || !grid.parentElement || document.querySelector('.gdc-sale-banner')) return;
        const parts: string[] = [];
        const topPct = percentSales.reduce((m, s) => Math.max(m, s.percentOff), 0);
        if (topPct > 0) parts.push(`🔥 Limited-time sale — up to ${topPct}% off`);
        // The free-sale banner line was removed — the "FIRST MONTH FREE" corner
        // ribbon on the plan card already says it, so the top banner was
        // redundant. (The percent-sale banner above is kept.)
        if (!parts.length) return;
        const b = document.createElement('div');
        b.className = 'gdc-sale-banner';
        b.textContent = parts.join('   ·   ');
        b.style.cssText = 'grid-column:1/-1;width:100%;text-align:center;color:var(--neon,#00e0a4);font-weight:700;margin:0 0 1rem;font-size:.95rem;';
        grid.parentElement.insertBefore(b, grid);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [signedIn]);

  // Relabel the pricing CTAs for a SUBSCRIBED DJ: their current plan reads
  // "Current Plan" (disabled), higher tiers "Upgrade", lower "Switch". An
  // unsubscribed (Free) DJ keeps "Choose X" — they're subscribing for the first
  // time. Runs after the static markup is committed; re-runs if state changes.
  useEffect(() => {
    const priceGrid = document.querySelector<HTMLElement>('#pricing .price');
    const cards = document.querySelectorAll<HTMLElement>('#pricing .plan');
    // Clear any prior current-plan highlight first (SPA navigation / logout).
    priceGrid?.classList.remove('has-current');
    cards.forEach((card) => card.classList.remove('is-current-plan'));
    if (currentTier < 1) return; // Free / host / logged-out → leave labels as-is
    // Mark the whole grid so the "Most popular" ribbon steps aside — for a
    // subscriber, the neon-green highlight belongs on the plan they manage.
    priceGrid?.classList.add('has-current');
    cards.forEach((card, idx) => {
      // idx 0 = Free, 1 = Starter … 4 = Enterprise → tier index matches.
      const btn = card.querySelector<HTMLElement>('.btn');
      if (!btn || idx === 0) return;
      btn.classList.remove('is-current');
      // The tier they're ON → neon-green featured card + "Manage Plan" (routes
      // to /subscribe, which is the only place that knows their billing interval,
      // so it can offer a monthly⇄yearly switch correctly). We deliberately
      // DON'T say "Current Plan" — that would be wrong when the Annual toggle is
      // showing a month-to-month subscriber the yearly option.
      if (idx === currentTier) {
        card.classList.add('is-current-plan');
        btn.textContent = 'Manage Plan';
      } else if (idx > currentTier) btn.textContent = 'Upgrade';
      else btn.textContent = 'Switch';
    });
  }, [currentTier, signedIn, djType]);
  // The plan CTAs live in the static LANDING_BODY string, so they can't read
  // React state. Mirror the auth flag onto window: signed-in clicks go to
  // /subscribe (the manage-subscription page — it shows the plan you're on and
  // lets you upgrade/switch), logged-out clicks open the sign-up modal.
  useEffect(() => {
    (window as unknown as { __gdcAuthed?: boolean }).__gdcAuthed = signedIn;
  }, [signedIn]);
  // Toggle the auth-dependent classes on the (never-re-rendered) landing root via
  // the DOM, so resolving auth on load can't re-paint the markup / blink the hero.
  useEffect(() => {
    const el = document.querySelector('.gdc-landing');
    if (!el) return;
    el.classList.toggle('gdc-signedin', signedIn);
    el.classList.toggle('gdc-host', isHost);
    el.classList.toggle('gdc-teammate', isTeammate);
    el.classList.toggle('gdc-mobile', djType === 'mobile');
    el.classList.toggle('gdc-club', djType === 'club');
  }, [signedIn, isHost, isTeammate, djType]);
  useEffect(() => {
    const s = document.createElement('script');
    s.textContent = LANDING_SCRIPT;
    document.body.appendChild(s);
    // Interactive booking-dashboard sample (its CSS + JS are static files in /public).
    // ?v= is a cache-buster — bump it whenever booking-dashboard.js/.css change so
    // browsers holding an old cached copy (which caused a clipped dropdown) refetch.
    const d = document.createElement('script');
    d.src = '/booking-dashboard.js?v=18';
    document.body.appendChild(d);
    return () => { s.remove(); d.remove(); };
  }, []);
  return (
    <>
      {/* Fetch the hero background FIRST. It's a CSS background, so the browser
          only discovers it after parsing the injected <style> — by which point
          it was landing dead last in the waterfall and the hero sat black.
          Preloading it as an image hoists it to the top. Now a ~108KB local WebP
          (was an 8MB CDN PNG), served from /public so it needs no CDN warm-up.
          The preconnect stays for the feature-row thumbnails still on the CDN. */}
      <link rel="preconnect" href="https://d8j0ntlcm91z4.cloudfront.net" crossOrigin="" />
      <link
        rel="preload"
        as="image"
        href="/hero.webp"
        fetchPriority="high"
      />
      {/* Hoist the booking-dashboard stylesheet into <head> as a render-
          blocking sheet (React dedupes + blocks paint on `precedence`). It used
          to live as a <link> INSIDE the dangerouslySetInnerHTML body, where the
          browser fetched it but did NOT block the injected markup from painting
          — so the dashboard sample flashed unstyled (a giant icon, then reflow)
          for the split second before it loaded. In <head> it's applied before
          first paint, so the sample is styled the moment it renders. */}
      <link rel="stylesheet" href="/booking-dashboard.css?v=41" precedence="default" />
      <style dangerouslySetInnerHTML={LANDING_CSS_HTML} />
      <LandingMarkup />
      {redeemHost && canRedeem && createPortal(
        <RedeemCodeBox variant="link" onDiscount={(_c, _d, pct, appliesTo) => applyLandingDiscount(pct, appliesTo)} />,
        redeemHost,
      )}
    </>
  );
}
