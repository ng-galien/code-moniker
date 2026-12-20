import {
	Background,
	BackgroundVariant,
	BaseEdge,
	Controls,
	EdgeLabelRenderer,
	Handle,
	MarkerType,
	MiniMap,
	Position,
	ReactFlow,
	getBezierPath,
	type Edge,
	type EdgeProps,
	type Node,
	type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useEffect, useMemo, useRef, useState } from "react";
import { baseName } from "../../shared/identity";
import { parseCallableName } from "../../shared/parseCallable";
import type { SymbolGraphPayload, SymbolNeighborRecord, SymbolRecord } from "../../shared/protocol";
import type { RuleOverlayData } from "../../shared/ruleReport";
import { formatInt } from "../../shared/status";

type RelationGroup = "calls" | "data" | "types" | "references";

interface EgoCardData extends Record<string, unknown> {
	symbol: SymbolRecord;
	focus: boolean;
	direction: "focus" | "incoming" | "outgoing";
	selected: boolean;
	errors: number;
	warnings: number;
	onInspect: (uri: string) => void;
	onFocus: (uri: string) => void;
}

interface EgoEdgeData extends Record<string, unknown> {
	group: RelationGroup;
	label: string;
	inCycle: boolean;
}

function relationGroup(kinds: readonly string[]): RelationGroup {
	if (kinds.some((k) => k === "calls" || k === "method_call")) return "calls";
	if (kinds.some((k) => k === "reads" || k === "writes" || k === "instantiates")) return "data";
	if (kinds.some((k) => k === "uses_type" || k === "returns_type" || k === "extends" || k === "implements")) return "types";
	return "references";
}

function relationStroke(group: RelationGroup, inCycle: boolean): string {
	if (inCycle) return "#B42318";
	switch (group) {
		case "calls":
			return "#2563EB";
		case "data":
			return "#15803D";
		case "types":
			return "#334155";
		case "references":
			return "#64748B";
	}
}

function EgoNode({ data }: { data: EgoCardData }) {
	const parsed = parseCallableName(data.symbol.name);
	const cls = [
		"ego-card",
		data.focus ? "focus" : "",
		data.selected ? "selected" : "",
		data.errors > 0 ? "has-error" : "",
	].filter(Boolean).join(" ");

	return (
		<div className={cls}>
			<Handle type="target" position={Position.Left} />
			<div className="ego-card-header">
				<span className="ego-card-name" title={data.symbol.name}>
					{parsed.base}
				</span>
				{data.errors > 0 && (
					<span className="state-badge error">{formatInt(data.errors)} err.</span>
				)}
				{data.errors === 0 && data.warnings > 0 && (
					<span className="state-badge warn">{formatInt(data.warnings)} av.</span>
				)}
			</div>
			<div className="ego-card-meta">
				{data.symbol.kind} · {baseName(data.symbol.file)}
				{data.symbol.line_range ? `:${data.symbol.line_range[0]}` : ""}
			</div>
			<div className="ego-card-actions nodrag">
				<button type="button" onClick={() => data.onInspect(data.symbol.uri)}>
					Inspecter
				</button>
				{!data.focus && (
					<button type="button" onClick={() => data.onFocus(data.symbol.uri)}>
						Centrer
					</button>
				)}
			</div>
			<Handle type="source" position={Position.Right} />
		</div>
	);
}

function EgoEdge(props: EdgeProps) {
	const data = props.data as EgoEdgeData | undefined;
	const [edgePath, labelX, labelY] = getBezierPath({
		...props,
		curvature: 0.28,
	});
	const stroke = relationStroke(data?.group ?? "references", Boolean(data?.inCycle));
	return (
		<>
			<BaseEdge
				id={props.id}
				path={edgePath}
				markerEnd={props.markerEnd}
				style={{
					stroke,
					strokeWidth: data?.inCycle ? 2.4 : 1.6,
					strokeOpacity: props.selected || data?.inCycle ? 1 : 0.85,
				}}
			/>
			{data?.label && (
				<EdgeLabelRenderer>
					<span
						style={{
							position: "absolute",
							transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
							background: data.inCycle ? "#FEF3F2" : "#FFFFFF",
							border: `1px solid ${data.inCycle ? "#B42318" : "#CBD5E1"}`,
							color: data.inCycle ? "#B42318" : "#334155",
							borderRadius: 3,
							padding: "1px 5px",
							fontSize: "0.75rem",
							fontFamily: "var(--font-mono)",
							pointerEvents: "none",
						}}
					>
						{data.label}
					</span>
				</EdgeLabelRenderer>
			)}
		</>
	);
}

const NODE_TYPES = { egoCard: EgoNode };
const EDGE_TYPES = { egoEdge: EgoEdge };

function scoreNeighbor(row: SymbolNeighborRecord, focus: SymbolRecord): number {
	const base =
		row.kinds.some((k) => k === "calls" || k === "method_call") ? 100
			: row.kinds.some((k) => k === "writes") ? 90
				: row.kinds.some((k) => k === "reads") ? 80
					: row.kinds.some((k) => k === "uses_type" || k === "returns_type") ? 64
						: 32;
	const locality = row.symbol.file === focus.file ? 12 : 0;
	return base + Math.log2(row.count + 1) * 8 + locality;
}

export function EgoGraph({
	graph,
	selectedUri,
	overlay,
	enabledGroups,
	onInspect,
	onFocus,
}: {
	graph: SymbolGraphPayload;
	selectedUri: string | null;
	overlay?: RuleOverlayData;
	enabledGroups: Readonly<Record<RelationGroup, boolean>>;
	onInspect: (uri: string) => void;
	onFocus: (uri: string) => void;
}) {
	const flowRef = useRef<ReactFlowInstance<Node<EgoCardData>, Edge<EgoEdgeData>> | null>(null);
	const [fitToken, setFitToken] = useState(0);

	const { nodes, edges } = useMemo(() => {
		if (graph.focus.kind !== "symbol") return { nodes: [], edges: [] };
		const focus = graph.focus.symbol;
		const cyclePairs = new Set(
			(overlay?.cycleEdges ?? []).map((e) => `${e.source}\0${e.target}`),
		);
		const violFor = (s: SymbolRecord) => {
			const byUri = overlay?.violationsByUri[s.uri];
			const byFile = overlay?.violationsByFile[s.file.replace(/\\/g, "/")];
			return {
				errors: (byUri?.errors ?? 0) || (byFile?.errors ?? 0),
				warnings: (byUri?.warnings ?? 0) || (byFile?.warnings ?? 0),
			};
		};

		const callers = graph.callers
			.filter((n) => enabledGroups[relationGroup(n.kinds)])
			.toSorted((a, b) => scoreNeighbor(b, focus) - scoreNeighbor(a, focus))
			.slice(0, 14);
		const callees = graph.callees
			.filter((n) => enabledGroups[relationGroup(n.kinds)])
			.toSorted((a, b) => scoreNeighbor(b, focus) - scoreNeighbor(a, focus))
			.slice(0, 14);

		const nodeList: Node<EgoCardData>[] = [];
		const edgeList: Edge<EgoEdgeData>[] = [];
		const added = new Set<string>([focus.uri]);
		const focusViol = violFor(focus);

		nodeList.push({
			id: focus.uri,
			type: "egoCard",
			position: { x: 0, y: 0 },
			data: {
				symbol: focus,
				focus: true,
				direction: "focus",
				selected: selectedUri === focus.uri,
				errors: focusViol.errors,
				warnings: focusViol.warnings,
				onInspect,
				onFocus,
			},
		});

		const callerStartY = -((callers.length - 1) * 114) / 2;
		callers.forEach((entry, idx) => {
			const s = entry.symbol;
			if (!added.has(s.uri)) {
				added.add(s.uri);
				const v = violFor(s);
				nodeList.push({
					id: s.uri,
					type: "egoCard",
					position: { x: -340, y: callerStartY + idx * 114 },
					data: {
						symbol: s,
						focus: false,
						direction: "incoming",
						selected: selectedUri === s.uri,
						errors: v.errors,
						warnings: v.warnings,
						onInspect,
						onFocus,
					},
				});
			}
			const grp = relationGroup(entry.kinds);
			const inCycle = cyclePairs.has(`${s.uri}\0${focus.uri}`) || cyclePairs.has(`${s.file}\0${focus.file}`);
			edgeList.push({
				id: `in:${s.uri}->${focus.uri}`,
				type: "egoEdge",
				source: s.uri,
				target: focus.uri,
				markerEnd: { type: MarkerType.ArrowClosed, color: relationStroke(grp, inCycle) },
				data: { group: grp, label: `${entry.kinds[0] ?? "ref"} (${entry.count})`, inCycle },
			});
		});

		const calleeStartY = -((callees.length - 1) * 114) / 2;
		callees.forEach((entry, idx) => {
			const s = entry.symbol;
			if (!added.has(s.uri)) {
				added.add(s.uri);
				const v = violFor(s);
				nodeList.push({
					id: s.uri,
					type: "egoCard",
					position: { x: 340, y: calleeStartY + idx * 114 },
					data: {
						symbol: s,
						focus: false,
						direction: "outgoing",
						selected: selectedUri === s.uri,
						errors: v.errors,
						warnings: v.warnings,
						onInspect,
						onFocus,
					},
				});
			}
			const grp = relationGroup(entry.kinds);
			const inCycle = cyclePairs.has(`${focus.uri}\0${s.uri}`) || cyclePairs.has(`${focus.file}\0${s.file}`);
			edgeList.push({
				id: `out:${focus.uri}->${s.uri}`,
				type: "egoEdge",
				source: focus.uri,
				target: s.uri,
				markerEnd: { type: MarkerType.ArrowClosed, color: relationStroke(grp, inCycle) },
				data: { group: grp, label: `${entry.kinds[0] ?? "ref"} (${entry.count})`, inCycle },
			});
		});

		return { nodes: nodeList, edges: edgeList };
	}, [enabledGroups, graph, onFocus, onInspect, overlay, selectedUri]);

	useEffect(() => {
		setFitToken((t) => t + 1);
	}, [graph]);

	useEffect(() => {
		if (!flowRef.current || nodes.length === 0) return;
		const id = requestAnimationFrame(() => {
			void flowRef.current?.fitView({ padding: 0.16, maxZoom: 1.05, duration: 150 });
		});
		return () => cancelAnimationFrame(id);
	}, [fitToken, nodes.length]);

	return (
		<div className="ego-flow-wrap">
			<ReactFlow
				nodes={nodes}
				edges={edges}
				nodeTypes={NODE_TYPES}
				edgeTypes={EDGE_TYPES}
				onInit={(instance) => {
					flowRef.current = instance;
				}}
				minZoom={0.25}
				maxZoom={1.7}
				nodesConnectable={false}
				deleteKeyCode={null}
				fitView
			>
				<Background variant={BackgroundVariant.Dots} gap={18} size={1} color="#CBD5E1" />
				<Controls showInteractive={false} />
				<MiniMap
					pannable
					zoomable
					nodeColor={(node) => {
						const d = node.data as EgoCardData;
						if (d.errors > 0) return "#B42318";
						if (d.focus) return "#2563EB";
						return "#64748B";
					}}
					style={{ background: "#FFFFFF", border: "1px solid #CBD5E1" }}
				/>
			</ReactFlow>
		</div>
	);
}
