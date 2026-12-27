// Pure queue logic: no I/O, so it is easy to test and shared with the browser.

export const DEFAULT_SERVICE_SECONDS = 300;
export const HOLD_PLACES = 3;
const ROLLING_WINDOW = 20;
const DAY_MS = 86_400_000;

// ---------- time ----------

/** Calendar day (YYYY-MM-DD) in the venue's own time zone, so token numbers reset at local midnight. */
export function dayKey(date, timeZone = 'Asia/Kolkata') {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

export function hourOf(date, timeZone = 'Asia/Kolkata') {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(date));
}

/** 0 = Monday ... 6 = Sunday, in the venue's time zone. */
export function weekdayOf(date, timeZone = 'Asia/Kolkata') {
  const name = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short' }).format(date);
  return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(name);
}

// ---------- tokens ----------

/** "C" + 7 -> "C007". Prefixes keep lines apart on one board: C for consultation, L for lab... */
export function formatToken(prefix, number) {
  return `${prefix ?? ''}${String(number).padStart(3, '0')}`;
}

export const labelOf = (t) => formatToken(t.prefix, t.number);

// ---------- estimates ----------

/** Mean of the most recent service durations (seconds), or the fallback when there is no history yet. */
export function rollingAverage(durations, fallback = DEFAULT_SERVICE_SECONDS) {
  const recent = durations.filter((d) => Number.isFinite(d) && d > 0).slice(-ROLLING_WINDOW);
  if (recent.length === 0) return fallback;
  return Math.round(recent.reduce((a, b) => a + b, 0) / recent.length);
}

/**
 * Expected seconds until a person with `ahead` people in front of them is called.
 * Open counters work through the line in parallel, and the counter you will reach is,
 * on average, half way through its current visit. Null when no counter is open for the line.
 */
export function estimateWaitSeconds({ ahead, openCounters, avgServiceSeconds }) {
  if (openCounters <= 0) return null;
  return Math.max(0, Math.round((ahead / openCounters + 0.5) * avgServiceSeconds));
}

/** Rounds seconds to a friendly label: "under a minute", "about 4 min", "about 1 h 10 min". */
export function humanWait(seconds) {
  if (seconds == null) return 'paused';
  if (seconds < 60) return 'under a minute';
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `about ${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `about ${h} h ${m} min` : `about ${h} h`;
}

// ---------- ordering ----------

/**
 * Waiting tickets in the order they will be called: priority patients first (seniors,
 * pregnancy, emergencies), then by the time they joined this line.
 */
export function orderWaiting(tickets) {
  return tickets
    .filter((t) => t.status === 'waiting')
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.queued_at - b.queued_at || a.number - b.number);
}

/** The ticket a counter should call next, given the lines (service ids) it serves. */
export function pickNext(tickets, serviceIds) {
  const allowed = new Set(serviceIds);
  return orderWaiting(tickets.filter((t) => allowed.has(t.service_id)))[0] ?? null;
}

/**
 * Where someone goes when staff say "not here yet": back behind the next HOLD_PLACES people
 * of the same priority, so a quick trip to the washroom does not cost the whole wait.
 * Returns the new queued_at time.
 */
export function holdQueuedAt(waitingInLine, ticket, now, places = HOLD_PLACES) {
  const peers = orderWaiting(waitingInLine.filter((t) => t.id !== ticket.id && (t.priority ?? 0) === (ticket.priority ?? 0)));
  if (peers.length === 0) return now;
  const anchor = peers[Math.min(places, peers.length) - 1];
  return anchor.queued_at + 1;
}

// ---------- statistics ----------

const mean = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const waitOf = (t) => (t.called_at ? (t.called_at - t.queued_at) / 1000 : null);
const visitOf = (t) => (t.status === 'done' && t.called_at && t.done_at ? (t.done_at - t.called_at) / 1000 : null);

/** Today's numbers for the counter screen. Times are epoch milliseconds. */
export function computeStats(tickets, { timeZone = 'Asia/Kolkata', now = Date.now() } = {}) {
  const today = dayKey(new Date(now), timeZone);
  const todays = tickets.filter((t) => t.day_key === today);
  const served = todays.filter((t) => t.status === 'done');
  const noShows = todays.filter((t) => t.status === 'no_show');
  const waits = todays.map(waitOf).filter((w) => w != null);
  const visits = served.map(visitOf).filter((v) => v != null);
  const ratings = todays.map((t) => t.rating).filter(Boolean);

  const arrivalsByHour = Array.from({ length: 24 }, () => 0);
  for (const t of todays) arrivalsByHour[hourOf(new Date(t.created_at), timeZone)] += 1;

  const finished = served.length + noShows.length;
  return {
    day: today,
    joined: todays.length,
    waiting: todays.filter((t) => t.status === 'waiting').length,
    served: served.length,
    noShows: noShows.length,
    noShowRate: finished ? noShows.length / finished : 0,
    avgWaitSeconds: mean(waits),
    avgServiceSeconds: mean(visits),
    longestWaitSeconds: waits.length ? Math.round(Math.max(...waits)) : null,
    rating: ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : null,
    ratings: ratings.length,
    arrivalsByHour,
  };
}

export const WAIT_BUCKETS = [
  { label: 'Under 5 min', max: 5 },
  { label: '5 to 10', max: 10 },
  { label: '10 to 20', max: 20 },
  { label: '20 to 30', max: 30 },
  { label: '30 to 45', max: 45 },
  { label: '45 to 60', max: 60 },
  { label: 'Over an hour', max: Infinity },
];

/** Percentile of a numeric list (nearest-rank). */
export function percentile(xs, p) {
  if (!xs.length) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

/**
 * History for the analytics screen: one row per day, a weekday-by-hour heat map, the spread of
 * waits, and how each counter and line performed. `tickets` should already be limited to the range.
 */
export function computeAnalytics(tickets, { days = 30, timeZone = 'Asia/Kolkata', now = Date.now(), services = [], counters = [] } = {}) {
  const dayList = [];
  for (let i = days - 1; i >= 0; i--) dayList.push(dayKey(new Date(now - i * DAY_MS), timeZone));
  const inRange = new Set(dayList);
  const rows = tickets.filter((t) => inRange.has(t.day_key));

  const daily = dayList.map((day) => {
    const ts = rows.filter((t) => t.day_key === day);
    return {
      day,
      joined: ts.length,
      served: ts.filter((t) => t.status === 'done').length,
      noShows: ts.filter((t) => t.status === 'no_show').length,
      avgWaitSeconds: mean(ts.map(waitOf).filter((w) => w != null)),
    };
  });

  const heatmap = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  for (const t of rows) {
    const d = new Date(t.created_at);
    heatmap[weekdayOf(d, timeZone)][hourOf(d, timeZone)] += 1;
  }

  const waits = rows.map(waitOf).filter((w) => w != null);
  const waitHistogram = WAIT_BUCKETS.map((b) => ({ label: b.label, count: 0 }));
  for (const w of waits) {
    const i = WAIT_BUCKETS.findIndex((b) => w / 60 < b.max);
    waitHistogram[i].count += 1;
  }

  const byCounter = counters.map((c) => {
    const ts = rows.filter((t) => t.counter_id === c.id);
    return {
      id: c.id,
      name: c.name,
      served: ts.filter((t) => t.status === 'done').length,
      noShows: ts.filter((t) => t.status === 'no_show').length,
      avgServiceSeconds: mean(ts.map(visitOf).filter((v) => v != null)),
    };
  });

  const byService = services.map((s, i) => {
    const ts = rows.filter((t) => t.service_id === s.id);
    const w = ts.map(waitOf).filter((x) => x != null);
    return {
      id: s.id,
      name: s.name,
      prefix: s.prefix,
      tone: i % 8,
      joined: ts.length,
      avgWaitSeconds: mean(w),
      p90WaitSeconds: w.length ? Math.round(percentile(w, 90)) : null,
    };
  });

  const rated = rows.filter((t) => t.rating);
  const ratingCounts = [1, 2, 3, 4, 5].map((r) => rated.filter((t) => t.rating === r).length);
  const served = rows.filter((t) => t.status === 'done').length;
  const noShows = rows.filter((t) => t.status === 'no_show').length;
  const sources = { phone: 0, desk: 0, kiosk: 0 };
  for (const t of rows) if (t.source in sources && !t.transferred_from) sources[t.source] += 1;

  return {
    days,
    totals: {
      joined: rows.length,
      served,
      noShowRate: served + noShows ? noShows / (served + noShows) : 0,
      avgWaitSeconds: mean(waits),
      p90WaitSeconds: waits.length ? Math.round(percentile(waits, 90)) : null,
      priority: rows.filter((t) => t.priority).length,
      transfers: rows.filter((t) => t.transferred_from).length,
      rating: rated.length ? Math.round((rated.reduce((a, t) => a + t.rating, 0) / rated.length) * 10) / 10 : null,
      ratings: rated.length,
    },
    daily,
    heatmap,
    waitHistogram,
    byCounter,
    byService,
    ratingCounts,
    sources,
  };
}

// ---------- views ----------

/**
 * What anyone may see: lines, counters and token labels, never names.
 * `tickets` are today's tickets joined with their service prefix.
 */
export function publicSnapshot({ venue, services, counters, tickets, historyByService = {} }) {
  const active = services.filter((s) => s.active);
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const toneOf = new Map(services.map((s, i) => [s.id, i % 8])); // the line's colour, stable when a line is switched off
  const lines = active.map((s) => {
    const waiting = orderWaiting(tickets.filter((t) => t.service_id === s.id));
    const openCounters = counters.filter((c) => c.status === 'open' && c.serviceIds.includes(s.id)).length;
    const avgServiceSeconds = rollingAverage(historyByService[s.id] ?? [], venue.default_service_seconds ?? DEFAULT_SERVICE_SECONDS);
    return {
      id: s.id,
      name: s.name,
      prefix: s.prefix,
      tone: toneOf.get(s.id),
      waiting: waiting.map(labelOf),
      priority: waiting.filter((t) => t.priority).map(labelOf),
      openCounters,
      avgServiceSeconds,
      nextWaitSeconds: estimateWaitSeconds({ ahead: waiting.length, openCounters, avgServiceSeconds }),
    };
  });
  return {
    venue: {
      slug: venue.slug,
      name: venue.name,
      timeZone: venue.time_zone,
      intakeOpen: Boolean(venue.intake_open),
      notice: venue.notice ?? null,
      announceLang: venue.announce_lang ?? 'en',
    },
    services: lines,
    counters: counters.map((c) => {
      const current = c.current_ticket_id ? byId.get(c.current_ticket_id) : null;
      return {
        id: c.id,
        name: c.name,
        status: c.status,
        serviceIds: c.serviceIds,
        nowServing: current ? labelOf(current) : null,
        calledAt: current?.called_at ?? null,
      };
    }),
    waitingTotal: lines.reduce((n, l) => n + l.waiting.length, 0),
    updatedAt: Date.now(),
  };
}

/** Position and estimate for one ticket, from the public snapshot. */
export function positionIn(snapshot, serviceId, label) {
  const line = snapshot.services.find((s) => s.id === serviceId);
  if (!line) return { ahead: 0, waitSeconds: null, line: null };
  const idx = line.waiting.indexOf(label);
  const ahead = idx < 0 ? 0 : idx;
  return {
    ahead,
    waitSeconds: estimateWaitSeconds({ ahead, openCounters: line.openCounters, avgServiceSeconds: line.avgServiceSeconds }),
    line,
  };
}

/** The view of one ticket that its holder sees. */
export function ticketView(ticket, snapshot) {
  const label = labelOf(ticket);
  const { ahead, waitSeconds, line } = positionIn(snapshot, ticket.service_id, label);
  const counter = ticket.counter_id ? snapshot.counters.find((c) => c.id === ticket.counter_id) : null;
  return {
    id: ticket.id,
    token: label,
    name: ticket.name ?? null,
    status: ticket.status,
    serviceId: ticket.service_id,
    service: line?.name ?? ticket.service_name ?? null,
    tone: line?.tone ?? 0,
    priority: Boolean(ticket.priority),
    lang: ticket.lang ?? 'en',
    ahead: ticket.status === 'waiting' ? ahead : 0,
    waitSeconds: ticket.status === 'waiting' ? waitSeconds : 0,
    counter: counter ? counter.name : null,
    held: (ticket.holds ?? 0) > 0,
    transferredTo: ticket.transferred_to ?? null,
    rating: ticket.rating ?? null,
    joinedAt: ticket.created_at,
    calledAt: ticket.called_at ?? null,
  };
}
