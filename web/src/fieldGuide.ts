/**
 * Interactive Field Guide discovery tracker with deterministic, immediate evaluation
 * (works even when simulation is paused) and cross-tab safe injectable storage persistence.
 */

import {
  CHAOS_STRETCH_THRESHOLD,
  computeMinSlope,
  type ProbeSample,
} from "./ontology";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length?: number;
  key?(index: number): string | null;
}

export const FIELD_GUIDE_STORAGE_KEY = "phase-lock-universes:field-guide:v1";

export type FieldGuideGoalId =
  | "calm-bridge"
  | "cliff-edge"
  | "hidden-island"
  | "critical-crossing"
  | "shatter-bridge";

export interface FieldGuideGoalDefinition {
  id: FieldGuideGoalId;
  title: string;
  prompt: string;
  hint: string;
}

export interface FieldGuideItem extends FieldGuideGoalDefinition {
  completed: boolean;
  completedAt: string | null;
}

export interface FieldGuideSnapshot {
  probe: ProbeSample;
  /** Current horizontal zoom multiplier (1 = unzoomed, >= 3 = zoomed in 3x or more). */
  zoom: number;
  /** Optional paused flag — accepted for convenience; evaluation always runs immediately. */
  paused?: boolean;
}

export interface FieldGuideState {
  completedCount: number;
  totalCount: number;
  allCompleted: boolean;
  items: FieldGuideItem[];
  newlyCompleted: FieldGuideGoalId[];
}

interface PersistedFieldGuide {
  version: 1;
  completed: Partial<Record<FieldGuideGoalId, string>>;
  visitedGentleSync: boolean;
  visitedOverlappingPulls: boolean;
}

interface PreviousProbeMemory {
  lockedBand: boolean;
  k: number;
  omega: number;
}

export const FIELD_GUIDE_GOALS: readonly FieldGuideGoalDefinition[] = [
  {
    id: "calm-bridge",
    title: "Cross the Half-Beat Bridge",
    prompt:
      "Probe the calm central bridge where the rhythm locks into 1 turn every 2 kicks.",
    hint: "Click the center of the Reference Tapestry or use the 1:2 Bridge waypoint.",
  },
  {
    id: "cliff-edge",
    title: "Stand on a Tipping Cliff",
    prompt:
      "Probe right on a tipping cliff or step directly from a locked ivory band into crimson turbulence.",
    hint: "Use the Cliff Edge waypoint, or glide slowly past Calm Lock toward Crimson Fold where steady ribbons dissolve into turbulence.",
  },
  {
    id: "hidden-island",
    title: "Discover a Hidden Storm Island",
    prompt:
      "Zoom in at least 3x and probe a calm or split-beat island tucked inside the crimson storm.",
    hint: "Use the 1:4 Island or 1:3 Eyes waypoint (or zoom closely into the storm) and rest the probe on an ivory thread.",
  },
  {
    id: "critical-crossing",
    title: "Cross the Critical Edge",
    prompt:
      "Sweep Pull Strength across the Critical Edge by visiting both Gentle Sync and Overlapping Pulls.",
    hint: "Visit Gentle Sync (smooth non-folding pull) first, then raise Pull Strength past the Critical Edge into Overlapping Pulls until crimson overlap blooms.",
  },
  {
    id: "shatter-bridge",
    title: "Shatter the Central Bridge",
    prompt:
      "Push Pull Strength past the central bridge breaking point and probe the split or torn center.",
    hint: "Switch to Fractured Bridge (or raise Pull Strength further) and probe the middle 1:2 Bridge band.",
  },
] as const;

const VALID_GOAL_IDS = new Set<string>(FIELD_GUIDE_GOALS.map((g) => g.id));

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

function isLockedWhiteBand(probe: ProbeSample): boolean {
  const k = Number.isFinite(probe.k) ? probe.k : 0;
  const a2 = Number.isFinite(probe.a2) ? probe.a2 : 0;
  return (
    Number.isFinite(probe.lyapunov) &&
    probe.lyapunov <= CHAOS_STRETCH_THRESHOLD &&
    Number.isFinite(probe.period) &&
    Math.round(probe.period) > 0 &&
    (k >= 0.05 || Math.abs(a2) >= 0.05)
  );
}

function isCrimsonTurbulence(probe: ProbeSample): boolean {
  return (
    Number.isFinite(probe.lyapunov) && probe.lyapunov > CHAOS_STRETCH_THRESHOLD
  );
}

export class FieldGuide {
  private readonly storage: StorageLike | null;
  private readonly now: () => string;
  private completed: Map<FieldGuideGoalId, string>;
  private visitedGentleSync = false;
  private visitedOverlappingPulls = false;
  private previousProbe: PreviousProbeMemory | null = null;

  constructor(
    storage?: StorageLike | null,
    now: () => string = () => new Date().toISOString(),
  ) {
    this.storage = storage === undefined ? resolveDefaultStorage() : storage;
    this.now = now;
    this.completed = new Map<FieldGuideGoalId, string>();
    this.load();
  }

  get totalCount(): number {
    return FIELD_GUIDE_GOALS.length;
  }

  get completedCount(): number {
    return this.completed.size;
  }

  get items(): FieldGuideItem[] {
    return FIELD_GUIDE_GOALS.map((goal) => {
      const completedAt = this.completed.get(goal.id) ?? null;
      return {
        ...goal,
        completed: completedAt !== null,
        completedAt,
      };
    });
  }

  isCompleted(id: FieldGuideGoalId): boolean {
    return this.completed.has(id);
  }

  getState(newlyCompleted: FieldGuideGoalId[] = []): FieldGuideState {
    const items = this.items;
    return {
      completedCount: this.completed.size,
      totalCount: FIELD_GUIDE_GOALS.length,
      allCompleted: this.completed.size === FIELD_GUIDE_GOALS.length,
      items,
      newlyCompleted,
    };
  }

  /**
   * Synchronizes in-memory discovery state from storage (for cross-tab `storage` events).
   * Mirrors authoritative storage state (including resets in another tab).
   */
  syncFromStorage(): FieldGuideState {
    if (!this.storage) {
      return this.getState();
    }
    const persisted = this.readPersisted();
    this.completed.clear();
    this.visitedGentleSync = false;
    this.visitedOverlappingPulls = false;

    if (persisted) {
      for (const [id, timestamp] of Object.entries(persisted.completed)) {
        if (VALID_GOAL_IDS.has(id) && typeof timestamp === "string") {
          this.completed.set(id as FieldGuideGoalId, timestamp);
        }
      }
      this.visitedGentleSync = persisted.visitedGentleSync;
      this.visitedOverlappingPulls = persisted.visitedOverlappingPulls;
    }
    return this.getState();
  }

  /**
   * Deterministically evaluates all 5 discovery goals against the live probe snapshot.
   * Always executes immediately even when the simulation is paused.
   */
  evaluate(snapshot: FieldGuideSnapshot): FieldGuideState {
    // Union any progress already written by sibling tabs before evaluating.
    this.mergeFromStorage();

    const { probe } = snapshot;
    const zoom = Number.isFinite(snapshot.zoom) ? snapshot.zoom : 1;
    const newlyCompleted: FieldGuideGoalId[] = [];
    let dirty = false;

    const unlock = (id: FieldGuideGoalId): void => {
      if (!this.completed.has(id)) {
        this.completed.set(id, this.now());
        newlyCompleted.push(id);
        dirty = true;
      }
    };

    const period = Number.isFinite(probe.period) ? Math.round(probe.period) : 0;
    const windingNum = Number.isFinite(probe.windingNum)
      ? Math.round(probe.windingNum)
      : -1;
    const windingDen = Number.isFinite(probe.windingDen)
      ? Math.round(probe.windingDen)
      : 0;
    const k = Number.isFinite(probe.k) ? probe.k : 0;
    const a2 = Number.isFinite(probe.a2) ? probe.a2 : 0;
    const omega = Number.isFinite(probe.omega) ? probe.omega : -1;
    const locked = isLockedWhiteBand(probe);
    const torn = isCrimsonTurbulence(probe);
    const hasFold = Boolean(probe.hasFold);
    const analyticalMinSlope = computeMinSlope(k, a2);

    // 1. calm-bridge: Probe the Half-Beat Bridge (locked 1:2 sync)
    if (
      locked &&
      windingNum === 1 &&
      windingDen === 2 &&
      period === 2
    ) {
      unlock("calm-bridge");
    }

    // 2. cliff-edge: Probe a Tipping Cliff or step directly from locked white band into crimson turbulence
    const steppedIntoTurbulence =
      this.previousProbe !== null &&
      this.previousProbe.lockedBand &&
      torn &&
      Math.abs(k - this.previousProbe.k) <= 0.15;

    if (
      (probe.nearCliff && (k >= 0.05 || Math.abs(a2) >= 0.05)) ||
      steppedIntoTurbulence
    ) {
      unlock("cliff-edge");
    }

    // 3. hidden-island: Zoom >= 3x and probe calm/split island inside crimson storm (windingDen >= 3)
    const inCrimsonStormUniverse = hasFold || analyticalMinSlope < -0.05;
    if (
      zoom >= 3 &&
      inCrimsonStormUniverse &&
      locked &&
      windingDen >= 3
    ) {
      unlock("hidden-island");
    }

    // 4. critical-crossing: Require BOTH a non-zero smooth/subcritical regime
    //    (!hasFold && (k >= 0.1 || |a2| >= 0.05) && minSlope > 0.05) AND a folded/overlapping regime!
    //    Jumping from Reference Tapestry (K=1.30) to Free Coasting (K=0, a2=0) does NOT qualify.
    const isNonZeroSmoothSubcritical =
      !hasFold &&
      (k >= 0.1 || Math.abs(a2) >= 0.05) &&
      analyticalMinSlope > 0.05;
    const isFoldedOverlap = hasFold && analyticalMinSlope < -0.05;

    if (isNonZeroSmoothSubcritical && !this.visitedGentleSync) {
      this.visitedGentleSync = true;
      dirty = true;
    }
    if (isFoldedOverlap && !this.visitedOverlappingPulls) {
      this.visitedOverlappingPulls = true;
      dirty = true;
    }
    if (this.visitedGentleSync && this.visitedOverlappingPulls) {
      unlock("critical-crossing");
    }

    // 5. shatter-bridge: Push Pull Strength >= 1.50 and probe split or torn center (0.44 <= omega <= 0.56)
    const inCenterBand = omega >= 0.44 && omega <= 0.56;
    const isSplitCenter =
      locked && ((windingDen > 0 && period > windingDen) || period >= 4);
    if (k >= 1.5 && inCenterBand && (torn || isSplitCenter)) {
      unlock("shatter-bridge");
    }

    // Update previous probe memory for step-transition detection
    this.previousProbe = {
      lockedBand: locked,
      k,
      omega,
    };

    if (dirty) {
      this.save();
    }

    return this.getState(newlyCompleted);
  }

  reset(): FieldGuideState {
    this.completed.clear();
    this.visitedGentleSync = false;
    this.visitedOverlappingPulls = false;
    this.previousProbe = null;
    try {
      this.storage?.removeItem(FIELD_GUIDE_STORAGE_KEY);
    } catch {
      // Ignore storage quota/access errors gracefully.
    }
    return this.getState();
  }

  private readPersisted(): PersistedFieldGuide | null {
    if (!this.storage) return null;
    try {
      const raw = this.storage.getItem(FIELD_GUIDE_STORAGE_KEY);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      const data = parsed as Partial<PersistedFieldGuide>;
      const completed: Partial<Record<FieldGuideGoalId, string>> = {};
      if (data.completed && typeof data.completed === "object") {
        for (const [id, timestamp] of Object.entries(data.completed)) {
          if (VALID_GOAL_IDS.has(id) && typeof timestamp === "string") {
            completed[id as FieldGuideGoalId] = timestamp;
          }
        }
      }
      return {
        version: 1,
        completed,
        visitedGentleSync: data.visitedGentleSync === true,
        visitedOverlappingPulls: data.visitedOverlappingPulls === true,
      };
    } catch {
      return null;
    }
  }

  private mergeFromStorage(): void {
    const persisted = this.readPersisted();
    if (!persisted) return;
    for (const [id, timestamp] of Object.entries(persisted.completed)) {
      const goalId = id as FieldGuideGoalId;
      if (typeof timestamp === "string" && !this.completed.has(goalId)) {
        this.completed.set(goalId, timestamp);
      }
    }
    if (persisted.visitedGentleSync) {
      this.visitedGentleSync = true;
    }
    if (persisted.visitedOverlappingPulls) {
      this.visitedOverlappingPulls = true;
    }
  }

  private load(): void {
    const persisted = this.readPersisted();
    if (!persisted) {
      this.completed.clear();
      this.visitedGentleSync = false;
      this.visitedOverlappingPulls = false;
      return;
    }
    for (const [id, timestamp] of Object.entries(persisted.completed)) {
      if (typeof timestamp === "string") {
        this.completed.set(id as FieldGuideGoalId, timestamp);
      }
    }
    this.visitedGentleSync = persisted.visitedGentleSync;
    this.visitedOverlappingPulls = persisted.visitedOverlappingPulls;
  }

  private save(): void {
    if (!this.storage) return;
    // Always re-read and union sibling tab completions right before writing back.
    this.mergeFromStorage();

    const completedRecord: Partial<Record<FieldGuideGoalId, string>> = {};
    for (const [id, timestamp] of this.completed.entries()) {
      completedRecord[id] = timestamp;
    }
    const payload: PersistedFieldGuide = {
      version: 1,
      completed: completedRecord,
      visitedGentleSync: this.visitedGentleSync,
      visitedOverlappingPulls: this.visitedOverlappingPulls,
    };
    try {
      this.storage.setItem(FIELD_GUIDE_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota/access errors gracefully.
    }
  }
}
