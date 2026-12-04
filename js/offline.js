// Offline support: download every neural audio clip into IndexedDB (js/clipdb.js), which the service worker reads from.
import { AUDIO } from '../data/audio-index.js';
import './clipdb.js'; // defines self.clipDB (shared with the service worker)
const OLD_CACHE = 'suomit-audio';
const clipDB = () => self.clipDB;
const pathOf = h => new URL(`audio/${h.slice(0, 2)}/${h}.mp3`, location.href).pathname;
export const offlineSupported = () => 'indexedDB' in window && 'serviceWorker' in navigator;
export const totalClips = () => AUDIO.size;
export async function cachedClips() {
  try { return await clipDB().count(); } catch { return 0; }
}
let running = null;
const listeners = new Set();
/** Is "Download everything" running right now? (app.js then waits with switching to a new version) */
export const downloading = () => !!running;
/** Download all missing clips. onProgress(done, total); a screen opened later can listen in too. Returns {done, failed}. */
export function downloadAllAudio(onProgress) {
  if (onProgress) listeners.add(onProgress);
  if (running) return running;
  const tell = (d, t) => listeners.forEach(f => { try { f(d, t); } catch { } });
  running = (async () => {
    let lock = null;
    try {
      // keep the screen on while downloading: a locked iPhone stops the downloads
      try { lock = await navigator.wakeLock?.request('screen'); } catch { }
      // the app files too, in case the browser dropped them (the service worker saves them again)
      try { navigator.serviceWorker?.controller?.postMessage('precache'); } catch { }
      await migrateAudioCache();
      const have = new Set(await clipDB().keys().catch(() => []));
      const todo = [...AUDIO].map(pathOf).filter(p => !have.has(p));
      const total = AUDIO.size; let done = total - todo.length, failed = 0, i = 0;
      tell(done, total);
      const worker = async () => {
        let batch = [];
        const flush = async () => { if (batch.length) { const b = batch; batch = []; await clipDB().putAll(b).catch(() => { failed += b.length; }); } };
        while (i < todo.length) {
          const p = todo[i++];
          // '?dl': the service worker lets this go straight to the network (it would otherwise store every clip a
          // second time, one by one, which made the download ten times slower); the key stays the plain path
          try { const r = await fetch(p + '?dl'); if (r.status === 200) batch.push([p, await r.blob()]); else failed++; } catch { failed++; }
          if (batch.length >= 20) await flush();
          done++; if (done % 25 === 0 || done === total) tell(done, total);
        }
        await flush();
      };
      await Promise.all(Array.from({ length: 12 }, worker));
      tell(done, total);
      return { done, failed };
    } finally {
      try { await lock?.release(); } catch { }
      running = null; listeners.clear();
    }
  })();
  return running;
}
export async function clearAudio() { try { await clipDB().clear(); } catch { } if ('caches' in window) await caches.delete(OLD_CACHE); }

let migrating = null;
/** Older versions kept clips in Cache Storage, which made every cold start on iPhone slow. The service worker deletes
 *  that cache when it activates; this does the same from the page in case it is still there. */
export function migrateAudioCache() {
  return migrating ||= ('caches' in window ? caches.delete(OLD_CACHE) : Promise.resolve(false)).catch(() => false);
}

/** Is the app itself (every file of this version) saved for offline use? The service worker saves all of it at once
 *  when it installs; wait=true waits for that to finish (first visit / just after an update). */
export async function appReady(wait = false) {
  if (!('serviceWorker' in navigator)) return false;
  try {
    if (wait) await Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(r, 15000))]);
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg?.active) return false;
    const names = await caches.keys();
    return names.some(n => /^suomit-v\d+$/.test(n)) && !!navigator.serviceWorker.controller;
  } catch { return false; }
}
