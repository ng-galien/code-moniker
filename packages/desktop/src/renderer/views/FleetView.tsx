import { useMemo, useState } from "react";
import type { ActiveWorkspaceSnapshot, FleetDaemonEntry } from "../../shared/protocol";
import { formatCount, formatInt, formatTimestamp } from "../../shared/status";
import { SearchInput, StateBadge } from "../components/Primitives";
import { Icon } from "../icons";

type SortKey = "workspaceRoot" | "pid" | "state" | "symbolsCount" | "generation";

export function FleetView({
	fleet,
	active,
	onSelect,
	onOpenFolder,
	onRefresh,
	onReconnect,
	onStop,
	onSaveBinary,
}: {
	fleet: FleetDaemonEntry[];
	active: ActiveWorkspaceSnapshot;
	onSelect: (root: string) => void;
	onOpenFolder: () => void;
	onRefresh: () => void;
	onReconnect: () => void;
	onStop: (root: string) => void;
	onSaveBinary: (path: string | null) => void;
}) {
	const [query, setQuery] = useState("");
	const [sortKey, setSortKey] = useState<SortKey>("workspaceRoot");
	const [sortAsc, setSortAsc] = useState(true);
	const [binaryInput, setBinaryInput] = useState(active.binaryPath ?? "");

	const rows = useMemo(() => {
		const needle = query.trim().toLowerCase();
		const filtered = needle
			? fleet.filter(
				(e) =>
					e.workspaceRoot.toLowerCase().includes(needle) ||
					String(e.pid).includes(needle) ||
					e.endpoint.includes(needle),
			)
			: fleet;
		return filtered.toSorted((a, b) => {
			let cmp = 0;
			if (sortKey === "workspaceRoot") cmp = a.workspaceRoot.localeCompare(b.workspaceRoot);
			else if (sortKey === "pid") cmp = a.pid - b.pid;
			else if (sortKey === "state") cmp = a.state.localeCompare(b.state);
			else if (sortKey === "symbolsCount") cmp = (a.symbolsCount ?? -1) - (b.symbolsCount ?? -1);
			else cmp = (a.generation ?? -1) - (b.generation ?? -1);
			return sortAsc ? cmp : -cmp;
		});
	}, [fleet, query, sortAsc, sortKey]);

	const toggleSort = (key: SortKey) => {
		if (sortKey === key) setSortAsc((v) => !v);
		else {
			setSortKey(key);
			setSortAsc(true);
		}
	};

	const activeCount = fleet.filter((e) => e.alive).length;
	const totalSymbols = fleet.reduce((sum, e) => sum + (e.symbolsCount ?? 0), 0);

	return (
		<div className="view-container">
			<div className="view-header">
				<h1 className="view-title">
					<Icon name="fleet" size={16} />
					<span>Flotte des Index</span>
					<span className="telemetry-item">{formatCount(activeCount, "démon actif", "démons actifs")}</span>
					{totalSymbols > 0 && (
						<span className="telemetry-item">{formatCount(totalSymbols, "symbole", "symboles")}</span>
					)}
				</h1>
				<div className="toolbar-group">
					<SearchInput
						value={query}
						onChange={setQuery}
						placeholder="Filtrer dépôt, PID…"
						ariaLabel="Filtrer les démons"
						width={160}
					/>
					<button type="button" className="btn btn-primary" onClick={onOpenFolder}>
						<Icon name="folder" size={16} />
						<span>Ouvrir…</span>
					</button>
					<button type="button" className="btn" aria-label="Actualiser" onClick={onRefresh}>
						<Icon name="refresh" size={16} />
						<span className="wide-only">Actualiser</span>
					</button>
					<button type="button" className="btn" aria-label="Reconnecter" onClick={onReconnect}>
						<Icon name="reconnect" size={16} />
						<span className="wide-only">Reconnecter</span>
					</button>
				</div>
			</div>

			{active.protocolFault && (
				<div className="banner error" role="alert">
					<Icon name="error" size={16} />
					<span>{active.protocolFault}</span>
				</div>
			)}

			<div className="table-wrap">
				<table className="dense-table">
					<thead>
						<tr>
							<th className="sortable" onClick={() => toggleSort("workspaceRoot")}>Dépôt racine</th>
							<th className="sortable" onClick={() => toggleSort("state")}>État</th>
							<th className="sortable" onClick={() => toggleSort("pid")}>PID</th>
							<th className="wide-only">Point d'accès</th>
							<th className="sortable" onClick={() => toggleSort("generation")}>Gén.</th>
							<th className="sortable" onClick={() => toggleSort("symbolsCount")}>Symboles</th>
							<th>Fichiers</th>
							<th>Réf.</th>
							<th className="wide-only">Version</th>
							<th>Actions</th>
						</tr>
					</thead>
					<tbody>
						{rows.length === 0 ? (
							<tr>
								<td colSpan={10} style={{ textAlign: "center", padding: 24, color: "var(--ink-muted)" }}>
									Aucun démon Code Moniker détecté sur la machine. Cliquez sur « Ouvrir… » pour indexer un projet.
								</td>
							</tr>
						) : (
							rows.map((entry) => (
								<tr key={entry.id} className={entry.isActive ? "selected" : undefined}>
									<td className="mono" style={{ maxWidth: 240 }} title={entry.workspaceRoot}>
										{entry.workspaceRoot}
									</td>
									<td>
										<StateBadge state={entry.state} />
									</td>
									<td className="mono">{entry.pid}</td>
									<td className="mono muted wide-only">{entry.endpoint}</td>
									<td className="mono" title={entry.capabilities?.join(", ") ?? ""}>
										{entry.generation !== undefined ? `gén. ${entry.generation}` : "—"}
									</td>
									<td className="mono num">
										{entry.symbolsCount !== undefined ? formatInt(entry.symbolsCount) : "—"}
									</td>
									<td className="mono num">
										{entry.filesCount !== undefined ? formatInt(entry.filesCount) : "—"}
									</td>
									<td className="mono num">
										{entry.referencesCount !== undefined ? formatInt(entry.referencesCount) : "—"}
									</td>
									<td className="mono wide-only" title={entry.heartbeatMs > 0 ? `Battement : ${formatTimestamp(entry.heartbeatMs)}` : undefined}>
										{entry.version ?? "—"}
									</td>
									<td>
										<div className="toolbar-group">
											<button
												type="button"
												className={entry.isActive ? "btn btn-chip active" : "btn btn-chip"}
												onClick={() => onSelect(entry.workspaceRoot)}
											>
												{entry.isActive ? "Actif" : "Basculer"}
											</button>
											<button
												type="button"
												className="btn btn-danger"
												style={{ height: 26, padding: "0 7px" }}
												onClick={() => onStop(entry.workspaceRoot)}
												title="Arrêter ce démon"
											>
												<Icon name="stop" size={16} />
												<span>Arrêter</span>
											</button>
										</div>
									</td>
								</tr>
							))
						)}
					</tbody>
				</table>
			</div>

			<div className="view-header border-top" style={{ paddingBlock: 6 }}>
				<div className="toolbar-group" style={{ flex: 1, minWidth: 0 }}>
					<span className="muted">Binaire <code className="mono">code-moniker</code> :</span>
					<input
						type="text"
						className="input mono"
						style={{ flex: 1, minWidth: 160, maxWidth: 340 }}
						value={binaryInput}
						placeholder="target/release/code-moniker ou PATH"
						onChange={(e) => setBinaryInput(e.target.value)}
					/>
					<button type="button" className="btn" onClick={() => onSaveBinary(binaryInput.trim() || null)}>
						<Icon name="save" size={16} />
						<span>Appliquer</span>
					</button>
				</div>
				<span className="muted mono src-sym-meta">
					Maj : {active.updatedAt}
				</span>
			</div>
		</div>
	);
}
