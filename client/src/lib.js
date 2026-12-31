import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { LANGS, isLang, spokenToken as sayToken, t } from '../../server/i18n.js';

let socket;
export function getSocket() {
  socket ??= io({ transports: ['websocket', 'polling'], tryAllTransports: true });
  return socket;
}

export async function api(method, path, { body, key, admin } = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json', ...(key ? { 'x-staff-key': key } : {}), ...(admin ? { 'x-admin-key': admin } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
  return data;
}

/** Connection state of the shared socket: 'live' or 'reconnecting'. */
export function useConnection() {
  const s = getSocket();
  const [live, setLive] = useState(s.connected);
  useEffect(() => {
    const on = () => setLive(true);
    const off = () => setLive(false);
    s.on('connect', on);
    s.on('disconnect', off);
    return () => {
      s.off('connect', on);
      s.off('disconnect', off);
    };
  }, [s]);
  return live ? 'live' : 'reconnecting';
}

/** Subscribes to a venue's public snapshot; re-subscribes after every reconnect. */
export function useVenue(slug, { onAnnounce } = {}) {
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState(null);
  const announceRef = useRef(onAnnounce);
  announceRef.current = onAnnounce;

  useEffect(() => {
    const s = getSocket();
    const watch = () =>
      s.emit('watch', { slug }, (res) => {
        if (res?.error) setError(res.error);
        else setSnapshot(res.snapshot);
      });
    const onSnap = (snap) => snap.venue.slug === slug && setSnapshot(snap);
    const onAnnounce = (a) => announceRef.current?.(a);
    s.on('connect', watch);
    s.on('snapshot', onSnap);
    s.on('announce', onAnnounce);
    if (s.connected) watch();
    // Plain HTTP as a backup: load the snapshot straight away, and keep it fresh
    // while the live connection is down, so a screen never sits empty.
    let stopped = false;
    const load = () => {
      if (stopped || s.connected) return;
      api('GET', `/api/venues/${slug}`)
        .then((snap) => !stopped && !s.connected && setSnapshot(snap))
        .catch(() => {});
    };
    api('GET', `/api/venues/${slug}`)
      .then((snap) => !stopped && setSnapshot((cur) => cur ?? snap))
      .catch(() => {});
    const poll = setInterval(load, 10000);
    return () => {
      stopped = true;
      clearInterval(poll);
      s.off('connect', watch);
      s.off('snapshot', onSnap);
      s.off('announce', onAnnounce);
    };
  }, [slug]);

  return { snapshot, error };
}

/** A clock that ticks every `ms`, for "waited 4:12" style labels. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function mmss(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
}

// ---------- sound ----------
let ctx;
export function unlockAudio() {
  ctx ??= new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

/** The two-tone "ding-dong" that token boards play. */
export function chime() {
  if (!ctx) return;
  const t0 = ctx.currentTime;
  [
    [659.25, 0],
    [523.25, 0.42],
  ].forEach(([freq, at]) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0 + at);
    gain.gain.exponentialRampToValueAtTime(0.35, t0 + at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 1.1);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0 + at);
    osc.stop(t0 + at + 1.2);
  });
}

/** Reads a call out loud in the clinic's announcement language, if the device has that voice. */
export function speak(text, lang = 'en') {
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 0.9;
  u.lang = LANGS.find((l) => l.code === lang)?.speech ?? 'en-IN';
  const voice = window.speechSynthesis.getVoices().find((v) => v.lang === u.lang);
  if (voice) u.voice = voice;
  window.speechSynthesis.speak(u);
}

/** "Token C, zero zero seven, please go to Room 1." in the given language. */
export const announcement = (token, counter, lang = 'en') => t(lang).announce(sayToken(token, lang), counter);

// ---------- local memory of my tickets ----------
const KEY = 'nextup:tickets';
export const myTickets = {
  all: () => JSON.parse(localStorage.getItem(KEY) ?? '{}'),
  get: (slug) => myTickets.all()[slug],
  set(slug, id) {
    localStorage.setItem(KEY, JSON.stringify({ ...myTickets.all(), [slug]: id }));
  },
  clear(slug) {
    const all = myTickets.all();
    delete all[slug];
    localStorage.setItem(KEY, JSON.stringify(all));
  },
};

export const staffKeys = {
  get: (slug) => localStorage.getItem(`nextup:staff:${slug}`),
  set: (slug, key) => localStorage.setItem(`nextup:staff:${slug}`, key),
  clear: (slug) => localStorage.removeItem(`nextup:staff:${slug}`),
};

export const adminKeys = {
  get: (slug) => localStorage.getItem(`nextup:admin:${slug}`),
  set: (slug, key) => localStorage.setItem(`nextup:admin:${slug}`, key),
  clear: (slug) => localStorage.removeItem(`nextup:admin:${slug}`),
};

// ---------- language ----------
const LANG_KEY = 'nextup:lang';
function initialLang() {
  const saved = localStorage.getItem(LANG_KEY);
  if (isLang(saved)) return saved;
  const browser = (navigator.language ?? 'en').slice(0, 2);
  return isLang(browser) ? browser : 'en';
}

/** The patient's language, remembered on this phone. Returns [code, words, setCode]. */
export function useLang(fixed) {
  const [lang, setLang] = useState(() => (isLang(fixed) ? fixed : initialLang()));
  useEffect(() => {
    if (isLang(fixed)) setLang(fixed);
  }, [fixed]);
  const choose = (code) => {
    localStorage.setItem(LANG_KEY, code);
    setLang(code);
  };
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  return [lang, t(lang), choose];
}

// ---------- phone alerts (Web Push) ----------
const b64ToBytes = (b64) => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export function registerServiceWorker() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}

/**
 * Asks for notification permission and links this phone to the ticket, so the server can
 * buzz it even after the browser is closed. Returns the permission state.
 */
export async function enablePush(ticketId) {
  if (!pushSupported()) return 'unsupported';
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission;
  try {
    const reg = await navigator.serviceWorker.ready;
    const { publicKey } = await api('GET', '/api/push/public-key');
    const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) }));
    await api('POST', `/api/tickets/${ticketId}/push`, { body: { subscription: sub.toJSON() } });
  } catch {
    // Push can fail (private mode, old browsers); the open page still rings.
  }
  return permission;
}
