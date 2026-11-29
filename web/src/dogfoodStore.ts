/**
 * Persistent Dogfood Bookmarks store and bidirectional, bounds-clamped URL hash codec.
 *
 * Pure TypeScript, zero DOM/WASM dependencies (browser storage is injectable).
 */

import { type StorageLike } from "./fieldGuide";
import {
  UNIVERSE_PRESETS,
  type CropMode,
  type UniversePresetId,
} from "./ontology";

export type { StorageLike };

export const BOOKMARKS_STORAGE_KEY = "phase-lock-universes:bookmarks:v1";
export const BOOKMARK_ITEM_PREFIX = "phase-lock-universes:bookmark:v1:";

/**
 * Exact simulation parameter & viewport bounds matching UI sliders and wheel zoom cap:
 * - Pull Strength slider: `[0, 3.2]`
 * - Pulse Tilt slider: `[-0.45, 0.45]`
 * - Zoom cap `2000x`: `minSpan = 1 / 2000 = 0.0005`
 * - Reference comparison split slider: `[0.05, 0.95]`
 */
export const SIM_STATE_BOUNDS = {
  kMin: 0,
  kMax: 3.2,
  a2Min: -0.45,
  a2Max: 0.45,
  omegaMin: 0,
  omegaMax: 1.0,
  thetaMin: 0,
  thetaMax: 1.0,
  minSpan: 0.0005,
  compareSplitMin: 0.05,
  compareSplitMax: 0.95,
} as const;

export type SimUniverseId = UniversePresetId | "custom";

export interface SimUrlState {
  universeId: SimUniverseId;
  k: number;
  a2: number;
  omMin: number;
  omMax: number;
  thMin: number;
  thMax: number;
  probeOmega: number;
  cropMode?: CropMode;
  mathLens?: boolean;
  compareSplit?: number | null;
  paused?: boolean;
  pinLocked?: boolean;
}

export interface DogfoodBookmark {
  id: string;
  createdAt: string;
  title: string;
  note: string;
  conceptualSummary: string;
  state: SimUrlState;
}

export interface AddBookmarkInput {
  title: string;
  note?: string;
  conceptualSummary: string;
  state: SimUrlState;
  id?: string;
  createdAt?: string;
}

export interface BookmarksExportPayload {
  schema: typeof BOOKMARKS_STORAGE_KEY;
  exportedAt: string;
  count: number;
  bookmarks: DogfoodBookmark[];
}

const VALID_UNIVERSE_IDS = new Set<string>([
  ...UNIVERSE_PRESETS.map((p) => p.id),
  "custom",
]);

const VALID_CROP_MODES = new Set<string>(["reference", "full"]);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundClean(value: number, digits = 6): number {
  const rounded = Number(value.toFixed(digits));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function parseFiniteParam(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function parseBooleanParam(raw: string | null): boolean | null {
  if (raw === null) return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "1" || normalized === "true") return true;
  if (normalized === "0" || normalized === "false") return false;
  return null;
}

function normalizePair(
  rawMin: number,
  rawMax: number,
  boundMin: number,
  boundMax: number,
  minSpan: number,
): [number, number] {
  let lo = clamp(rawMin, boundMin, boundMax);
  let hi = clamp(rawMax, boundMin, boundMax);
  if (lo > hi) {
    const tmp = lo;
    lo = hi;
    hi = tmp;
  }
  if (hi - lo < minSpan) {
    const center = clamp((lo + hi) * 0.5, boundMin, boundMax);
    lo = clamp(center - minSpan * 0.5, boundMin, boundMax - minSpan);
    hi = clamp(lo + minSpan, boundMin + minSpan, boundMax);
  }
  return [roundClean(lo), roundClean(hi)];
}

/**
 * Clamps and validates a complete `SimUrlState` into safe physical and viewport bounds.
 */
export function sanitizeSimUrlState(state: SimUrlState): SimUrlState {
  const universeId: SimUniverseId = VALID_UNIVERSE_IDS.has(state.universeId)
    ? state.universeId
    : "custom";

  const k = roundClean(
    clamp(
      Number.isFinite(state.k) ? state.k : 1.3,
      SIM_STATE_BOUNDS.kMin,
      SIM_STATE_BOUNDS.kMax,
    ),
  );
  const a2 = roundClean(
    clamp(
      Number.isFinite(state.a2) ? state.a2 : 0,
      SIM_STATE_BOUNDS.a2Min,
      SIM_STATE_BOUNDS.a2Max,
    ),
  );
  const [omMin, omMax] = normalizePair(
    Number.isFinite(state.omMin) ? state.omMin : 0,
    Number.isFinite(state.omMax) ? state.omMax : 1,
    SIM_STATE_BOUNDS.omegaMin,
    SIM_STATE_BOUNDS.omegaMax,
    SIM_STATE_BOUNDS.minSpan,
  );
  const [thMin, thMax] = normalizePair(
    Number.isFinite(state.thMin) ? state.thMin : 0,
    Number.isFinite(state.thMax) ? state.thMax : 1,
    SIM_STATE_BOUNDS.thetaMin,
    SIM_STATE_BOUNDS.thetaMax,
    SIM_STATE_BOUNDS.minSpan,
  );
  const probeOmega = roundClean(
    clamp(
      Number.isFinite(state.probeOmega) ? state.probeOmega : 0.5,
      SIM_STATE_BOUNDS.omegaMin,
      SIM_STATE_BOUNDS.omegaMax,
    ),
  );

  const sanitized: SimUrlState = {
    universeId,
    k,
    a2,
    omMin,
    omMax,
    thMin,
    thMax,
    probeOmega,
  };

  if (state.cropMode && VALID_CROP_MODES.has(state.cropMode)) {
    sanitized.cropMode = state.cropMode;
  }
  if (typeof state.mathLens === "boolean") {
    sanitized.mathLens = state.mathLens;
  }
  if (state.compareSplit === null) {
    sanitized.compareSplit = null;
  } else if (
    typeof state.compareSplit === "number" &&
    Number.isFinite(state.compareSplit)
  ) {
    sanitized.compareSplit = roundClean(
      clamp(
        state.compareSplit,
        SIM_STATE_BOUNDS.compareSplitMin,
        SIM_STATE_BOUNDS.compareSplitMax,
      ),
      4,
    );
  }
  if (typeof state.paused === "boolean") {
    sanitized.paused = state.paused;
  }
  if (typeof state.pinLocked === "boolean") {
    sanitized.pinLocked = state.pinLocked;
  }

  return sanitized;
}

/**
 * Encodes simulation state into a shareable, bounds-clamped URL hash (`#u=...`).
 */
export function encodeStateHash(state: SimUrlState): string {
  const clean = sanitizeSimUrlState(state);
  const params = new URLSearchParams();
  params.set("u", clean.universeId);
  params.set("k", String(clean.k));
  params.set("a2", String(clean.a2));
  params.set("om0", String(clean.omMin));
  params.set("om1", String(clean.omMax));
  params.set("th0", String(clean.thMin));
  params.set("th1", String(clean.thMax));
  params.set("p", String(clean.probeOmega));
  if (clean.cropMode) {
    params.set("crop", clean.cropMode);
  }
  if (typeof clean.mathLens === "boolean") {
    params.set("math", clean.mathLens ? "1" : "0");
  }
  if (typeof clean.compareSplit === "number") {
    params.set("cmp", String(clean.compareSplit));
  }
  if (typeof clean.paused === "boolean") {
    params.set("pause", clean.paused ? "1" : "0");
  }
  if (typeof clean.pinLocked === "boolean") {
    params.set("pin", clean.pinLocked ? "1" : "0");
  }
  return `#${params.toString()}`;
}

/**
 * Decodes and strictly validates/clamps a URL hash string into `Partial<SimUrlState>`.
 * Returns `null` when empty or when no valid recognized parameters exist; never throws.
 */
export function decodeStateHash(hash: string): Partial<SimUrlState> | null {
  if (typeof hash !== "string") return null;
  const stripped = hash.trim().replace(/^#/, "").replace(/^\?/, "");
  if (stripped === "" || !stripped.includes("=")) return null;

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(stripped);
  } catch {
    return null;
  }

  const out: Partial<SimUrlState> = {};
  let foundAny = false;

  const rawUniverse = params.get("u") ?? params.get("universeId");
  if (rawUniverse && VALID_UNIVERSE_IDS.has(rawUniverse)) {
    out.universeId = rawUniverse as SimUniverseId;
    foundAny = true;
  }

  const rawK = parseFiniteParam(params.get("k"));
  if (rawK !== null) {
    out.k = roundClean(clamp(rawK, SIM_STATE_BOUNDS.kMin, SIM_STATE_BOUNDS.kMax));
    foundAny = true;
  }

  const rawA2 = parseFiniteParam(params.get("a2"));
  if (rawA2 !== null) {
    out.a2 = roundClean(
      clamp(rawA2, SIM_STATE_BOUNDS.a2Min, SIM_STATE_BOUNDS.a2Max),
    );
    foundAny = true;
  }

  const rawOmMin = parseFiniteParam(params.get("om0") ?? params.get("omMin"));
  const rawOmMax = parseFiniteParam(params.get("om1") ?? params.get("omMax"));
  if (rawOmMin !== null && rawOmMax !== null) {
    const [omMin, omMax] = normalizePair(
      rawOmMin,
      rawOmMax,
      SIM_STATE_BOUNDS.omegaMin,
      SIM_STATE_BOUNDS.omegaMax,
      SIM_STATE_BOUNDS.minSpan,
    );
    out.omMin = omMin;
    out.omMax = omMax;
    foundAny = true;
  } else if (rawOmMin !== null) {
    out.omMin = roundClean(
      clamp(
        rawOmMin,
        SIM_STATE_BOUNDS.omegaMin,
        SIM_STATE_BOUNDS.omegaMax - SIM_STATE_BOUNDS.minSpan,
      ),
    );
    foundAny = true;
  } else if (rawOmMax !== null) {
    out.omMax = roundClean(
      clamp(
        rawOmMax,
        SIM_STATE_BOUNDS.omegaMin + SIM_STATE_BOUNDS.minSpan,
        SIM_STATE_BOUNDS.omegaMax,
      ),
    );
    foundAny = true;
  }

  const rawThMin = parseFiniteParam(params.get("th0") ?? params.get("thMin"));
  const rawThMax = parseFiniteParam(params.get("th1") ?? params.get("thMax"));
  if (rawThMin !== null && rawThMax !== null) {
    const [thMin, thMax] = normalizePair(
      rawThMin,
      rawThMax,
      SIM_STATE_BOUNDS.thetaMin,
      SIM_STATE_BOUNDS.thetaMax,
      SIM_STATE_BOUNDS.minSpan,
    );
    out.thMin = thMin;
    out.thMax = thMax;
    foundAny = true;
  } else if (rawThMin !== null) {
    out.thMin = roundClean(
      clamp(
        rawThMin,
        SIM_STATE_BOUNDS.thetaMin,
        SIM_STATE_BOUNDS.thetaMax - SIM_STATE_BOUNDS.minSpan,
      ),
    );
    foundAny = true;
  } else if (rawThMax !== null) {
    out.thMax = roundClean(
      clamp(
        rawThMax,
        SIM_STATE_BOUNDS.thetaMin + SIM_STATE_BOUNDS.minSpan,
        SIM_STATE_BOUNDS.thetaMax,
      ),
    );
    foundAny = true;
  }

  const rawProbe = parseFiniteParam(params.get("p") ?? params.get("probeOmega"));
  if (rawProbe !== null) {
    out.probeOmega = roundClean(
      clamp(rawProbe, SIM_STATE_BOUNDS.omegaMin, SIM_STATE_BOUNDS.omegaMax),
    );
    foundAny = true;
  }

  const rawCrop = params.get("crop") ?? params.get("cropMode");
  if (rawCrop && VALID_CROP_MODES.has(rawCrop)) {
    out.cropMode = rawCrop as CropMode;
    foundAny = true;
  }

  const parsedMath = parseBooleanParam(params.get("math") ?? params.get("mathLens"));
  if (parsedMath !== null) {
    out.mathLens = parsedMath;
    foundAny = true;
  }

  const rawCompare = params.get("cmp") ?? params.get("compareSplit");
  if (rawCompare !== null) {
    const trimmed = rawCompare.trim().toLowerCase();
    if (
      trimmed === "off" ||
      trimmed === "null" ||
      trimmed === "none" ||
      trimmed === "false"
    ) {
      out.compareSplit = null;
      foundAny = true;
    } else {
      const parsedCmp = parseFiniteParam(rawCompare);
      if (parsedCmp !== null) {
        out.compareSplit = roundClean(
          clamp(
            parsedCmp,
            SIM_STATE_BOUNDS.compareSplitMin,
            SIM_STATE_BOUNDS.compareSplitMax,
          ),
          4,
        );
        foundAny = true;
      }
    }
  }

  const parsedPaused = parseBooleanParam(params.get("pause") ?? params.get("paused"));
  if (parsedPaused !== null) {
    out.paused = parsedPaused;
    foundAny = true;
  }

  const parsedPinLocked = parseBooleanParam(
    params.get("pin") ?? params.get("pinLocked"),
  );
  if (parsedPinLocked !== null) {
    out.pinLocked = parsedPinLocked;
    foundAny = true;
  }

  return foundAny ? out : null;
}

function resolveDefaultStorage(): StorageLike | null {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function cloneBookmark(bm: DogfoodBookmark): DogfoodBookmark {
  return {
    ...bm,
    state: { ...bm.state },
  };
}

function parsePersistedBookmark(raw: unknown): DogfoodBookmark | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<DogfoodBookmark>;
  if (
    typeof candidate.id !== "string" ||
    candidate.id.trim() === "" ||
    typeof candidate.createdAt !== "string" ||
    typeof candidate.title !== "string" ||
    typeof candidate.note !== "string" ||
    typeof candidate.conceptualSummary !== "string" ||
    !candidate.state ||
    typeof candidate.state !== "object"
  ) {
    return null;
  }
  return {
    id: candidate.id,
    createdAt: candidate.createdAt,
    title: candidate.title,
    note: candidate.note,
    conceptualSummary: candidate.conceptualSummary,
    state: sanitizeSimUrlState(candidate.state as SimUrlState),
  };
}

export class DogfoodStore {
  private readonly storage: StorageLike | null;
  private readonly now: () => string;
  private readonly instanceToken: string;
  private bookmarks: DogfoodBookmark[] = [];
  private idCounter = 0;

  constructor(
    storage?: StorageLike | null,
    now: () => string = () => new Date().toISOString(),
  ) {
    this.storage = storage === undefined ? resolveDefaultStorage() : storage;
    this.now = now;
    this.instanceToken = Math.random().toString(36).slice(2, 8);
    this.load();
  }

  /**
   * Re-reads the authoritative bookmark list from storage (for cross-tab `storage` events
   * and before mutating) and returns a defensive copy.
   */
  syncFromStorage(): DogfoodBookmark[] {
    const fresh = this.readFromStorage();
    if (fresh !== null) {
      this.bookmarks = fresh;
    }
    return this.list();
  }

  /**
   * Adds a new bookmark (stored newest-first). Uses per-bookmark storage keys when
   * `storage` supports enumeration (`window.localStorage`), eliminating shared-key
   * read-modify-write races even on simultaneous same-millisecond multi-tab saves!
   */
  add(input: AddBookmarkInput): DogfoodBookmark {
    const title = input.title.trim() || "Untitled Observation";
    const note = (input.note ?? "").trim();
    const conceptualSummary = input.conceptualSummary.trim();
    const createdAt = input.createdAt ?? this.now();
    const id = input.id?.trim() || this.nextId();
    const bookmark: DogfoodBookmark = {
      id,
      createdAt,
      title,
      note,
      conceptualSummary,
      state: sanitizeSimUrlState(input.state),
    };

    if (this.supportsPerItemKeys()) {
      try {
        this.storage!.setItem(
          `${BOOKMARK_ITEM_PREFIX}${id}`,
          JSON.stringify(bookmark),
        );
      } catch {
        // Ignore storage quota errors gracefully.
      }
      const fresh = this.readFromStorage();
      if (fresh !== null) {
        this.bookmarks = fresh;
      } else {
        this.bookmarks = [bookmark, ...this.bookmarks.filter((b) => b.id !== id)];
      }
      return cloneBookmark(bookmark);
    }

    const fresh = this.readFromStorage();
    if (fresh !== null) {
      this.bookmarks = fresh;
    }
    this.bookmarks = [bookmark, ...this.bookmarks.filter((b) => b.id !== id)];
    this.saveLegacy();
    return cloneBookmark(bookmark);
  }

  /**
   * Removes a bookmark by id without clobbering concurrent sibling-tab notes.
   * Returns `true` when an entry was deleted.
   */
  remove(id: string): boolean {
    if (this.supportsPerItemKeys()) {
      const itemKey = `${BOOKMARK_ITEM_PREFIX}${id}`;
      let removed = false;
      try {
        if (this.storage!.getItem(itemKey) !== null) {
          this.storage!.removeItem(itemKey);
          removed = true;
        }
      } catch {
        // Ignore storage errors gracefully.
      }
      // Also prune from legacy single-key array if present
      const legacy = this.readLegacyArray();
      if (legacy.some((b) => b.id === id)) {
        const nextLegacy = legacy.filter((b) => b.id !== id);
        try {
          if (nextLegacy.length === 0) {
            this.storage!.removeItem(BOOKMARKS_STORAGE_KEY);
          } else {
            this.storage!.setItem(BOOKMARKS_STORAGE_KEY, JSON.stringify(nextLegacy));
          }
        } catch {
          // ignore
        }
        removed = true;
      }
      const fresh = this.readFromStorage();
      if (fresh !== null) {
        this.bookmarks = fresh;
      } else {
        const before = this.bookmarks.length;
        this.bookmarks = this.bookmarks.filter((bm) => bm.id !== id);
        if (this.bookmarks.length !== before) removed = true;
      }
      return removed;
    }

    const fresh = this.readFromStorage();
    if (fresh !== null) {
      this.bookmarks = fresh;
    }
    const before = this.bookmarks.length;
    this.bookmarks = this.bookmarks.filter((bm) => bm.id !== id);
    if (this.bookmarks.length !== before) {
      this.saveLegacy();
      return true;
    }
    return false;
  }

  /**
   * Lists all saved bookmarks (defensive copy, newest-first).
   */
  list(): DogfoodBookmark[] {
    return this.bookmarks.map(cloneBookmark);
  }

  /**
   * Removes all saved bookmarks and clears storage.
   */
  clear(): void {
    this.bookmarks = [];
    if (!this.storage) return;
    try {
      if (this.supportsPerItemKeys()) {
        const keysToRemove: string[] = [];
        const len = this.storage.length ?? 0;
        for (let i = 0; i < len; i += 1) {
          const k = this.storage.key!(i);
          if (k && k.startsWith(BOOKMARK_ITEM_PREFIX)) {
            keysToRemove.push(k);
          }
        }
        for (const k of keysToRemove) {
          this.storage.removeItem(k);
        }
      }
      this.storage.removeItem(BOOKMARKS_STORAGE_KEY);
    } catch {
      // Ignore storage errors gracefully.
    }
  }

  /**
   * Serializes all bookmarks to a structured JSON string suitable for download/sharing.
   */
  exportJson(pretty = true): string {
    const payload: BookmarksExportPayload = {
      schema: BOOKMARKS_STORAGE_KEY,
      exportedAt: this.now(),
      count: this.bookmarks.length,
      bookmarks: this.list(),
    };
    return JSON.stringify(payload, null, pretty ? 2 : 0);
  }

  private supportsPerItemKeys(): boolean {
    return (
      this.storage !== null &&
      typeof this.storage.length === "number" &&
      typeof this.storage.key === "function"
    );
  }

  private nextId(): string {
    this.idCounter += 1;
    const stamp = Date.now().toString(36);
    const rand = Math.random().toString(36).slice(2, 6);
    return `bm-${stamp}-${this.instanceToken}-${rand}-${this.idCounter}`;
  }

  private readLegacyArray(): DogfoodBookmark[] {
    if (!this.storage) return [];
    try {
      const raw = this.storage.getItem(BOOKMARKS_STORAGE_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const restored: DogfoodBookmark[] = [];
      for (const item of parsed) {
        const clean = parsePersistedBookmark(item);
        if (clean) restored.push(clean);
      }
      return restored;
    } catch {
      return [];
    }
  }

  private readFromStorage(): DogfoodBookmark[] | null {
    if (!this.storage) return null;
    try {
      const byId = new Map<string, DogfoodBookmark>();
      // Read legacy array first, then per-item keys override/augment cleanly
      for (const item of this.readLegacyArray()) {
        byId.set(item.id, item);
      }
      if (this.supportsPerItemKeys()) {
        const len = this.storage.length ?? 0;
        for (let i = 0; i < len; i += 1) {
          const k = this.storage.key!(i);
          if (!k || !k.startsWith(BOOKMARK_ITEM_PREFIX)) continue;
          const raw = this.storage.getItem(k);
          if (!raw) continue;
          try {
            const clean = parsePersistedBookmark(JSON.parse(raw));
            if (clean) byId.set(clean.id, clean);
          } catch {
            // Skip malformed per-item entry gracefully
          }
        }
      }
      const merged = Array.from(byId.values());
      if (!this.supportsPerItemKeys()) {
        return merged;
      }
      return merged.sort((a, b) => {
        if (a.createdAt !== b.createdAt) {
          return b.createdAt.localeCompare(a.createdAt);
        }
        return b.id.localeCompare(a.id);
      });
    } catch {
      return [];
    }
  }

  private load(): void {
    const fresh = this.readFromStorage();
    if (fresh !== null) {
      this.bookmarks = fresh;
    }
  }

  private saveLegacy(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(
        BOOKMARKS_STORAGE_KEY,
        JSON.stringify(this.bookmarks),
      );
    } catch {
      // Ignore storage errors gracefully.
    }
  }
}
