import { RecentProject } from '../types/editor';

const DB_NAME = 'lumina_studio_pro_db';
const DB_VERSION = 1;
const STORE_NAME = 'recent_projects';
const FALLBACK_KEY = 'lumina_recent_projects_v1';
const MAX_RECENT_PROJECTS = 20;

function openProjectsDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

export async function loadRecentProjects(): Promise<RecentProject[]> {
  try {
    const db = await openProjectsDb();
    const items = await new Promise<RecentProject[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as RecentProject[]) || []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return items.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_RECENT_PROJECTS);
  } catch {
    try {
      const raw = localStorage.getItem(FALLBACK_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as RecentProject[];
      return parsed.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_RECENT_PROJECTS);
    } catch {
      return [];
    }
  }
}

export async function saveRecentProjectToDb(project: RecentProject): Promise<void> {
  try {
    const db = await openProjectsDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(project);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    // Trim oldest entries beyond MAX_RECENT_PROJECTS
    const all = await new Promise<RecentProject[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as RecentProject[]) || []);
      req.onerror = () => reject(req.error);
    });
    if (all.length > MAX_RECENT_PROJECTS) {
      const toDelete = all
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(MAX_RECENT_PROJECTS);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        toDelete.forEach((item) => store.delete(item.id));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
    db.close();
  } catch {
    try {
      const current = await loadRecentProjects();
      const next = [project, ...current.filter((p) => p.id !== project.id)].slice(0, 8);
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(next));
    } catch {
      // Storage quota full — ignore gracefully
    }
  }
}

export async function deleteRecentProjectFromDb(id: string): Promise<void> {
  try {
    const db = await openProjectsDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    try {
      const raw = localStorage.getItem(FALLBACK_KEY);
      if (!raw) return;
      const parsed = (JSON.parse(raw) as RecentProject[]).filter((p) => p.id !== id);
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(parsed));
    } catch {
      // Ignore
    }
  }
}

export function createCanvasThumbnail(canvas: HTMLCanvasElement | null, fallbackSrc: string): string {
  if (!canvas || canvas.width === 0 || canvas.height === 0) return fallbackSrc;
  try {
    const maxSide = 260;
    const scale = Math.min(1, maxSide / Math.max(canvas.width, canvas.height));
    const tw = Math.max(1, Math.round(canvas.width * scale));
    const th = Math.max(1, Math.round(canvas.height * scale));
    const thumb = document.createElement('canvas');
    thumb.width = tw;
    thumb.height = th;
    const ctx = thumb.getContext('2d');
    if (!ctx) return fallbackSrc;
    ctx.fillStyle = '#121215';
    ctx.fillRect(0, 0, tw, th);
    ctx.drawImage(canvas, 0, 0, tw, th);
    return thumb.toDataURL('image/jpeg', 0.82);
  } catch {
    return fallbackSrc;
  }
}
