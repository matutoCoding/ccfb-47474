// IndexedDB 持久化层 + 应用数据仓库（内存缓存 + 订阅通知）
import type { Aerator, FeedingPlan, Pond, Settings, WarningRecord } from '../core/types';
import {
  buildSeedAerators, buildSeedFeeding, buildSeedPonds, buildSeedSettings, buildSeedWarnings,
} from '../core/seed';

const DB_NAME = 'shrimp-do-sim-db';
const DB_VERSION = 1;
const SEED_KEY = 'seeded-v1';

const STORES = ['ponds', 'aerators', 'feeding', 'warnings', 'kv'] as const;
type StoreName = (typeof STORES)[number];

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('ponds')) db.createObjectStore('ponds', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('aerators')) db.createObjectStore('aerators', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('feeding')) db.createObjectStore('feeding', { keyPath: 'pondId' });
      if (!db.objectStoreNames.contains('warnings')) db.createObjectStore('warnings', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(db: IDBDatabase, store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const req = fn(s);
    t.oncomplete = () => resolve(req ? req.result as T : (undefined as T));
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

async function getAll<T>(db: IDBDatabase, store: StoreName): Promise<T[]> {
  return tx<T[]>(db, store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
}

class AppStore {
  private db: IDBDatabase | null = null;
  ponds: Pond[] = [];
  aerators: Aerator[] = [];
  feedingMap: Record<string, FeedingPlan> = {};
  warnings: WarningRecord[] = [];
  settings: Settings = buildSeedSettings();
  private listeners = new Set<() => void>();
  ready: Promise<void>;

  constructor() {
    this.ready = this.init();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  private async init(): Promise<void> {
    this.db = await openDB();
    const seeded = await tx<{ key: string; at: number } | undefined>(
      this.db, 'kv', 'readonly', (s) => s.get(SEED_KEY) as IDBRequest<{ key: string; at: number } | undefined>,
    );
    if (!seeded) {
      await this.seedAll();
    }
    const [ponds, aerators, feeding, warnings, kv] = await Promise.all([
      getAll<Pond>(this.db, 'ponds'),
      getAll<Aerator>(this.db, 'aerators'),
      getAll<FeedingPlan>(this.db, 'feeding'),
      getAll<WarningRecord>(this.db, 'warnings'),
      getAll<{ key: string; value: unknown }>(this.db, 'kv'),
    ]);
    this.ponds = ponds.sort((a, b) => a.code.localeCompare(b.code));
    this.aerators = aerators;
    this.feedingMap = {};
    for (const f of feeding) this.feedingMap[f.pondId] = f;
    this.warnings = warnings.sort((a, b) => b.time - a.time);
    const settingRow = kv.find((r) => r.key === 'app-settings');
    if (settingRow?.value) this.settings = { ...buildSeedSettings(), ...(settingRow.value as Settings) };
    this.emit();
  }

  /** 写入五个测试塘（首次启动 / 手动重置） */
  async seedAll(): Promise<void> {
    if (!this.db) this.db = await openDB();
    const ponds = buildSeedPonds();
    const aerators = buildSeedAerators();
    const feeding = buildSeedFeeding();
    const warnings = buildSeedWarnings(ponds);
    const db = this.db;
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction(['ponds', 'aerators', 'feeding', 'warnings', 'kv'], 'readwrite');
      t.objectStore('ponds').clear();
      t.objectStore('aerators').clear();
      t.objectStore('feeding').clear();
      t.objectStore('warnings').clear();
      t.objectStore('kv').clear();
      for (const p of ponds) t.objectStore('ponds').put(p);
      for (const a of aerators) t.objectStore('aerators').put(a);
      for (const f of feeding) t.objectStore('feeding').put(f);
      for (const w of warnings) t.objectStore('warnings').put(w);
      t.objectStore('kv').put({ key: 'app-settings', value: buildSeedSettings() });
      t.objectStore('kv').put({ key: SEED_KEY, at: Date.now() });
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
    this.ponds = ponds.sort((a, b) => a.code.localeCompare(b.code));
    this.aerators = aerators;
    this.feedingMap = Object.fromEntries(feeding.map((f) => [f.pondId, f]));
    this.warnings = warnings.sort((a, b) => b.time - a.time);
    this.settings = buildSeedSettings();
    this.emit();
  }

  // ---- 塘口 ----
  async upsertPond(p: Pond): Promise<void> {
    await tx(this.db!, 'ponds', 'readwrite', (s) => s.put(p));
    const i = this.ponds.findIndex((x) => x.id === p.id);
    if (i >= 0) this.ponds[i] = p; else this.ponds.push(p);
    this.ponds.sort((a, b) => a.code.localeCompare(b.code));
    this.emit();
  }

  async deletePond(id: string): Promise<void> {
    const related = this.aerators.filter((a) => a.pondId === id);
    await new Promise<void>((resolve, reject) => {
      const t = this.db!.transaction(['ponds', 'aerators', 'feeding'], 'readwrite');
      t.objectStore('ponds').delete(id);
      t.objectStore('feeding').delete(id);
      for (const a of related) t.objectStore('aerators').delete(a.id);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
    this.ponds = this.ponds.filter((p) => p.id !== id);
    this.aerators = this.aerators.filter((a) => a.pondId !== id);
    delete this.feedingMap[id];
    this.emit();
  }

  // ---- 设备 ----
  async upsertAerator(a: Aerator): Promise<void> {
    await tx(this.db!, 'aerators', 'readwrite', (s) => s.put(a));
    const i = this.aerators.findIndex((x) => x.id === a.id);
    if (i >= 0) this.aerators[i] = a; else this.aerators.push(a);
    this.emit();
  }

  async deleteAerator(id: string): Promise<void> {
    await tx(this.db!, 'aerators', 'readwrite', (s) => s.delete(id));
    this.aerators = this.aerators.filter((a) => a.id !== id);
    this.emit();
  }

  aeratorsOf(pondId: string): Aerator[] {
    return this.aerators.filter((a) => a.pondId === pondId);
  }

  // ---- 投喂 ----
  async saveFeeding(f: FeedingPlan): Promise<void> {
    await tx(this.db!, 'feeding', 'readwrite', (s) => s.put(f));
    this.feedingMap[f.pondId] = f;
    this.emit();
  }

  // ---- 设置 ----
  async saveSettings(s: Settings): Promise<void> {
    this.settings = s;
    await tx(this.db!, 'kv', 'readwrite', (st) => st.put({ key: 'app-settings', value: s }));
    this.emit();
  }

  // ---- 预警 ----
  async addWarning(w: WarningRecord): Promise<void> {
    await tx(this.db!, 'warnings', 'readwrite', (s) => s.put(w));
    this.warnings.unshift(w);
    this.warnings.sort((a, b) => b.time - a.time);
    this.emit();
  }

  async addWarnings(ws: WarningRecord[]): Promise<void> {
    if (ws.length === 0) return;
    await new Promise<void>((resolve, reject) => {
      const t = this.db!.transaction('warnings', 'readwrite');
      const s = t.objectStore('warnings');
      for (const w of ws) s.put(w);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
    this.warnings = [...ws, ...this.warnings].sort((a, b) => b.time - a.time);
    this.emit();
  }

  async deleteWarning(id: string): Promise<void> {
    await tx(this.db!, 'warnings', 'readwrite', (s) => s.delete(id));
    this.warnings = this.warnings.filter((w) => w.id !== id);
    this.emit();
  }

  async clearWarnings(): Promise<void> {
    await tx(this.db!, 'warnings', 'readwrite', (s) => s.clear());
    this.warnings = [];
    this.emit();
  }

  async ackWarning(id: string): Promise<void> {
    const w = this.warnings.find((x) => x.id === id);
    if (!w) return;
    w.acknowledged = true;
    await tx(this.db!, 'warnings', 'readwrite', (s) => s.put(w));
    this.emit();
  }

  /** 供仿真页把本次运行的事件落库（去重由调用方控制 id） */
  nextWarningId(): string {
    return `warn-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
  }
}

export const store = new AppStore();
