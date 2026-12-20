import { createCityViewport, type CityViewportController, type CityViewportViewOptions } from "@code-moniker/city-map/viewport";
import { useEffect, useRef } from "react";
import type { DesktopCityCapture } from "../../shared/protocol";
import type { RuleOverlayData } from "../../shared/ruleReport";

export interface CityBuildingSummary {
	id: string;
	label: string;
	file?: string;
	uri?: string;
	kind?: string;
	membersCount?: number;
}

export function CityMapPanel({
	capture,
	overlay,
	options,
	controllerRef,
	onSelectBuilding,
	onOpenSymbol,
	onOpenEgoGraph,
	onError,
}: {
	capture: DesktopCityCapture | null;
	overlay: RuleOverlayData;
	options: Partial<CityViewportViewOptions>;
	controllerRef: React.MutableRefObject<CityViewportController | null>;
	onSelectBuilding: (selection: unknown) => void;
	onOpenSymbol: (uri: string) => void;
	onOpenEgoGraph: (target: { id: string; file?: string; uri?: string; label: string }) => void;
	onError: (message: string) => void;
}) {
	const hostRef = useRef<HTMLDivElement | null>(null);
	const callbacksRef = useRef({ onSelectBuilding, onOpenSymbol, onOpenEgoGraph, onError });
	callbacksRef.current = { onSelectBuilding, onOpenSymbol, onOpenEgoGraph, onError };

	useEffect(() => {
		const container = hostRef.current;
		if (!container) return;
		let ctrl: CityViewportController | null = null;
		try {
			ctrl = createCityViewport(container, {
				...options,
				capture: capture ? { graph: capture.graph, provenance: capture.provenance } : null,
				ruleOverlay: overlay,
				onSelectBuilding: (sel) => callbacksRef.current.onSelectBuilding(sel),
				onOpenSymbol: (node) => {
					const target = node.uri ?? node.file ?? node.id;
					if (target) callbacksRef.current.onOpenSymbol(target);
				},
				onOpenEgoGraph: (target) => callbacksRef.current.onOpenEgoGraph(target),
				onError: (err) => callbacksRef.current.onError(err.message),
			});
			controllerRef.current = ctrl;
		} catch (error) {
			callbacksRef.current.onError((error as Error).message);
		}
		return () => {
			controllerRef.current = null;
			ctrl?.dispose();
		};
	}, []);

	useEffect(() => {
		if (!controllerRef.current) return;
		controllerRef.current.setCapture(capture ? { graph: capture.graph, provenance: capture.provenance } : null);
	}, [capture, controllerRef]);

	useEffect(() => {
		controllerRef.current?.setRuleOverlay(overlay);
	}, [overlay, controllerRef]);

	useEffect(() => {
		controllerRef.current?.setOptions(options);
	}, [options, controllerRef]);

	return <div ref={hostRef} className="city-canvas-host" />;
}
