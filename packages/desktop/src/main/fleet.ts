import { watch, existsSync, mkdirSync, type FSWatcher } from "node:fs";
import { ProtocolMismatchError, type DaemonRegistryEntry } from "@code-moniker/client";
import { NodeDaemonRuntime } from "@code-moniker/client/node";
import type { FleetDaemonEntry } from "../shared/protocol";
import { workspacePhaseToUiState } from "../shared/status";
import { protocolFaultMessage } from "./sessionSupport";

// Watches all Code Moniker daemons registered on the machine and probes their
// live workspace status read-only (never terminates or alters unrelated daemons).
export class FleetWatcher {
	private watcher?: FSWatcher;
	private pollTimer?: NodeJS.Timeout;
	private debounceTimer?: NodeJS.Timeout;
	private cache = new Map<string, Partial<FleetDaemonEntry>>();
	private probing = false;

	constructor(
		private readonly runtime: NodeDaemonRuntime,
		private readonly onUpdate: () => void,
	) {}

	start(): void {
		try {
			if (!existsSync(this.runtime.registryDirectory)) {
				mkdirSync(this.runtime.registryDirectory, { recursive: true });
			}
			this.watcher = watch(this.runtime.registryDirectory, () => {
				this.scheduleRefresh();
			});
		} catch {
			// Directory watching may fail on restricted filesystems; polling covers it.
		}
		this.pollTimer = setInterval(() => {
			void this.probeAll();
		}, 5_000);
		this.pollTimer.unref?.();
		void this.probeAll();
	}

	dispose(): void {
		this.watcher?.close();
		this.watcher = undefined;
		if (this.pollTimer) clearInterval(this.pollTimer);
		if (this.debounceTimer) clearTimeout(this.debounceTimer);
	}

	snapshot(activeRoot: string | null): FleetDaemonEntry[] {
		const entries = this.runtime.listDaemons();
		return entries
			.filter(
				(entry) =>
					this.runtime.daemonProcessAlive(entry.pid) ||
					(activeRoot !== null && this.runtime.entryMatchesRoots(entry, [activeRoot])),
			)
			.map((entry) => this.toFleetEntry(entry, activeRoot));
	}

	async probeAll(): Promise<void> {
		if (this.probing) return;
		this.probing = true;
		try {
			const entries = this.runtime.listDaemons();
			const liveIds = new Set<string>();
			await Promise.all(entries.map(async (entry) => {
				const id = entryKey(entry);
				liveIds.add(id);
				const alive = this.runtime.daemonProcessAlive(entry.pid);
				if (!alive) {
					this.cache.set(id, {
						state: "Échec",
						lastError: `Processus PID ${entry.pid} arrêté`,
					});
					return;
				}
				let client;
				try {
					client = await this.runtime.connect(entry, {
						clientName: "code-moniker-desktop-fleet",
						timeoutMs: 1_500,
					});
					const status = await client.workspace.status({ consistency: "stale_ok" });
					const stats = status as unknown as {
						phase?: string;
						generation?: unknown;
						files?: number;
						symbols?: number;
						references?: number;
						summary?: { files?: number; symbols?: number; references?: number };
					};
					this.cache.set(id, {
						phase: stats.phase,
						state: workspacePhaseToUiState("connected", stats.phase, false),
						generation: extractRevision(stats.generation),
						filesCount: stats.files ?? stats.summary?.files,
						symbolsCount: stats.symbols ?? stats.summary?.symbols,
						referencesCount: stats.references ?? stats.summary?.references,
						capabilities: [...client.capabilities.queries],
						protocolFault: undefined,
						lastError: undefined,
					});
				} catch (error) {
					if (error instanceof ProtocolMismatchError) {
						this.cache.set(id, {
							state: "Protocole incompatible",
							protocolFault: protocolFaultMessage(error),
							lastError: protocolFaultMessage(error),
						});
					} else {
						this.cache.set(id, {
							state: "Inconcluant",
							lastError: (error as Error).message,
						});
					}
				} finally {
					client?.close();
				}
			}));
			for (const id of [...this.cache.keys()]) {
				if (!liveIds.has(id)) this.cache.delete(id);
			}
			this.onUpdate();
		} finally {
			this.probing = false;
		}
	}

	private scheduleRefresh(): void {
		if (this.debounceTimer) clearTimeout(this.debounceTimer);
		this.debounceTimer = setTimeout(() => {
			void this.probeAll();
		}, 250);
	}

	private toFleetEntry(entry: DaemonRegistryEntry, activeRoot: string | null): FleetDaemonEntry {
		const id = entryKey(entry);
		const alive = this.runtime.daemonProcessAlive(entry.pid);
		const fresh = this.runtime.daemonClaimFresh(entry);
		const cached = this.cache.get(id);
		const isActive =
			activeRoot !== null && this.runtime.entryMatchesRoots(entry, [activeRoot]);
		return {
			id,
			workspaceRoot: entry.workspace_root,
			workspaceRoots: [...entry.workspace_roots],
			endpoint: entry.endpoint,
			pid: entry.pid,
			alive,
			fresh,
			version: entry.build?.version,
			fingerprint: entry.build?.fingerprint,
			heartbeatMs: entry.heartbeat_unix_ms ?? 0,
			state: cached?.state ?? (alive ? (fresh ? "Chargement" : "Inconcluant") : "Échec"),
			phase: cached?.phase,
			generation: cached?.generation,
			symbolsCount: cached?.symbolsCount,
			filesCount: cached?.filesCount,
			referencesCount: cached?.referencesCount,
			capabilities: cached?.capabilities,
			protocolFault: cached?.protocolFault,
			lastError: cached?.lastError,
			isActive,
		};
	}
}

function entryKey(entry: DaemonRegistryEntry): string {
	return `${entry.pid}:${entry.token}`;
}

function extractRevision(generation: unknown): number | undefined {
	if (typeof generation === "number") return generation;
	if (generation && typeof generation === "object" && "revision" in generation) {
		const rev = (generation as { revision?: unknown }).revision;
		return typeof rev === "number" ? rev : undefined;
	}
	return undefined;
}
