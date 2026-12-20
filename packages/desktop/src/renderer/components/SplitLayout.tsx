import {
	useCallback,
	useEffect,
	useRef,
	useState,
	type CSSProperties,
	type KeyboardEvent as ReactKeyboardEvent,
	type PointerEvent as ReactPointerEvent,
	type ReactNode,
} from "react";
import {
	COLLAPSED_RAIL_WIDTH,
	clampSize,
	loadLayoutState,
	resolveBrowserStorage,
	saveLayoutState,
	type LayoutBounds,
	type PaneLayoutState,
	type SizeBounds,
} from "../../shared/layoutState";
import { Icon } from "../icons";

const KEYBOARD_STEP_PX = 16;
const KEYBOARD_LARGE_STEP_PX = 48;
const COMPACT_COLLAPSED_WIDTH = 36;
const MIN_CENTER_WIDTH = 280;
const RESIZING_COL_CLASS = "is-resizing-col";
const RESIZING_ROW_CLASS = "is-resizing-row";

export function usePersistedPane<T extends object>(
	key: string,
	defaults: T,
	bounds?: LayoutBounds<T>,
): [T, (next: T | ((prev: T) => T)) => void, () => void] {
	const defaultsRef = useRef<T>(defaults);
	const boundsRef = useRef<LayoutBounds<T> | undefined>(bounds);
	defaultsRef.current = defaults;
	boundsRef.current = bounds;

	const loadedKeyRef = useRef<string>(key);
	const [state, setStateInternal] = useState<T>(() =>
		loadLayoutState(resolveBrowserStorage(), key, defaults, bounds),
	);

	useEffect(() => {
		if (loadedKeyRef.current === key) return;
		loadedKeyRef.current = key;
		setStateInternal(loadLayoutState(resolveBrowserStorage(), key, defaultsRef.current, boundsRef.current));
	}, [key]);

	useEffect(() => {
		if (loadedKeyRef.current !== key) return;
		saveLayoutState(resolveBrowserStorage(), key, state);
	}, [key, state]);

	const setState = useCallback((next: T | ((prev: T) => T)) => {
		setStateInternal((prev) => (typeof next === "function" ? (next as (cur: T) => T)(prev) : next));
	}, []);

	const reset = useCallback(() => {
		setStateInternal({ ...defaultsRef.current });
	}, []);

	return [state, setState, reset];
}

export interface ResizeHandleProps {
	orientation: "vertical" | "horizontal";
	value: number;
	min: number;
	max: number;
	defaultValue: number;
	label: string;
	reverse?: boolean;
	controlsId?: string;
	className?: string;
	onChange: (nextValue: number) => void;
	onReset?: () => void;
}

export function ResizeHandle({
	orientation,
	value,
	min,
	max,
	defaultValue,
	label,
	reverse = false,
	controlsId,
	className = "",
	onChange,
	onReset,
}: ResizeHandleProps) {
	const isVertical = orientation === "vertical";
	const bodyClass = isVertical ? RESIZING_COL_CLASS : RESIZING_ROW_CLASS;
	const dragRef = useRef<{ pointerId: number; startPos: number; startValue: number } | null>(null);
	const [dragging, setDragging] = useState(false);

	const clearDragging = useCallback(() => {
		dragRef.current = null;
		setDragging(false);
		document.body.classList.remove(RESIZING_COL_CLASS, RESIZING_ROW_CLASS);
	}, []);

	useEffect(() => {
		return () => {
			if (dragRef.current) {
				document.body.classList.remove(RESIZING_COL_CLASS, RESIZING_ROW_CLASS);
			}
		};
	}, []);

	const handlePointerDown = useCallback(
		(event: ReactPointerEvent<HTMLDivElement>) => {
			if (event.button !== 0) return;
			event.preventDefault();
			const startPos = isVertical ? event.clientX : event.clientY;
			dragRef.current = { pointerId: event.pointerId, startPos, startValue: value };
			setDragging(true);
			document.body.classList.add(bodyClass);
			if (typeof event.currentTarget.setPointerCapture === "function") {
				try {
					event.currentTarget.setPointerCapture(event.pointerId);
				} catch {
					// Synthetic events may not expose an active pointer capture target.
				}
			}
		},
		[bodyClass, isVertical, value],
	);

	const handlePointerMove = useCallback(
		(event: ReactPointerEvent<HTMLDivElement>) => {
			const drag = dragRef.current;
			if (!drag || drag.pointerId !== event.pointerId) return;
			const currentPos = isVertical ? event.clientX : event.clientY;
			const rawDelta = currentPos - drag.startPos;
			const delta = reverse ? -rawDelta : rawDelta;
			onChange(Math.round(clampSize(drag.startValue + delta, min, max)));
		},
		[isVertical, max, min, onChange, reverse],
	);

	const handlePointerEnd = useCallback(
		(event: ReactPointerEvent<HTMLDivElement>) => {
			const drag = dragRef.current;
			if (!drag || drag.pointerId !== event.pointerId) return;
			if (
				typeof event.currentTarget.hasPointerCapture === "function" &&
				event.currentTarget.hasPointerCapture(event.pointerId) &&
				typeof event.currentTarget.releasePointerCapture === "function"
			) {
				try {
					event.currentTarget.releasePointerCapture(event.pointerId);
				} catch {
					// Ignore release errors when the pointer is already detached.
				}
			}
			clearDragging();
		},
		[clearDragging],
	);

	const handleKeyDown = useCallback(
		(event: ReactKeyboardEvent<HTMLDivElement>) => {
			const step = event.shiftKey ? KEYBOARD_LARGE_STEP_PX : KEYBOARD_STEP_PX;
			const direction = reverse ? -1 : 1;
			let next: number | null = null;
			if (event.key === "Home") {
				next = min;
			} else if (event.key === "End") {
				next = max;
			} else if (isVertical && event.key === "ArrowRight") {
				next = value + step * direction;
			} else if (isVertical && event.key === "ArrowLeft") {
				next = value - step * direction;
			} else if (!isVertical && event.key === "ArrowDown") {
				next = value + step * direction;
			} else if (!isVertical && event.key === "ArrowUp") {
				next = value - step * direction;
			}
			if (next === null) return;
			event.preventDefault();
			onChange(Math.round(clampSize(next, min, max)));
		},
		[isVertical, max, min, onChange, reverse, value],
	);

	const handleDoubleClick = useCallback(() => {
		if (onReset) onReset();
		else onChange(Math.round(clampSize(defaultValue, min, max)));
	}, [defaultValue, max, min, onChange, onReset]);

	const clamped = Math.round(clampSize(value, min, max));
	const classes = [
		"wb-resize-handle",
		isVertical ? "wb-resize-col" : "wb-resize-row",
		className,
	]
		.filter(Boolean)
		.join(" ");

	return (
		<div
			role="separator"
			aria-orientation={orientation}
			aria-label={label}
			aria-controls={controlsId}
			aria-valuemin={min}
			aria-valuemax={max}
			aria-valuenow={clamped}
			tabIndex={0}
			data-dragging={dragging ? "true" : undefined}
			className={classes}
			title={`${label} (glisser, flèches ±16 px, Maj ±48 px, double-clic pour réinitialiser)`}
			onPointerDown={handlePointerDown}
			onPointerMove={handlePointerMove}
			onPointerUp={handlePointerEnd}
			onPointerCancel={handlePointerEnd}
			onLostPointerCapture={clearDragging}
			onKeyDown={handleKeyDown}
			onDoubleClick={handleDoubleClick}
		>
			<span className="wb-resize-grip" aria-hidden="true" />
		</div>
	);
}

export interface WorkbenchPaneConfig {
	id?: string;
	label: string;
	defaultWidth: number;
	minWidth: number;
	maxWidth: number;
	collapsedWidth?: number;
	defaultCollapsed?: boolean;
	collapsed?: boolean;
	onCollapsedChange?: (collapsed: boolean) => void;
	expandLabel?: string;
	className?: string;
	content: ReactNode;
	collapsedContent?: ReactNode;
}

export interface WorkbenchSplitProps {
	storageKey: string;
	left: WorkbenchPaneConfig;
	center: ReactNode;
	right?: WorkbenchPaneConfig;
	centerClassName?: string;
	className?: string;
	ariaLabel?: string;
	narrowBreakpoint?: number;
	style?: CSSProperties;
}

interface SplitPersistedState {
	leftWidth: number;
	leftCollapsed: boolean;
	rightWidth: number;
	rightCollapsed: boolean;
}

export function WorkbenchSplit({
	storageKey,
	left,
	center,
	right,
	centerClassName = "",
	className = "",
	ariaLabel,
	narrowBreakpoint = 820,
	style,
}: WorkbenchSplitProps) {
	const containerRef = useRef<HTMLDivElement | null>(null);
	const [containerWidth, setContainerWidth] = useState<number>(0);

	const defaults: SplitPersistedState = {
		leftWidth: left.defaultWidth,
		leftCollapsed: left.defaultCollapsed ?? false,
		rightWidth: right?.defaultWidth ?? 300,
		rightCollapsed: right?.defaultCollapsed ?? false,
	};

	const bounds: LayoutBounds<SplitPersistedState> = {
		leftWidth: { min: left.minWidth, max: left.maxWidth },
		rightWidth: { min: right?.minWidth ?? 200, max: right?.maxWidth ?? 560 },
	};

	const [layout, setLayout] = usePersistedPane(storageKey, defaults, bounds);

	useEffect(() => {
		const el = containerRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const update = (width: number) => {
			if (width > 0) setContainerWidth(width);
		};
		update(el.getBoundingClientRect().width);
		const observer = new ResizeObserver((entries) => {
			for (const entry of entries) {
				update(entry.contentRect.width);
			}
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	const isNarrow = containerWidth > 0 && containerWidth < narrowBreakpoint;
	const leftCollapsed = left.collapsed !== undefined ? left.collapsed : layout.leftCollapsed;
	const rightCollapsed = right
		? right.collapsed !== undefined
			? right.collapsed
			: layout.rightCollapsed
		: true;

	const leftCollapsedWidth =
		left.collapsedWidth ?? (left.collapsedContent ? COLLAPSED_RAIL_WIDTH : COMPACT_COLLAPSED_WIDTH);
	const rightCollapsedWidth = right
		? right.collapsedWidth ?? (right.collapsedContent ? COLLAPSED_RAIL_WIDTH : COMPACT_COLLAPSED_WIDTH)
		: 0;

	const setLeftCollapsed = useCallback(
		(next: boolean) => {
			if (left.onCollapsedChange) left.onCollapsedChange(next);
			setLayout((prev) => ({ ...prev, leftCollapsed: next }));
		},
		[left, setLayout],
	);

	const setRightCollapsed = useCallback(
		(next: boolean) => {
			if (!right) return;
			if (right.onCollapsedChange) right.onCollapsedChange(next);
			setLayout((prev) => ({ ...prev, rightCollapsed: next }));
		},
		[right, setLayout],
	);

	const setLeftWidth = useCallback(
		(nextWidth: number) => {
			setLayout((prev) => ({
				...prev,
				leftWidth: Math.round(clampSize(nextWidth, left.minWidth, left.maxWidth)),
			}));
		},
		[left.maxWidth, left.minWidth, setLayout],
	);

	const setRightWidth = useCallback(
		(nextWidth: number) => {
			if (!right) return;
			setLayout((prev) => ({
				...prev,
				rightWidth: Math.round(clampSize(nextWidth, right.minWidth, right.maxWidth)),
			}));
		},
		[right, setLayout],
	);

	// Constrain rendered widths temporarily on tight viewports without overwriting persisted preferences.
	let renderedLeft = clampSize(layout.leftWidth, left.minWidth, left.maxWidth);
	let renderedRight = right ? clampSize(layout.rightWidth, right.minWidth, right.maxWidth) : 0;

	if (!isNarrow && containerWidth > 0) {
		const leftSpace = leftCollapsed ? leftCollapsedWidth : renderedLeft;
		const rightSpace = right ? (rightCollapsed ? rightCollapsedWidth : renderedRight) : 0;
		const availableForSides = Math.max(0, containerWidth - MIN_CENTER_WIDTH - (right ? 12 : 6));
		if (leftSpace + rightSpace > availableForSides) {
			const overflow = leftSpace + rightSpace - availableForSides;
			if (!right || rightCollapsed) {
				if (!leftCollapsed) renderedLeft = Math.max(left.minWidth, renderedLeft - overflow);
			} else if (leftCollapsed) {
				renderedRight = Math.max(right.minWidth, renderedRight - overflow);
			} else {
				const half = overflow / 2;
				renderedLeft = Math.max(left.minWidth, renderedLeft - half);
				renderedRight = Math.max(right.minWidth, renderedRight - half);
			}
		}
	}

	const columns: string[] = [];
	if (!isNarrow) {
		columns.push(`${Math.round(leftCollapsed ? leftCollapsedWidth : renderedLeft)}px`);
		if (!leftCollapsed) columns.push("auto");
		columns.push("minmax(0, 1fr)");
		if (right) {
			if (!rightCollapsed) columns.push("auto");
			columns.push(`${Math.round(rightCollapsed ? rightCollapsedWidth : renderedRight)}px`);
		}
	}

	const gridStyle: CSSProperties = {
		...style,
		gridTemplateColumns: isNarrow ? undefined : columns.join(" "),
	};

	const rootClasses = ["wb-split", isNarrow ? "wb-split-narrow" : "", className]
		.filter(Boolean)
		.join(" ");

	return (
		<div
			ref={containerRef}
			className={rootClasses}
			style={gridStyle}
			data-narrow={isNarrow ? "true" : undefined}
			role={ariaLabel ? "group" : undefined}
			aria-label={ariaLabel}
		>
			{leftCollapsed ? (
				<div
					id={left.id}
					className={["wb-pane", "wb-pane-collapsed", "wb-pane-left", left.className ?? ""]
						.filter(Boolean)
						.join(" ")}
					data-collapsed="true"
				>
					{left.collapsedContent ?? (
						<button
							type="button"
							className="wb-collapsed-strip"
							aria-label={left.expandLabel ?? `Déplier ${left.label}`}
							aria-expanded={false}
							aria-controls={left.id}
							onClick={() => setLeftCollapsed(false)}
						>
							<Icon name="chevron-right" size={16} />
							<span className="wb-collapsed-label">{left.label}</span>
						</button>
					)}
				</div>
			) : (
				<>
					<div
						id={left.id}
						className={["wb-pane", "wb-pane-left", left.className ?? ""].filter(Boolean).join(" ")}
						data-collapsed="false"
					>
						{left.content}
					</div>
					{!isNarrow && (
						<ResizeHandle
							orientation="vertical"
							value={Math.round(renderedLeft)}
							min={left.minWidth}
							max={left.maxWidth}
							defaultValue={left.defaultWidth}
							label={`Redimensionner ${left.label}`}
							controlsId={left.id}
							onChange={setLeftWidth}
							onReset={() => setLeftWidth(left.defaultWidth)}
						/>
					)}
				</>
			)}

			<div className={["wb-center", centerClassName].filter(Boolean).join(" ")}>{center}</div>

			{right &&
				(rightCollapsed ? (
					<div
						id={right.id}
						className={["wb-pane", "wb-pane-collapsed", "wb-pane-right", right.className ?? ""]
							.filter(Boolean)
							.join(" ")}
						data-collapsed="true"
					>
						{right.collapsedContent ?? (
							<button
								type="button"
								className="wb-collapsed-strip"
								aria-label={right.expandLabel ?? `Déplier ${right.label}`}
								aria-expanded={false}
								aria-controls={right.id}
								onClick={() => setRightCollapsed(false)}
							>
								<Icon name="panel-right" size={16} />
								<span className="wb-collapsed-label">{right.label}</span>
							</button>
						)}
					</div>
				) : (
					<>
						{!isNarrow && (
							<ResizeHandle
								orientation="vertical"
								reverse
								value={Math.round(renderedRight)}
								min={right.minWidth}
								max={right.maxWidth}
								defaultValue={right.defaultWidth}
								label={`Redimensionner ${right.label}`}
								controlsId={right.id}
								onChange={setRightWidth}
								onReset={() => setRightWidth(right.defaultWidth)}
							/>
						)}
						<div
							id={right.id}
							className={["wb-pane", "wb-pane-right", right.className ?? ""].filter(Boolean).join(" ")}
							data-collapsed="false"
						>
							{right.content}
						</div>
					</>
				))}
		</div>
	);
}

export interface ResizableDrawerProps {
	storageKey: string;
	side?: "right" | "bottom";
	title: string;
	headerContent?: ReactNode;
	defaultSize?: number;
	minSize?: number;
	maxSize?: number;
	defaultCollapsed?: boolean;
	collapsed?: boolean;
	onCollapsedChange?: (collapsed: boolean) => void;
	expandLabel?: string;
	collapseLabel?: string;
	id?: string;
	className?: string;
	children: ReactNode;
}

export function ResizableDrawer({
	storageKey,
	side = "right",
	title,
	headerContent,
	defaultSize,
	minSize,
	maxSize,
	defaultCollapsed = false,
	collapsed: controlledCollapsed,
	onCollapsedChange,
	expandLabel,
	collapseLabel,
	id,
	className = "",
	children,
}: ResizableDrawerProps) {
	const isRight = side === "right";
	const resolvedDefaultSize = defaultSize ?? (isRight ? 340 : 220);
	const resolvedMinSize = minSize ?? (isRight ? 240 : 120);
	const resolvedMaxSize = maxSize ?? (isRight ? 560 : 480);

	const bounds: { size: SizeBounds } = {
		size: { min: resolvedMinSize, max: resolvedMaxSize },
	};
	const defaults: PaneLayoutState = {
		size: resolvedDefaultSize,
		collapsed: defaultCollapsed,
	};

	const [state, setState] = usePersistedPane<PaneLayoutState>(storageKey, defaults, bounds);
	const collapsed = controlledCollapsed !== undefined ? controlledCollapsed : state.collapsed;

	const setCollapsed = useCallback(
		(next: boolean) => {
			if (onCollapsedChange) onCollapsedChange(next);
			setState((prev) => ({ ...prev, collapsed: next }));
		},
		[onCollapsedChange, setState],
	);

	const setSize = useCallback(
		(nextSize: number) => {
			setState((prev) => ({
				...prev,
				size: Math.round(clampSize(nextSize, resolvedMinSize, resolvedMaxSize)),
			}));
		},
		[resolvedMaxSize, resolvedMinSize, setState],
	);

	if (collapsed) {
		return (
			<button
				type="button"
				className={`btn wb-drawer-toggle ${isRight ? "wb-drawer-toggle-right" : "wb-drawer-toggle-bottom"}`}
				aria-label={expandLabel ?? `Afficher ${title}`}
				aria-expanded={false}
				aria-controls={id}
				onClick={() => setCollapsed(false)}
			>
				<Icon name={isRight ? "panel-right" : "info"} size={16} />
				<span>{title}</span>
			</button>
		);
	}

	const sizeStyle: CSSProperties = isRight
		? { width: `min(${Math.round(state.size)}px, calc(100% - 1.5rem))` }
		: { height: `min(${Math.round(state.size)}px, calc(100% - 3rem))` };

	return (
		<aside
			id={id}
			aria-label={title}
			className={["wb-drawer", isRight ? "wb-drawer-right" : "wb-drawer-bottom", className]
				.filter(Boolean)
				.join(" ")}
			style={sizeStyle}
		>
			<ResizeHandle
				orientation={isRight ? "vertical" : "horizontal"}
				reverse
				value={Math.round(state.size)}
				min={resolvedMinSize}
				max={resolvedMaxSize}
				defaultValue={resolvedDefaultSize}
				label={`Redimensionner ${title}`}
				controlsId={id}
				className={isRight ? "wb-drawer-handle-left" : "wb-drawer-handle-top"}
				onChange={setSize}
				onReset={() => setSize(resolvedDefaultSize)}
			/>
			<div className="wb-drawer-inner">
				<div className="wb-drawer-header">
					<div className="wb-drawer-title">{headerContent ?? <span>{title}</span>}</div>
					<button
						type="button"
						className="btn btn-ghost btn-icon"
						aria-label={collapseLabel ?? `Masquer ${title}`}
						aria-expanded={true}
						aria-controls={id}
						onClick={() => setCollapsed(true)}
					>
						<Icon name="close" size={16} />
					</button>
				</div>
				<div className="wb-drawer-body">{children}</div>
			</div>
		</aside>
	);
}
