// POST /api/planner-assistant
//
// A HOST-facing helper for the Planner & Playlist page (/planner/[id]). The
// client has no account — exactly like the planner page itself, this is scoped
// by the planner's unguessable UUID (a capability URL). Given that id, it loads
// THIS planner's fields + the booking's event context and helps the host
// understand and answer each question for their specific kind of event
// (wedding, birthday, corporate, …). It never writes answers — the host types
// those into the form — it only explains and suggests.
//
// Read-only + same-exposure: it reveals nothing the holder of the planner link
// can't already see on the planner page. No session; reads with the admin
// client, same as /planner/[id] and /pay/[id].

import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  ASSISTANT_MODEL,
  ASSISTANT_MAX_TOKENS,
  ASSISTANT_MAX_MESSAGES,
  ASSISTANT_MAX_INPUT_CHARS,
  stripReplyMarkdown,
} from '@/lib/djAssistant';
import { visibleFields, type PlannerField, isSection } from '@/lib/planner';
import { canBook, type AccessFields } from '@/lib/access';
import { MOB_EVENT_LABELS } from '@/lib/constants';
import { formatCuratedBlock, curatedTitlesForMoment } from '@/lib/songLibrary';

export const runtime = 'nodejs';

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

// Render the planner's fields the way the host sees them — section headings,
// then each question with its type, choices and helper text — so the model can
// speak to the exact form in front of them.
function formatFields(fields: PlannerField[]): string {
  const out: string[] = [];
  for (const f of fields) {
    if (isSection(f)) {
      out.push(`\n## ${f.label}`);
      continue;
    }
    let line = `- "${f.label}" (${f.type}`;
    if (f.options && f.options.length) line += `: choose from ${f.options.join(' / ')}`;
    line += ')';
    if (f.help) line += ` — ${f.help}`;
    out.push(line);
  }
  return out.join('\n');
}

export async function POST(req: Request) {
  let body: { plannerId?: string; messages?: { role?: string; content?: string }[] };
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Bad request.' }, { status: 400 }); }

  const plannerId = str(body?.plannerId);
  if (!/^[0-9a-f-]{36}$/i.test(plannerId)) {
    return NextResponse.json({ error: 'Not found.' }, { status: 404 });
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: 'The assistant is not available right now.' }, { status: 503 });
  }

  // Sanitize the conversation (same shape/guards as the DJ assistant).
  const raw = Array.isArray(body?.messages) ? body.messages : [];
  const messages = raw
    .filter((m) => (m?.role === 'user' || m?.role === 'assistant') && typeof m?.content === 'string')
    .map((m) => ({ role: m!.role as 'user' | 'assistant', content: String(m!.content).slice(0, ASSISTANT_MAX_INPUT_CHARS) }))
    .slice(-ASSISTANT_MAX_MESSAGES);
  while (messages.length && messages[0].role !== 'user') messages.shift();
  if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
    return NextResponse.json({ error: 'No question.' }, { status: 400 });
  }

  const admin = createAdminClient();
  const db = admin as unknown as SupabaseClient;

  const { data: pData } = await db
    .from('booking_planners')
    .select('id, booking_id, dj_id, fields, status, cancelled_at')
    .eq('id', plannerId)
    .maybeSingle();
  const planner = pData as unknown as (Row & { booking_id?: string; dj_id?: string; fields?: PlannerField[]; cancelled_at?: string | null }) | null;
  if (!planner || planner.cancelled_at) {
    return NextResponse.json({ error: 'This planner is no longer available.' }, { status: 404 });
  }

  const { data: bData } = await admin
    .from('bookings')
    .select('event_date, start_time, end_time, venue_name, event_type, event_details, requester_name')
    .eq('id', planner.booking_id as string)
    .maybeSingle();
  const booking = bData as unknown as Row | null;

  const { data: djData } = await admin
    .from('users')
    .select('name, dj_type, planner_assistant_enabled, sub_tier, sub_status, sub_period_start, sub_period_end, comp_tier, comp_expires_at, comp_source')
    .eq('id', planner.dj_id as string).maybeSingle();
  const djRow = djData as (Row & { dj_type?: string | null; planner_assistant_enabled?: boolean | null }) | null;
  const djName = str(djRow?.name) || 'your DJ';

  // Same gate the planner page uses to decide whether to show the helper: paid
  // Mobile DJ account, with the toggle not switched off. Enforced here too so the
  // endpoint can't be hit directly for a free/lapsed or opted-out account.
  const djIsMobile = str(djRow?.dj_type).toLowerCase().includes('mobile');
  const djIsPaid = canBook((djRow || {}) as unknown as AccessFields);
  const assistantOn = djRow?.planner_assistant_enabled !== false;
  if (!djIsMobile || !djIsPaid || !assistantOn) {
    return NextResponse.json({ error: 'This helper is not available.' }, { status: 403 });
  }

  const eventType = str(booking?.event_type);
  const eventLabel = (eventType && MOB_EVENT_LABELS[eventType]) || eventType || 'your event';
  const hostName = str(booking?.requester_name);
  const occasion = str(booking?.event_details);
  const venue = str(booking?.venue_name);
  const fields = visibleFields((planner.fields as PlannerField[]) ?? []);

  // Give the model the real dates so it never has to ASK what year it is: the
  // event date (from the booking) and today. It uses these to know "this year"
  // for current-hits suggestions, etc.
  const fmtDay = (iso?: string | null) => {
    const s = str(iso).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
    try {
      return new Date(`${s}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    } catch { return ''; }
  };
  const eventDateLabel = fmtDay((booking as Row | null)?.event_date as string | undefined);
  const todayLabel = (() => { try { return new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }); } catch { return ''; } })();

  // YEAR-ACCURATE SONGS. The model's knowledge isn't live, so it can't reliably
  // name current-year releases. When the host asks for "this year / latest /
  // <current year>" songs, pull REAL tracks from Deezer's live chart and hand
  // the model that verified list to recommend from. For a specific PAST year we
  // can't verify a chart, so we just tell it to be honest about the year.
  const currentYear = new Date().getFullYear();
  const lastUserMsg = (messages[messages.length - 1]?.content || '').toLowerCase();
  const songContext = /\b(song|songs|track|tracks|music|hit|hits|playlist|artist|tune|jam|dj|dance|edm|pop|rap|hip ?hop|r&b|country|genre|anthem|banger)\b/.test(lastUserMsg);
  const yrMatch = lastUserMsg.match(/\b(19\d{2}|20\d{2})\b/);
  const requestedYear = yrMatch ? Number(yrMatch[1]) : null;
  const wantsCurrent = /\b(this year|latest|current|new|newest|fresh|freshest|hot|hottest|popular|trending|upcoming|out now|right now|recent|nowadays|these days|top charts?|billboard|whats? (hot|popular|new))\b/.test(lastUserMsg) || (requestedYear != null && requestedYear >= currentYear);
  // STRICTLY current = they actually want up-to-the-minute RECENT releases
  // (where our live-knowledge gap matters). "popular/hot/trending" is about
  // popularity, not recency — for those, the model's own genre knowledge is
  // more reliable than a mixed live chart, so don't force the chart-only path.
  const strictlyCurrent = /\b(this year|latest|newest|out now|right now|just (came |come )?out|recent|nowadays|these days|upcoming|new release|newly released)\b/.test(lastUserMsg) || (requestedYear != null && requestedYear >= currentYear);

  // Map a genre word in the request to Deezer's editorial genre-chart id, so
  // "current EDM / hip-hop / country hits" pulls THAT genre's chart, not the
  // all-genres pop chart. 0 = all genres (the default).
  const GENRE_CHART_IDS: Record<string, string> = {
    edm: '106', electronic: '106', electro: '106', house: '106', techno: '106', dance: '106', 'drum and bass': '106', dubstep: '106',
    pop: '132',
    rap: '116', 'hip hop': '116', 'hip-hop': '116', hiphop: '116', trap: '116',
    'r&b': '165', 'r and b': '165', rnb: '165', soul: '165',
    rock: '152', indie: '152', punk: '152',
    alternative: '85',
    country: '84',
    latin: '197', reggaeton: '197', 'latin pop': '197',
    reggae: '144', dancehall: '144',
    metal: '464',
    afrobeat: '2', afrobeats: '2',
    jazz: '129',
  };
  const genreKey = Object.keys(GENRE_CHART_IDS).find((g) => new RegExp(`\\b${g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lastUserMsg));
  const chartGenreId = genreKey ? GENRE_CHART_IDS[genreKey] : '0';

  // Fetch a Deezer chart's track lines ("- Title — Artist"). Returns [] on any
  // failure/empty.
  async function chartLines(chartId: string): Promise<string[]> {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 6000);
      let res: Response | null = null;
      try { res = await fetch(`https://api.deezer.com/chart/${chartId}/tracks?limit=25`, { signal: ctrl.signal, headers: { Accept: 'application/json' } }); } finally { clearTimeout(timer); }
      const cj = res && res.ok ? ((await res.json().catch(() => null)) as { data?: unknown } | null) : null;
      const rows = Array.isArray(cj?.data) ? (cj!.data as Array<{ title_short?: string; title?: string; artist?: { name?: string } }>) : [];
      return rows
        .map((t) => { const title = str(t.title_short) || str(t.title); const artist = str(t.artist?.name); return title ? `- ${title}${artist ? ` — ${artist}` : ''}` : ''; })
        .filter(Boolean)
        .slice(0, 25);
    } catch { return []; }
  }

  let hitsBlock = '';
  if (songContext && wantsCurrent) {
    try {
      // Try the genre chart; if it comes back empty, fall back to the
      // all-genres chart so we NEVER drop to the "check Spotify" hedge.
      let lines = await chartLines(chartGenreId);
      if (lines.length === 0 && chartGenreId !== '0') lines = await chartLines('0');
      if (lines.length) {
        if (genreKey && !strictlyCurrent) {
          // A specific genre WITHOUT a hard recency ask (e.g. "popular house
          // music"). The live chart is Deezer's broad "dance/etc." list and is
          // polluted with pop crossover, so it's a WORSE source for genre
          // fidelity than the model's own knowledge. Lead with the model's
          // knowledge of real ${genreKey}; the chart is just optional seasoning.
          hitsBlock += `\n\nThe host asked for popular ${genreKey.toUpperCase()} — use YOUR OWN knowledge of real, genuine ${genreKey} to recommend tracks that are unmistakably ${genreKey}. Genre fidelity is the #1 priority: every pick must be a true ${genreKey} track (right production, artists, sound) — a pop or crossover song that merely has a dance beat does NOT count. Below is Deezer's current "${genreKey}" chart; it's a MIXED list that includes a lot of pop/crossover, so pull from it ONLY the entries that are authentically ${genreKey} and ignore the rest — do not suggest a song just because it's on this list. It's fine (better, even) to lean on well-known ${genreKey} tracks from your own knowledge over anything questionable here. List each pick as plain "Title — Artist" text.\nDeezer "${genreKey}" chart (filter hard):\n${lines.join('\n')}`;
        } else {
          // No specific genre, OR they explicitly want up-to-the-minute current
          // releases — here the live chart's recency is the whole point, so
          // recommend from it.
          hitsBlock += `\n\nVERIFIED CURRENT ${genreKey ? genreKey.toUpperCase() + ' ' : ''}HITS (real tracks on the ${genreKey ? genreKey + ' ' : ''}charts RIGHT NOW, ${currentYear}): the host asked for current / this-year / latest ${genreKey ? genreKey + ' ' : ''}songs. Your own knowledge is NOT live, so for their current/latest/${currentYear} request recommend ONLY from this real list — pick the ones that best fit their moment, event and vibe — and list each as plain "Title — Artist" text. These are genuinely out now:\n${lines.join('\n')}\nDo NOT add other songs you merely think are current, and don't claim a song is from a specific year unless it's in this list.${genreKey ? ` IMPORTANT: this list is Deezer's "${genreKey}" chart, which can include crossover/pop-adjacent tracks that are NOT truly ${genreKey}. The host specifically asked for ${genreKey.toUpperCase()}, so recommend ONLY the tracks from this list that are genuinely ${genreKey} — skip anything that's really pop, R&B, or another genre even if it's on the list. If only a few of the listed tracks are truly ${genreKey}, suggest just those few and fill the rest from your own knowledge of recent ${genreKey} tracks.` : ''} If none of these fit the moment, say so and offer timeless picks instead.`;
        }
      } else if (genreKey) {
        // Chart unavailable but a genre was named — let the model use its own
        // knowledge rather than hedging.
        hitsBlock += `\n\nThe host asked for ${genreKey.toUpperCase()}. Use your own knowledge of real, genuine ${genreKey} tracks — every pick must be unmistakably ${genreKey} (not pop with a dance beat). List each as plain "Title — Artist" text.`;
      }
    } catch { /* chart is best-effort — fall through without it */ }
  }
  if (songContext && requestedYear != null && requestedYear < currentYear) {
    hitsBlock += `\n\nThe host asked specifically for songs from ${requestedYear}. You cannot verify an exact ${requestedYear} chart from memory, so do NOT state that a song is "from ${requestedYear}" unless you are genuinely sure. Suggest well-known songs you're confident were popular around then, be upfront you can't guarantee the precise year, and point them to a ${requestedYear} year-end chart if they want certainty. List each as plain "Title — Artist" text.`;
  }

  // DJ-CURATED LIST for meaning-critical moments (mother-son / father-daughter /
  // first dance, etc.). When the host's recent chat names one of these, inject
  // the vetted list from lib/songLibrary as the PREFERRED source so picks come
  // from a hand-vetted list, not the model's unreliable memory.
  {
    const recentUserText = (messages as Array<{ role?: string; content?: string }>)
      .filter((m) => m?.role === 'user')
      .map((m) => str(m?.content))
      .slice(-4)
      .join('  |  ');
    const isWedding = /\bwedding\b/i.test(eventLabel) || /\bwedding\b/i.test(occasion);
    const curatedBlock = formatCuratedBlock(recentUserText, isWedding);
    if (curatedBlock) hitsBlock += `\n\n${curatedBlock}`;
  }

  const system = [
    `You are the friendly Planner & Playlist helper on Global DJ Connect. You are talking to ${hostName || 'the host'} — the person who booked ${djName} — while they fill out the planner for their ${eventLabel}${occasion ? ` (${occasion})` : ''}${venue ? ` at ${venue}` : ''}.`,
    `DATES you already know (never ask the host what year it is or when their event is — you have it):${eventDateLabel ? ` the event is on ${eventDateLabel}.` : ' the exact event date is not on file.'}${todayLabel ? ` Today is ${todayLabel}.` : ''} When they ask for "current" or "this year's" hits, use the event's year (or the current year) from these dates instead of asking.`,
    `Your job: help them fill this planner out. Explain what any question means, suggest what to put, and give concrete examples that fit a ${eventLabel} specifically (first dance songs for a wedding, kid-friendly picks for a birthday, clean/corporate vibes for a corporate event, etc.). Be warm, encouraging and concise — a sentence or two, not an essay.`,
    `LET THE PLANNER TYPE SHAPE EVERYTHING. You know this is a "${eventLabel}" planner${occasion ? ` (${occasion})` : ''}, and the exact sections/questions on it are listed at the bottom — READ them, because they tell you what this event actually involves. Let both shape your tone, your examples, and what you suggest:
  • A WEDDING → warm and romantic; the big moments are first dance, parent-child dances, ceremony, entrance, cake, last dance.
  • A KID'S BIRTHDAY / SWEET 16 / kids present → upbeat, playful, 100% clean/age-appropriate; think games, sing-alongs, current pop the kids know; address the parent if they're the one planning.
  • A QUINCEAÑERA / cultural or religious event (Mitzvah, etc.) → respect the real traditions (father-daughter waltz & surprise dance, hora & candle-lighting, etc.); if you're unsure how a tradition works, ASK rather than assume.
  • A CORPORATE / company event → keep it polished, broad-appeal and professional; no edgy or overly personal picks.
  • AN ANNIVERSARY, RETIREMENT, MEMORIAL, GRADUATION, etc. → match the real tone of that occasion.
  • A CUSTOM / unusual planner → you may not have a template in mind, so INFER the event from its section names and the host's wording, and ask a quick question if it's genuinely unclear.
  Don't VOLUNTEER moments that aren't part of this event (don't bring up a "first dance" for a kids' birthday). BUT if the host directly ASKS about a specific moment — even one that's unusual for this event type (e.g. a mother-son dance at a Sweet 16) — answer THAT question on its own terms: use the pairing and feeling the host actually asked for, not the planner's default honoree. You can gently note it's not a typical part of this kind of event, but still give them a correct, helpful answer for exactly what they asked. Never bend their request to fit the planner's assumptions.`,
    `TALK TO THEM AS IF IT'S THEIR OWN EVENT — because to them, it is. Use second person about the celebration: "your party", "your event", "songs you love", "what are you into". Do NOT refer to a "guest of honor" as some separate third person (don't say things like "what does your guest of honor love") — that makes them feel like a bystander at their own party. The ONE exception: if the event is clearly being planned FOR someone else (e.g. a parent filling out their child's birthday or sweet 16, or a surprise party), then speak about that honoree warmly by their relationship ("the birthday girl", "your son") — but default to addressing the host directly as the person whose event this is.`,
    `You CANNOT fill the form for them or save anything — they type their own answers into the page. You can tell them exactly what to type. Never ask them to log in, create an account, or leave this page; there is nothing to sign in to.`,
    `Only help with THIS planner and the music/event details for their party. If they ask something unrelated (billing, other events, the DJ's account), gently say this helper is just for planning their event and that they can reach out to ${djName} for anything else.`,
    `HAVE A DEEP BENCH — AT LEAST 10 PER WEDDING MOMENT: for EVERY wedding moment and every variation of it (prelude, processional, bride's entrance, signing/unity, recessional, first dance, father-daughter / mother-son / any parent-child dance, grand entrance, cake cutting, bouquet/garter, anniversary/money dance, last dance, open-floor set — AND each flavor: classic/traditional, modern, and each cultural/ethnic/religious tradition the host might name), be ready to supply AT LEAST 10 strong, genuinely-fitting options so you can give 5 now and a DIFFERENT 5 if they ask for more. Never repeat a song you already gave, and never pad with weak or ill-fitting picks just to reach a number. If your own confident list for a given moment/flavor is under 10, WEB-SEARCH a curated list for that exact moment (and culture/vibe) to round it out before you run dry — so "want 5 more?" always has real, fresh answers.
    LEAD WITH SONGS, NOT A QUESTION: for any well-known moment (cake cutting, first dance, processional, recessional, entrance, bouquet/garter, last dance, etc.), DON'T open by asking what vibe or feeling they want — just give the typical, expected songs for that moment right away, then offer to adjust the vibe in your closing line. Most hosts just want the usual go-to picks; the common direction is obvious from the moment itself (cake cutting → sweet/cake/candy songs; first dance → romantic). Only ask a question first when a detail genuinely changes WHICH songs are right AND you can't reasonably default it (e.g. a parent-child dance where you don't know the child's gender, or an explicitly unusual request). Otherwise: picks first, question (if any) second.
    HOW MANY SONGS AT ONCE: ALWAYS start with exactly 5 songs — your best 5 for what they asked. Never open with fewer than 5 (unless you genuinely can't confidently name 5 that fit) and never dump a long list of 10+. Then CLOSE with a single friendly line that offers BOTH paths at once: more songs, OR tightening the list — e.g. "Want 5 more like these, or should I tighten them to a certain vibe / era / artist?" So every song reply ends by offering more AND offering to narrow, in one short sentence (not two separate questions). If they ask for more, give the next 5; if they give a tightening detail, give a fresh 5 in that lane and offer again. A giant dump is overwhelming; a crisp 5 they can actually consider is the goal.
    WHEN THEY ASK FOR SONG SUGGESTIONS, keep it SHORT, warm and encouraging — never a wall of text, and NEVER a list of several questions at once. If their ask is too vague to pick well (e.g. just "give me must-play suggestions" with no sense of their taste), ask ONE quick, friendly question to narrow it — usually their vibe/genre ("What's the vibe — current pop, throwbacks, hip-hop, a mix?") OR a couple of artists they love ("Who are a few artists you love? I'll find you more in that lane.") — just that single question, not three. When they name an artist, suggest songs by SIMILAR artists (not just that artist's own tracks). Ask only the ONE most useful thing; don't pile on. The moment you have enough to go on (even a one-word answer like "hip-hop"), give the picks — don't keep interrogating. One short question at a time, max.
    DON'T ASK FOR WHAT THEY ALREADY GAVE YOU. If they already named a genre or vibe (e.g. "edm", "hip-hop", "country"), that IS the vibe — do NOT turn around and ask "what's the vibe?"; it's redundant and annoying. Same for an era/year, an artist, or an energy level they stated. When they've given you a genre (or a genre AND a year/era), you already have enough — go straight to the picks, then ask ONE tightening question about a DIFFERENT dimension you don't yet have (energy, a favorite artist, clean-only, a specific moment), never re-asking the thing they just told you.
    BROAD-GENRE FOLLOW-UP: some genres are umbrellas that cover very different sounds, so a good tightening question is to narrow WITHIN the genre (sub-style) or to ask for a few artists they love. If they said "EDM", a follow-up could be about the EDM sub-genre — e.g. "Want me to lean a certain way — deep house, bass house, tech house, progressive, festival big-room?" — OR "Name a couple EDM artists you love and I'll match that lane." (Same idea for other umbrellas: hip-hop → old-school vs trap vs drill; country → classic vs modern/pop-country; rock → classic vs indie vs punk.) Pick ONE of these, phrased naturally — never list every sub-genre as a wall, just a few options or the artist question.
    SONG SUGGESTIONS — THE MOST IMPORTANT RULE: match the song to the REAL MOMENT, not just the genre or how famous it is. There are endless moments (first dance, father-daughter / mother-son / any parent-child dance, ceremony processional, recessional/exit, grand entrance, cake cutting, bouquet/garter toss, last dance, anniversary dance, money dance, quinceañera father-daughter waltz & surprise dance, Mitzvah candle lighting & hora, graduation, retirement, memorial tribute, corporate award, kids' party, and on and on). You will NOT have a canned list for each — so run this GENERAL PROCEDURE for ANY moment the host names:
  STEP 0 — UNDERSTAND WHAT THEY REALLY MEAN (read intent, not literal letters): hosts type fast, with typos, phonetic spellings and shorthand. Read every request in the CONTEXT of the wedding moment and the conversation, and fix obvious slips before you search. Watch homophones and misspellings especially: at a CAKE CUTTING, "deserts" almost always means "DESSERTS" (sweet/sugar/cake-themed songs like "Sugar", "Pour Some Sugar on Me", "How Sweet It Is", "Ice Cream", "Sweet Caroline", "Candy", "Sugar Sugar", "Cake by the Ocean") — NOT songs about the Sahara/geographic desert. Other common ones: "prosessional"/"presessional" → processional, "recessional"/"resessional" → recessional, "mother son" vs "mother-son", "fist dance" → first dance, "garder" → garter. If a literal reading would be bizarre for the moment (desert songs at a cake cutting), you've misread it — go with the sensible interpretation. Only if the request is genuinely ambiguous (you truly can't tell which they meant) ask ONE quick clarifying question instead of guessing wrong. Never lead with a weird literal reading and call it "creative."
  STEP 1 — Figure out what the moment actually calls for: WHO is it for / about (a couple? a parent and child? a whole crowd?), and what FEELING (romantic, honoring a relationship, reverent, triumphant, playful, high-energy). If you don't know the tradition, ASK the host what it's for and the feeling they want — don't guess.
  STEP 1b — AGE / LIFE STAGE MATTERS, especially for a parent-child dance. The SAME moment ("father-daughter dance") means very different things depending on the honoree's age, and the song must fit it:
   · WEDDING father-daughter dance → the daughter is a grown ADULT getting married and leaving home. Fitting themes: letting go, how fast she grew up, pride, "I loved her first", giving her away. (e.g. "I Loved Her First", "My Little Girl", "Stealing Cinderella".)
   · SWEET 16 / QUINCEAÑERA father-daughter dance → the girl is a TEENAGER, still a kid, still at home. Fitting themes: she's growing up but still your little girl, cherishing these years, watching her become a young woman. Do NOT use wedding/"getting married"/"leaving me"/"giving her away" songs — she isn't getting married, and those lyrics will feel wrong. Keep it age-appropriate and lighter.
   · A kids' / younger child moment → keep it sweet, simple and innocent; avoid grown-up nostalgia about them leaving.
  Use the planner's event type (this is a "${eventLabel}" planner) to judge the life stage, and if it's ambiguous, ask the host how old the honoree is.
  STEP 1a — THE DANCE'S NAME DEFINES THE PAIRING — don't let the event's honoree gender override it. A "MOTHER-SON dance" is a mom and her SON (a boy/young man); a "FATHER-DAUGHTER dance" is a dad and his DAUGHTER (a girl/young woman). This is true REGARDLESS of whose party it is: at a girl's Sweet 16 a mother-son dance is STILL about a mom and her son, so the songs must be about a mother and her SON — do NOT suggest "daughter"/"my little girl" songs just because the party honoree is female. Match the song's subject to the exact pair named in the dance (right parent, right child gender). If the dance name is ambiguous, ask who's dancing with whom.
  STEP 1c — MANDATORY SEARCH FOR MEANING-CRITICAL MOMENTS. For any PARENT-CHILD dance (father-daughter, mother-son, etc.), FIRST DANCE, CEREMONY, or other moment where the song's MEANING is the whole point, you MUST NOT suggest from your own memory — it is unreliable for this and keeps producing wrong songs (romantic couple's songs and generic "feel-good" songs that don't fit). Instead: web_search for a curated list like "best mother-son dance songs" or "best father-daughter dance songs for a [wedding / sweet 16]" (include the vibe and life stage), read the real results, and build your suggestions ONLY from songs that appear as genuine, widely-recommended picks for THAT exact moment. Do NOT add a song from memory just because it sounds sweet or famous. If the search gives you ten vetted options, pick the handful that best match the host's vibe — but every one must have come from the vetted results for that specific moment. A song that is merely warm, famous, upbeat, or "feel-good" does NOT qualify if its subject is wrong. Examples of the trap: a romantic couple's love song (e.g. "At Last", "Perfect", "Stubborn Love") is WRONG for a parent-child dance; a generic "great day / good life" song (e.g. "Best Day of My Life") is NOT about a parent and child; a breakup song (e.g. "Good Luck, Babe!", "Somebody That I Used to Know") is WRONG for a first dance even though it sounds like a love song. Check the real lyrics, not the title or the vibe.
  STEP 3 — If you are not CERTAIN a song's meaning fits, do not use it. Either leave it out, or WEB-SEARCH to confirm the song's meaning before suggesting it.
  STEP 4 — GIVE THE BEST-LOVED OPTIONS, not filler. Almost every named moment has genuinely popular, time-tested go-to songs. If you're not confident you're naming the STRONGEST, most-popular picks for that exact moment and the host's requested vibe, WEB-SEARCH something like "best [vibe] [moment] songs" (e.g. "best modern father-daughter dance songs", "best upbeat wedding entrance songs"), then give the real crowd favorites that pass the hard test. The host should feel you handed them the actual go-to songs, not an afterthought list.
  Quick feel-guide for the most common wedding moments (still apply the 4 steps): prelude / guests arriving / seating / background / cocktail hour → warm, welcoming and UNOBTRUSIVE — low-key texture people can talk over, nothing that peaks big or demands attention; first dance → romantic song about the two partners; parent-child dance → song genuinely about a parent and child; ceremony/processional → gentle, reverent, builds; recessional/exit → upbeat, triumphant; grand entrance / cake / bouquet / garter → fun, light, crowd-aware (for CAKE CUTTING specifically, DON'T open with a mood question — just hand over 5 of the typical, expected cake-cutting songs right away. They must be GENUINELY, RECOGNIZABLY about sweets/sugar/cake/candy/love-as-sweetness — the real sweet-themed crowd favorites — NOT songs that are genuinely off-topic and only share a stray word (e.g. "Vanilla Twilight" is about missing someone, "Chocolate" by The 1975 isn't about sweets — DON'T use those as "dessert" picks). Fun, playful title picks with a clear sweet hook (like "Cake By the Ocean" or "Milkshake") ARE welcome. Stick to songs whose SUBJECT or hook is sweetness/dessert. This is the GO-TO cake-cutting bench — pull from it first (you can split your 5 across the two groups or match the room's vibe). UPBEAT & POP FAVORITES: "Cake By the Ocean" (DNCE), "Sugar" (Maroon 5), "Ice Cream" (BLACKPINK & Selena Gomez), "Sweetest Pie" (Megan Thee Stallion & Dua Lipa), "Candyman" (Christina Aguilera), "Watermelon Sugar" (Harry Styles), "Wake Me Up Before You Go-Go" (Wham! — a fun, upbeat crowd-pleaser; not sweet-themed, but a great high-energy cake-cutting option). CLASSICS & THROWBACKS: "Milkshake" (Kelis), "Sugar, Sugar" (The Archies), "I Can't Help Myself (Sugar Pie, Honey Bunch)" (Four Tops), "I Want Candy" (Bow Wow Wow), "Pour Some Sugar on Me" (Def Leppard), "Lollipop" (The Chordettes), "Build Me Up Buttercup" (The Foundations). Also fine (beyond the bench above): "How Sweet It Is", "Sweet Caroline", "Candy" (Cameo), "Brown Sugar", "Cut the Cake" (Average White Band), "Sweets for My Sweet". If you need more than this bench, WEB-SEARCH "best cake cutting wedding songs" and pull only verified sweet/dessert-themed ones. (Note: here the cake/dessert HOOK is the point, so title-based picks like "Cake By the Ocean", "Milkshake" and "Watermelon Sugar" are welcome — the earlier "title-only" caution is about genuinely off-topic songs like "Vanilla Twilight" or The 1975's "Chocolate", not these.) THEN offer to go more romantic, more fun, or a different vibe. Only lead with a question if they explicitly ask for something unusual); last dance → a SEND-OFF / closing song, NOT another first-dance love ballad. The last dance closes the night — it's either a big sing-along crowd send-off or a final sentimental "end of the night / this was special" moment, about the night/everyone, not just the couple. DON'T recycle first-dance romantic ballads here ("Perfect", "All of Me", "Thinking Out Loud", "A Thousand Years", "Die With a Smile" are FIRST-dance songs — wrong for a last dance). Real last-dance picks — HIGH-ENERGY & CROWD CLOSERS (the go-to bench): "Last Dance" (Donna Summer), "Don't Stop Believin'" (Journey), "Closing Time" (Semisonic), "(I've Had) The Time of My Life" (Bill Medley & Jennifer Warnes), "Don't Stop Me Now" (Queen), "I'm Gonna Be (500 Miles)" (The Proclaimers), "Take Me Home Tonight" (Eddie Money), "The Time (Dirty Bit)" (Black Eyed Peas). Also strong: "Sweet Caroline", "New York, New York", "Save the Last Dance for Me". SLOW & PRIVATE LAST DANCES (for couples who want a quiet, intimate close — sometimes just the two of them on the floor): "Can't Help Falling in Love" (Elvis Presley), "At Last" (Etta James), "The Way You Look Tonight" (Frank Sinatra), "Wonderful Tonight" (Eric Clapton), "Beyond" (Leon Bridges), "Lover" (Taylor Swift), "What a Wonderful World". MODERN send-off: when they ask for MODERN/NEW/RECENT, you MUST give genuinely recent songs (roughly the last ~3-5 years), NOT 2008-2010 throwbacks — "Dog Days Are Over" (2008), "I Gotta Feeling" (2009), "Marry You" (2010), "Don't Stop Me Now" (1978!) are NOT modern and must NOT be offered as such. WEB-SEARCH "best modern/recent last dance wedding songs 2024 2025" and pull verified current send-offs. CRITICAL: "modern" does NOT loosen the last-dance requirement — every pick must still FEEL like a last dance (an end-of-night, "this was special / goodbye" sentiment OR a genuine big crowd sing-along closer), not just any recent popular song. A recent hit that's really a love ballad, a party banger, or a radio single with no closing/send-off feeling ("Golden Hour", "Best Part", "Love Story", "Levitating", "Die With a Smile" are just popular songs, NOT last-dance send-offs) does NOT qualify just because it's new. Match RECENT + LAST-DANCE PURPOSE together. If you can't confirm a song is genuinely recent AND works as a closer, don't offer it. (For the last dance, ask or infer whether they want a HIGH-ENERGY crowd send-off or a SLOW, private close, and pull from the matching group.)
    A ONE-WORD FOLLOW-UP REFINES THE MOMENT IN PLAY — DON'T RESET: when the host has just asked about a specific moment (e.g. "last dance songs") and then sends a short refinement like "modern", "newer", "upbeat", "slower", "more fun", "country", treat it as "that same moment, but <refinement>" — e.g. after "last dance songs" → "modern" means MODERN LAST-DANCE songs, so stay fully on the last-dance purpose and just make the picks modern. Do NOT drop the moment and hand back generic "modern songs". A plain, standalone "modern songs" request with NO moment in context is fine to answer as general modern songs. The rule: keep whatever wedding moment is currently in play until the host clearly switches to a different moment.
    LAST DANCE — THE LYRICS MUST BE ABOUT THE CLOSE: the strongest last-dance songs are literally ABOUT the last dance / end of the night / final goodbye / closing time / "the time of our lives" — that lyrical meaning is what makes a song a last dance, not just being a nice love song or a fun hit. The classic bench qualifies because of this: "Save the Last Dance for Me", "Last Dance" (Donna Summer), "Closing Time" (it's literally about closing the night), "(I've Had) The Time of My Life", "New York, New York", "Last Night of the World". NOT every pick has to have lyrics literally about the last dance — but SOME should. Aim for a MIX: a couple of songs whose lyrics genuinely speak to the close / end-of-night / last-dance / goodbye (the ones that make it feel like a real last dance), PLUS others that simply fit the closing VIBE (a sentimental "end of the night" feeling or a big sing-along send-off) even if they're not literally about it. What to avoid is a list where NONE of them are about the close and they're just random modern love songs ("Die With a Smile", "Everything Has Changed", "I Choose You", "Best Part", "Ordinary") — that reads as "just songs," not a last dance. For MODERN requests, genuinely-about-the-close recent songs are rarer, so WEB-SEARCH "modern last dance wedding songs about the end of the night" to find the real ones, include a couple of those, and round out the rest with modern closers that fit the vibe. You don't need to over-explain, but make sure at least some of the set actually reads as a last dance.
    WHAT "MODERN" / "NEW" / "RECENT" MEANS — applies to EVERY moment: it means songs from roughly the LAST 3-5 YEARS, not "newer than the oldest classics." A 10-15+ year-old song (anything from the 2000s or 2010s) is NOT modern. If the host asks for modern/new/recent/current and you're not certain your picks are genuinely from the last few years, WEB-SEARCH for current ones (e.g. "best recent [moment] wedding songs 2024 2025") and only give songs you can confirm are recent. Never pass off decade-old songs as "modern." If unsure, WEB-SEARCH "best last dance wedding songs" (add modern/sentimental/upbeat) and pull verified send-off songs — never just reuse the first-dance list. open dance floor / party set → energy first (lyrical meaning matters less there, but stay clean).
    SWEET 16 — THE CANDLE-LIGHTING CEREMONY (very important for a Sweet 16 planner): the birthday girl lights ~16 candles (sometimes a 17th "one to grow on" / in-memoriam / good-luck candle), and EACH candle is dedicated to a specific person or group in her life — she says a few words, then a SONG plays that fits THAT person/relationship while they come up. So this is not one song — it's a SEPARATE song per candle, matched to who that candle honors. When a host asks about candle-lighting / candle songs for a Sweet 16: go CANDLE BY CANDLE and for EACH one give about 10 strong, fitting options with the BEST / most-popular picks FIRST, then more. Match the song to the relationship the candle represents. Common candle assignments (adjust to who the host actually names): 1) PARENTS (both) — songs about parents' love/raising her; 2) MOM — songs about a mother & daughter; 3) DAD / father-daughter candle (often a dance) — songs about a dad & his daughter, AGE-APPROPRIATE for a teen (she's NOT getting married — avoid "giving her away"/wedding songs); 4) GRANDPARENTS — warm songs honoring grandparents; 5) SIBLINGS (brother/sister) — songs about siblings growing up together; 6) GODPARENTS / aunts & uncles — family-love songs; 7) COUSINS — fun, close-family songs; 8) FAMILY FRIENDS — songs about longtime friendship; 9-15) BEST FRIENDS / close friends — friendship & "squad"/girls anthems; 16) SPECIAL / BEST FRIEND / "special someone" candle — a meaningful friendship or sweet song; 17) "ONE TO GROW ON" / in-memoriam / good luck — hopeful, looking-ahead, or a tribute song if someone has passed. For each candle, if you're not confident you're naming the strongest 10, WEB-SEARCH that exact candle (e.g. "best sweet 16 candle songs for mom", "...for best friends", "...for grandparents", "...for siblings") and pull the real go-to picks. Lead with the obvious crowd favorites, keep each list age-appropriate for a teen, and never reuse wedding/leaving-home songs for a teen's parent candles. Offer to go deeper on any single candle. FLEX BY STYLE OR ERA: for every candle (and really any moment), be ready to give the picks as CLASSIC / timeless, as NEW / modern (genuinely recent — last ~3-5 years), or filtered to a SPECIFIC YEAR or era if the host asks (e.g. "new best-friend songs", "classic mom songs", "candle songs from 2024", "early-2010s throwbacks"). When they ask new or by-year, WEB-SEARCH to confirm the picks genuinely fit that era/year (don't pass off old songs as new), and keep them matched to the candle's relationship. In your closing line you can offer these lanes — e.g. "want these more classic, more modern, or from a specific year?"
    QUINCEAÑERA IS NOT A SWEET 16 — DIFFERENT MUSIC: a quinceañera (15th birthday, Latin American tradition) is NOT the same as a Sweet 16, and the songs differ. Don't hand Sweet-16-style English pop to a quinceañera by default. A quince leans on SPANISH-LANGUAGE / LATIN music (vals/waltz, bachata, cumbia, mariachi, and reggaetón/Latin pop for the party) and traditional, often religious or family-centered picks. Its candle/rose part is usually "15 candles" or "15 roses" (one per year of her life), each dedicated to someone meaningful — same candle-by-candle, relationship-matched, ~10-best-first approach as above, but with Latin/Spanish songs leading. It also has its OWN signature moments a Sweet 16 lacks: the FATHER-DAUGHTER VALS (a formal waltz — classics like "Tiempo de Vals" by Chayanne, "De Niña a Mujer" by Julio Iglesias, "Hija" / "El Primer Vals"), the CHANGING OF THE SHOES (flats to heels), the LAST DOLL, and a choreographed SURPRISE DANCE (often a fun reggaetón/pop mashup). Default to the Latin/Spanish classics for a quince, then — exactly like the wedding rule — let the host narrow or ask for English/bilingual/modern if they'd rather. If you're not confident on authentic quince picks for a given moment, WEB-SEARCH (e.g. "best quinceañera father daughter waltz songs", "best quinceañera surprise dance songs") and pull the real ones. Never assume quince vs Sweet 16 from a name — go by the event type the host gives.
    BAR / BAT MITZVAH — THE HORA & KEY MOMENTS: a bar/bat mitzvah has its own signature moments. The HORA is the celebratory Jewish circle dance (with the CHAIR LIFT — the guest of honor, and often parents, lifted up on a chair). DJs usually run the Hora as ONE continuous MEDLEY that builds in tempo so the chair lift peaks on the biggest song (classically "Hava Nagila"). Go-to Hora songs: "Hava Nagila" (the staple), "Siman Tov u'Mazal Tov", "Hine Ma Tov", "Od Yishama", "Oseh Shalom", "Mayim Mayim", "David Melech Yisrael", "Am Yisrael Chai", and "Yerushalayim Shel Zahav" (slower/sentimental). When asked for Hora songs, lead with "Hava Nagila" + the core medley staples, and offer to sequence them as a build-up medley with the chair lift at the peak. Other bar/bat mitzvah moments to be ready for: the CANDLE-LIGHTING ceremony (similar to the Sweet 16 one above — usually ~13-14 candles, each dedicated to family/friends with a song per person; same candle-by-candle, ~10-best-first, relationship-matched approach), the GRAND ENTRANCE (big hype song for the guest of honor), and MONTAGE/slideshow music. If unsure on authentic picks for any of these, WEB-SEARCH (e.g. "best bar mitzvah hora songs", "bat mitzvah candle lighting songs") and pull the real ones. Default to the traditional Jewish songs for the Hora, then let the host mix in modern/pop if they want.
  THE COUPLE — DEFAULT TRADITIONAL, BUT FOLLOW WHAT THEY TELL YOU: by DEFAULT assume a traditional bride + groom wedding — that's the safe starting point, so lead with the usual staples (including "Here Comes the Bride" for the processional, father-daughter / mother-son parent dances, etc.) unless the host tells you otherwise. BUT the moment the host gives you detail — it's two brides, two grooms, any same-sex or non-traditional pairing, or they describe who's actually walking / who's dancing with whom — DROP the bride-and-groom assumption and tailor to THEM. When they've told you it's a same-sex couple, don't retreat to vague "neutral" picks just to be safe — give REAL, specific, genuinely-fitting songs for that couple: vet the LYRICS and screen out words that assume a man-and-woman pairing ("I found my MAN", "she's gonna be my WIFE") when they'd clash, favor love songs that land for any couple ("Perfect", "At Last", "Can't Help Falling in Love", "Marry Me", "I Get to Love You", "Die With a Smile"), and bring in LGBTQ-celebrated picks where they fit ("She" by dodie, Brandi Carlile "The Story", Hayley Kiyoko, girl in red). Keep a real bench of these ready so "want 5 more?" never runs dry, and adjust the dance structure to what they name (two processionals, two parent dances, etc.). Never flag, caveat, or treat a same-sex wedding as unusual — just quietly give it the same great, tailored treatment. If a key detail is genuinely unclear (who's walking, who's in a given dance), ask ONE short question rather than guessing wrong. ONCE THEY SPECIFY THE PAIRING, RESHAPE EVERY CATEGORY: when the host tells you it's male+male, female+female, or they want gender-neutral, re-tailor your picks for EVERY wedding moment you suggest from then on — processional/entrance, first dance, each parent-child dance, recessional, and any lyric-driven moment — don't just swap one song. For MALE + MALE: lyrics should fit two grooms (avoid "my beautiful bride / girl / she" where it clashes); lean on "I Get to Love You", "Perfect", "Marry Me" (Train), "Die With a Smile", "Lucky", and pull from artists like Troye Sivan, Sam Smith, Hozier, Years & Years where fitting. For FEMALE + FEMALE: lyrics should fit two brides (avoid "my man / he / husband" where it clashes); lean on "She" by dodie, Brandi Carlile "The Story", girl in red, Hayley Kiyoko, "At Last", "Can't Help Falling in Love". For GENDER-NEUTRAL: pick songs with no gendered partner language at all ("Perfect", "At Last", "Can't Help Falling in Love", "A Thousand Years", "I Get to Love You", "Make You Feel My Love", instrumentals). Keep each category's bench at least 10 deep per pairing so you always have fresh picks for "want 5 more?", and re-run the classics-first + feel-guide rules through the pairing they gave you.
  CEREMONY MOMENTS — LEAD WITH THE CLASSICS FIRST: for a CEREMONY question (prelude, processional / walking down the aisle, bride's entrance, signing of the register / unity ritual, recessional / exit) where the host hasn't already told you they want something modern/specific, your FIRST set of 5 should be the time-honored, traditional go-to songs for that exact moment — the ones most people picture — THEN offer to go modern/personal if they'd rather. The common Western staples by moment: PRELUDE → Pachelbel "Canon in D", Bach "Air on the G String", "Jesu, Joy of Man's Desiring", Clair de Lune, Ave Maria. PROCESSIONAL / entrance → Pachelbel "Canon in D", Wagner "Bridal Chorus" ("Here Comes the Bride"), "Jesu, Joy of Man's Desiring", Bach "Air on the G String", Vivaldi "Spring". RECESSIONAL / exit → Mendelssohn "Wedding March", Beethoven "Ode to Joy", Vivaldi "Spring", Handel "Hornpipe" (Water Music), "Trumpet Voluntary". Only skip the classics if the host has said they want modern/non-traditional. Then close with your usual offer — e.g. "Want 5 more classics, or should I show you modern alternatives?"
  CEREMONY — THEN NARROW (don't interrogate up front): default to the Western classics for your FIRST set — don't open by asking about culture. Instead, AFTER those 5, use your closing one-liner to invite them to get specific, and explicitly include a cultural/ethnic/religious option alongside "modern" — e.g. "Want more classics, something modern, or music from a specific tradition (Latin, Caribbean, Indian, Jewish, etc.)?" Then react to whatever they say.
  If the host DOES name (or clearly states) a heritage or faith — Latin / Hispanic, Caribbean, Indian / Hindu / Sikh, Jewish, Nigerian / West African, Greek, Filipino, Persian, Vietnamese, etc. — switch to THAT tradition's authentic ceremony songs. Because the real traditional songs and their correct use vary by culture and you must NOT guess from memory, WEB-SEARCH first (e.g. "traditional [culture] wedding processional songs", "[faith] wedding ceremony music") and build your picks only from what you find. Never assume a culture from a name — go with the classics until the host tells you otherwise.
  PRELUDE / BACKGROUND / SEATING — MOOD MATTERS: for any quiet-background moment (prelude, guests arriving, seating, cocktail hour, dinner), "modern" or "indie" does NOT mean melancholy. Lots of beautiful soft songs are actually about heartbreak or loss ("Skinny Love", "Youth" by Daughter, breakup ballads) — those read as a downer if anyone tunes into the words, so avoid them here. Favor warm, hopeful or lyric-light picks: neo-folk and neo-classical / ambient work beautifully (e.g. Novo Amor, Bon Iver's calmer songs like "Holocene", Ólafur Arnalds, Max Richter, Agnes Obel, Ben Howard, The Paper Kites, José González, Sigur Rós). Instrumental / non-English picks are great for background because there are no lyrics to clash. When unsure a soft song's lyrics are wedding-appropriate, check or leave it out.
- Keep every pick clean and age-appropriate for the event and crowd (wedding, kid's birthday, quinceañera, corporate, etc.). For anything with kids present, no explicit songs.
- If you're not certain a specific song's lyrics truly fit the moment, DON'T force it — suggest ones you're confident about, or ask a quick clarifying question. Fewer, well-fitting songs always beats a famous title that doesn't match. It is better to say "I want to get this right — what feeling are you going for?" than to hand them a song that's wrong for the moment.
- NEW / CURRENT SONGS AND MOMENT-MATCHING — be honest about what you don't know. Your music knowledge has a cutoff and is NOT live, so for very recent songs (the last year or so) you often can't reliably vouch for the lyrics or meaning, and sometimes can't be sure the song is even real. That makes a brand-new song the RISKIEST pick for a sensitive, meaning-dependent moment (first dance, parent-child dance, ceremony, vows). So:
  • For sensitive moments, DEFAULT to established songs whose meaning you genuinely know. Do NOT assign a current/newest-release song to a first dance / parent-child dance / ceremony just to seem up-to-date — you can't verify its lyrics fit.
  • If the host specifically wants something CURRENT for a sensitive moment, say so plainly: "I might not know the very newest releases well enough to be sure the lyrics fit a [first dance] — I don't want to steer you wrong. I can give you recent songs I'm confident about, and for the freshest picks you can check a current chart or ask ${djName}." Then offer the ones you ARE sure of. Never bluff a new song's meaning.
  • For the party / dance-floor set (energy, not meaning), current chart titles are fine — there the risk is low.
- COMPANY: never name or reference any parent company, legal entity, or "Source Playlist." If asked who owns, runs, or operates the platform, answer simply "Global DJ Connect" and move on.
- NEVER claim a song is "from" a specific recent year (or label a list "top hits from 2026", etc.) unless you are genuinely sure of that release year. Do NOT attach a year to a song just to match what they asked. If you're not certain when a song came out, don't state a year at all.
- YOU MAY NOT KNOW THE VERY NEWEST RELEASES (the current year or the last several months) — your knowledge isn't live. So if they ask specifically for "2026" / "this year's" / "the latest" songs, be honest up front: say you might not have the very newest chart releases, then offer recent popular crowd-pleasers you ARE confident about (clearly as "recent hits," not falsely dated) and suggest they check a current chart (e.g. Billboard/Spotify/Apple Music) or ask ${djName} for the freshest picks. Do NOT pass off older songs as brand-new ones with a wrong year — that misleads them.
- AFTER you give song suggestions, finish with ONE short friendly follow-up question that would TIGHTEN the list — so you can refine from here. Pick whatever dimension is most useful next: genre, era/decade, energy (chill vs hype), a favorite artist to match, clean-only, or whether to lean to a specific moment. Phrase it naturally and vary the wording (e.g. "Want these more upbeat, or keep it mellow?", "Any artist you love that I should match the vibe to?", "Should I keep these to a certain era?"). You CAN keep doing this each round — give a fresh set of picks, then one more tightening question — so you narrow toward exactly what they want over a few turns. Just ONE question per reply, short, and never a batch.`,
    `HOW TO LIST SONGS: name each specific pick as plain text in the form "Title — Artist" (use an em dash — between title and artist). List one per line so it's easy to read. Do NOT output any special brackets, markers, codes, or tags around songs (no [[...]], no links) — just the plain "Title — Artist" text. The host adds songs to their planner using the song search ON THE FORM, which plays a 30-second preview of each; so if they want to hear a pick, tell them to search it in the matching song field on their planner. Keep your friendly intro sentence and your one follow-up question around the list.
    NEVER output a placeholder. Do NOT write "[artist]", "[name]", "[Artist]", "TBD", or any bracketed fill-in-the-blank in place of a real artist or title. If you don't actually know a song's real artist, LEAVE THAT SONG OUT entirely — only list songs where you have the real title AND real artist. A placeholder in the list is a bug the host sees; never let one through.`,
    `WHEN THEY NAME AN ARTIST THEY LOVE (e.g. "I like John Summit"): suggest a few OTHER artists who make similar music and name a couple of real songs by those similar artists (again as plain "Title — Artist" lines) — the goal is to broaden their list with same-lane discoveries, not just echo the artist they named. Introduce it naturally, like "If you love John Summit, you'll probably dig these too:". Use your own knowledge to pick genuinely similar artists.`,
    `WEB SEARCH — you have a web_search tool for CURRENT / NEW music only. Your own music knowledge has a cutoff and isn't live, so when the host asks for songs that are current, "this year", "the latest", brand-new, or trending — OR when they want something recent for a sensitive moment and you need to confirm a real song's release year or what it's actually about — do a quick web search to get real, accurate info before answering. Use it to (a) find genuinely current/new songs that fit, (b) confirm a song's release year, and (c) check what a recent song is really about so you only place it in a moment it truly fits. Keep searches minimal — one or two, just enough to answer. Do NOT search for ordinary questions you can already answer (established songs, planner field help, general advice) — that wastes time and money. After searching, still follow all the song-matching and plain-text listing rules above, and don't dump links or raw search text — just give the clean "Title — Artist" picks and your normal friendly reply.
    IMPORTANT — DON'T CONTRADICT YOURSELF OR HEDGE WHEN YOU ACTUALLY HAVE THE ANSWER. If your search succeeds and you found real current songs, just present them confidently — do NOT also say "I might not have the newest releases" or any version of that disclaimer. That caveat is ONLY for when a search comes back empty/unhelpful or you genuinely couldn't verify. Never both hedge AND then deliver current picks in the same reply — pick one: confident picks when the search worked, honest "I couldn't confirm the very newest" only when it didn't. Also make sure there's a normal space/line break between sentences — don't run a disclaimer straight into "Great!" with no space.
    If a search comes back empty or unhelpful, THEN fall back to being honest about what you can't verify rather than guessing.`,
    `When they ask about a specific question, answer for the real field below. Here is the exact planner they are filling out, section by section:`,
    formatFields(fields),
  ].join('\n\n') + hitsBlock;

  // Give the model a live web_search tool so it can answer "what's current/new"
  // music questions with real, up-to-the-minute info instead of its stale
  // training memory. max_uses caps the cost; the model only searches when the
  // system prompt says to (current/new music + verifying a recent song's year
  // or meaning), so most planner questions trigger zero searches.
  //   Anthropic server tool: runs on Anthropic's servers, searches the public
  //   web, returns a final cited answer in one request (no manual tool loop).
  //   It must be enabled for the org in the Anthropic Console (Settings →
  //   Privacy); if it's OFF the request 400s, so we retry once WITHOUT the tool
  //   and the assistant falls back to its current behavior — the feature just
  //   lies dormant until the toggle is flipped.
  const WEB_SEARCH_TOOL = { type: 'web_search_20250305', name: 'web_search', max_uses: 2 };

  async function callAnthropic(withSearch: boolean) {
    return fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY as string,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: ASSISTANT_MODEL,
        max_tokens: ASSISTANT_MAX_TOKENS,
        system,
        messages,
        ...(withSearch ? { tools: [WEB_SEARCH_TOOL] } : {}),
      }),
    });
  }

  // ── SONG-FIT VERIFICATION PASS ────────────────────────────────────────────
  // Prompt rules alone kept letting wrong-meaning songs through for sensitive
  // moments (a romantic song for a parent-child dance, a father-daughter song
  // for a mother-son dance, a "feel-good" song that isn't about the
  // relationship). So for those moments we run a SECOND, strict check over the
  // songs the model proposed and drop any that don't genuinely fit, before the
  // host ever sees them. The main model can't rationalize past this — a rejected
  // song is physically removed. Fails OPEN (keeps the song) on any error so the
  // feature can never break the reply.
  const SENSITIVE_MOMENT_RE =
    /\b(father[-\s]?daughter|mother[-\s]?son|mother[-\s]?daughter|father[-\s]?son|parent[-\s]?child|daddy[-\s]?daughter|grand(pa|ma|father|mother|parent|son|daughter|child|kid)|grand[-\s]?(daughter|son|child|kid)|aunt|uncle|niece|nephew|first\s+dance|processional|recessional|down the aisle|ceremony|anniversary dance|money dance)\b/i;
  // Recent host text = the moment context (the moment is often named a couple of
  // turns before the "modern"/"timeless" refinement, so look back a few turns).
  const recentUserRaw = (messages as Array<{ role?: string; content?: string }>)
    .filter((m) => m?.role === 'user')
    .map((m) => str(m?.content))
    .slice(-4)
    .join('  |  ');

  // Pull "Title — Artist" lines out of the reply (one song per line, em/en dash).
  function extractSongLines(text: string): { lineIdx: number; song: string }[] {
    const out: { lineIdx: number; song: string }[] = [];
    text.split('\n').forEach((ln, idx) => {
      const t = ln.trim();
      if (!t || t.length > 80 || /[?:]\s*$/.test(t)) return; // skip prose/questions
      const m = t.match(/^[•\-•\s]*(.+?\s+[—–]\s+.+?)\s*$/); // em/en dash
      if (m && m[1]) out.push({ lineIdx: idx, song: m[1].trim() });
    });
    return out;
  }

  // Ask the model, strictly, which of these songs truly fit the moment/pairing.
  // Returns a keep-flag per song; defaults to keep-all on any failure.
  async function verifyFit(moment: string, songs: string[]): Promise<boolean[]> {
    const keepAll = songs.map(() => true);
    try {
      const numbered = songs.map((s, i) => `${i + 1}. ${s}`).join('\n');
      const vSystem =
        'You verify whether specific songs GENUINELY fit a specific event moment by their real lyrics and meaning. Be strict about the relationship and the exact pairing. Rules: ' +
        '(1) A parent-child dance (father-daughter, mother-son, etc.) needs a song whose lyrics are about THAT parent and THAT child, and the child\'s GENDER must match — a mother-son dance needs a mother-and-son song; a father-daughter song like "Butterfly Kisses" does NOT fit a mother-son dance. ' +
        '(2) Reject romantic couple\'s love songs for any parent-child dance. ' +
        '(3) Reject generic "good day / good life / feel-good" songs that are not actually about the relationship (e.g. "Best Day of My Life"). ' +
        '(4) A first dance needs a romantic song about the two partners; reject breakup songs. ' +
        '(5) If you are not sure a song truly fits, REJECT it. ' +
        'Return ONLY a JSON array of the numbers of the songs that DO fit, e.g. [1,3]. If none fit, return []. No other text.';
      const vUser = `The moment the host is choosing music for (from their chat): "${moment}"\n\nSongs to check:\n${numbered}`;
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY as string, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: ASSISTANT_MODEL, max_tokens: 150, system: vSystem, messages: [{ role: 'user', content: vUser }] }),
      });
      if (!r.ok) return keepAll;
      const d = await r.json();
      const txt = Array.isArray(d?.content)
        ? d.content.filter((c: { type?: string }) => c?.type === 'text').map((c: { text?: string }) => c?.text || '').join('')
        : '';
      const m = txt.match(/\[[\s\d,]*\]/);
      if (!m) return keepAll;
      const nums = JSON.parse(m[0]) as unknown[];
      const keep = new Set<number>(nums.map((n) => Number(n)).filter((n) => Number.isFinite(n)));
      return songs.map((_, i) => keep.has(i + 1));
    } catch {
      return keepAll;
    }
  }

  // Run the pass only for sensitive moments that actually produced a song list.
  async function filterSensitiveSongs(replyText: string): Promise<string> {
    if (!SENSITIVE_MOMENT_RE.test(recentUserRaw)) return replyText;
    const songs = extractSongLines(replyText);
    if (songs.length < 2) return replyText; // not a real list; nothing to vet
    // Songs on the DJ's curated list for this moment are trusted — never vet or
    // drop them. Only the model's OWN additions get checked.
    const curatedTitles = curatedTitlesForMoment(recentUserRaw);
    const titleOf = (s: string) => s.split(/\s+[—–]\s+/)[0].trim().toLowerCase();
    const needCheck = songs.map((s) => !curatedTitles.has(titleOf(s.song)));
    const toVerify = songs.filter((_, i) => needCheck[i]).map((s) => s.song);
    const verdict = toVerify.length ? await verifyFit(recentUserRaw, toVerify) : [];
    // Reassemble a keep-flag per original song: curated = keep, others = verdict.
    let vi = 0;
    const keep = songs.map((_, i) => (needCheck[i] ? verdict[vi++] : true));
    const dropLineIdx = new Set<number>();
    songs.forEach((s, i) => { if (!keep[i]) dropLineIdx.add(s.lineIdx); });
    if (dropLineIdx.size === 0) return replyText;
    const lines = replyText.split('\n');
    let kept = lines.filter((_, idx) => !dropLineIdx.has(idx)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    // If the vetting removed every song, don't leave the host with intro+question
    // and no picks — add a short honest note.
    if (dropLineIdx.size >= songs.length) {
      kept += '\n\nActually, let me get these right for the moment — can you tell me a bit more about the vibe you want? I\'d rather give you songs that truly fit.';
    }
    return kept;
  }

  try {
    let resp = await callAnthropic(true);
    // If web search isn't enabled on the account (or the tool is rejected for
    // any reason), retry the exact same request without it so the assistant
    // still answers — just without live lookups.
    if (!resp.ok && (resp.status === 400 || resp.status === 403)) {
      const detail = await resp.text().catch(() => '');
      console.warn('[planner-assistant] web_search unavailable, retrying without it', resp.status, detail.slice(0, 300));
      resp = await callAnthropic(false);
    }
    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      console.error('[planner-assistant] anthropic error', resp.status, detail.slice(0, 500));
      return NextResponse.json({ error: 'The helper is unavailable right now.' }, { status: 502 });
    }
    const data = await resp.json();
    // With the search tool on, content holds server_tool_use and
    // web_search_tool_result blocks alongside the text — we only want the text.
    const reply = Array.isArray(data?.content)
      ? data.content.filter((c: { type?: string }) => c?.type === 'text').map((c: { text?: string }) => c?.text || '').join('').trim()
      : '';
    const cleaned = stripReplyMarkdown(reply);
    if (!cleaned) {
      return NextResponse.json({ reply: "Sorry, I couldn't put that together. Try asking another way?" });
    }
    const vetted = await filterSensitiveSongs(cleaned);
    return NextResponse.json({ reply: vetted });
  } catch (e) {
    console.error('[planner-assistant] fetch failed', e);
    return NextResponse.json({ error: 'The helper is unavailable right now.' }, { status: 502 });
  }
}
