// Pure persisted layout state helpers for resizable and collapsible workbench panes.

export const DEFAULT_RAIL_WIDTH = 220;
export const MIN_RAIL_WIDTH = 168;
export const MAX_RAIL_WIDTH = 360;
export const COLLAPSED_RAIL_WIDTH = 52;
export const LAYOUT_STORAGE_PREFIX = "cm.desktop.layout.";

export interface LayoutStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

export interface SizeBounds {
	min: number;
	max: number;
}

export interface PaneLayoutState {
	size: number;
	collapsed: boolean;
}

export type LayoutBounds<T extends object> = Partial<Record<keyof T, SizeBounds>>;

export function clampSize(value: number, min: number, max: number): number {
	const lo = Math.min(min, max);
	const hi = Math.max(min, max);
	if (Number.isNaN(value)) return lo;
	if (value === Number.POSITIVE_INFINITY) return hi;
	if (value === Number.NEGATIVE_INFINITY) return lo;
	return Math.min(hi, Math.max(lo, value));
}

export function resolveBrowserStorage(): LayoutStorage | null {
	try {
		const host = globalThis as { localStorage?: unknown };
		const candidate = host.localStorage;
		if (
			!candidate ||
			typeof candidate !== "object" ||
			typeof (candidate as LayoutStorage).getItem !== "function" ||
			typeof (candidate as LayoutStorage).setItem !== "function"
		) {
			return null;
		}
		return candidate as LayoutStorage;
	} catch {
		return null;
	}
}

export function loadLayoutState<T extends object>(
	storage: LayoutStorage | null | undefined,
	key: string,
	defaults: T,
	bounds?: LayoutBounds<T>,
): T {
	const fallback = { ...defaults };
	if (!storage || !key) return fallback;

	let raw: string | null = null;
	try {
		raw = storage.getItem(key);
	} catch {
		return fallback;
	}
	if (!raw) return fallback;

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return fallback;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		return fallback;
	}

	const source = parsed as Record<string, unknown>;
	const result = { ...defaults } as Record<string, unknown>;
	const defaultRecord = defaults as Record<string, unknown>;

	for (const field of Object.keys(defaultRecord)) {
		if (!(field in source)) continue;
		const defaultVal = defaultRecord[field];
		const candidate = source[field];
		if (typeof defaultVal === "number") {
			if (typeof candidate !== "number" || !Number.isFinite(candidate)) continue;
			const range = bounds?.[field as keyof T];
			result[field] = range ? clampSize(candidate, range.min, range.max) : candidate;
		} else if (typeof defaultVal === "boolean") {
			if (typeof candidate !== "boolean") continue;
			result[field] = candidate;
		} else if (typeof defaultVal === "string") {
			if (typeof candidate !== "string") continue;
			result[field] = candidate;
		}
	}

	return result as T;
}

export function saveLayoutState<T extends object>(
	storage: LayoutStorage | null | undefined,
	key: string,
	state: T,
): boolean {
	if (!storage || !key) return false;
	try {
		storage.setItem(key, JSON.stringify(state));
		return true;
	} catch {
		return false;
	}
}
