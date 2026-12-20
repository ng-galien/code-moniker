import { EventEmitter } from "node:events";
import {
	CodeMonikerClient,
	DaemonRpcError,
	ProtocolMismatchError,
	type CapabilitySet,
	type DaemonRegistryEntry,
	type Query,
	type QueryOptions,
	type QueryResponse,
	type RpcSubscription,
	type WorkspaceEventDto,
	type WorkspacePhase,
	type WorkspaceStatus,
} from "@code-moniker/client";
import { NodeDaemonRuntime, type OwnedDaemon } from "@code-moniker/client/node";
import { binaryCandidates } from "./paths";
import { nonEmptyBinaryCandidates, nonEmptyRoots, protocolFaultMessage } from "./sessionSupport";

export type DaemonConnectionStatus = "disconnected" | "connecting" | "connected" | "error";
export type ConsistencyMode = "fresh" | "hybrid" | "current";

const HYBRID_REFRESH_DEBOUNCE_MS = 300;
const RECONNECT_DELAY_MS = 500;

export class DaemonSession extends EventEmitter {
	private rpc?: CodeMonikerClient;
	private subscription?: RpcSubscription;
	private connecting?: Promise<boolean>;
	private hybridRefresh?: NodeJS.Timeout;
	private reconnectTimer?: NodeJS.Timeout;
	private reconnectEnabled = false;
	private disposed = false;
	private shuttingDown = false;
	private ownedDaemon?: OwnedDaemon;
	private binaryOverride?: string | null;

	connectionStatus: DaemonConnectionStatus = "disconnected";
	workspacePhase?: WorkspacePhase;
	lastError?: string;
	protocolFault?: string;
	endpoint?: string;
	pid?: number;
	generation?: number;
	capabilities?: CapabilitySet;
	consistency: ConsistencyMode = "hybrid";
	readonly workspaceRoots: string[];

	constructor(
		readonly runtime: NodeDaemonRuntime,
		roots: string[],
		options: { binaryOverride?: string | null; consistency?: ConsistencyMode } = {},
	) {
		super();
		this.workspaceRoots = roots;
		this.binaryOverride = options.binaryOverride;
		if (options.consistency) this.consistency = options.consistency;
	}

	setBinaryOverride(binaryPath: string | null): void {
		this.binaryOverride = binaryPath;
	}

	get client(): CodeMonikerClient | undefined {
		return this.rpc;
	}

	get ready(): boolean {
		return (
			this.connectionStatus === "connected" &&
			(this.workspacePhase === "ready" || this.workspacePhase === "refreshing")
		);
	}

	supportsQuery(name: string): boolean {
		return this.capabilities?.queries.includes(name) ?? false;
	}

	connectOrStart(options?: { retryFault?: boolean }): Promise<boolean> {
		if (this.disposed || this.shuttingDown) return Promise.resolve(false);
		if (options?.retryFault) this.protocolFault = undefined;
		if (this.protocolFault) {
			this.lastError = this.protocolFault;
			this.setConnectionStatus("error");
			return Promise.resolve(false);
		}
		this.reconnectEnabled = true;
		if (this.connecting) return this.connecting;
		if (this.rpc) return Promise.resolve(true);
		this.connecting = this.doConnect().finally(() => {
			this.connecting = undefined;
		});
		return this.connecting;
	}

	async query(query: Query, options?: QueryOptions): Promise<QueryResponse> {
		if (!this.rpc) throw new Error("Démon non connecté.");
		const queryOptions: QueryOptions = {
			...options,
			consistency:
				options?.consistency ??
				(this.consistency === "fresh" ? "refresh_if_stale" : "stale_ok"),
		};
		try {
			const response = await this.rpc.query(query, queryOptions);
			this.noteGeneration(response.generation);
			return response;
		} catch (error) {
			if (!isStaleError(error)) throw error;
			const response = await this.rpc.query(query, {
				...queryOptions,
				consistency: "refresh_if_stale",
			});
			this.noteGeneration(response.generation);
			return response;
		}
	}

	async workspaceStatus(): Promise<WorkspaceStatus | undefined> {
		const response = await this.query({ op: "workspace_status" });
		return response.result.kind === "workspace_status"
			? (response.result.data as WorkspaceStatus)
			: undefined;
	}

	async refresh(): Promise<void> {
		if (this.rpc) {
			await this.rpc.command({ op: "workspace_refresh" });
		}
	}

	async stop(): Promise<void> {
		this.shuttingDown = true;
		this.reconnectEnabled = false;
		this.clearReconnectTimer();
		try {
			await this.connecting;
			const entry = this.runtime.findDaemon(this.workspaceRoots);
			if (!entry) {
				if (this.ownedDaemon) await this.runtime.stopOwned(this.ownedDaemon);
				return;
			}
			try {
				await this.runtime.stop(entry);
			} catch (error) {
				if (!this.ownedDaemon) throw error;
				await this.runtime.stopOwned(this.ownedDaemon);
			}
		} finally {
			this.clearOwnership();
			this.teardown();
			this.setConnectionStatus("disconnected");
			this.shuttingDown = false;
		}
	}

	async shutdownOwned(): Promise<void> {
		this.disposed = true;
		this.shuttingDown = true;
		this.reconnectEnabled = false;
		this.clearReconnectTimer();
		try {
			await this.connecting;
			if (this.ownedDaemon) {
				await this.runtime.stopOwned(this.ownedDaemon);
			}
		} finally {
			this.clearOwnership();
			this.teardown();
			this.setConnectionStatus("disconnected");
			this.shuttingDown = false;
		}
	}

	dispose(): void {
		this.disposed = true;
		this.reconnectEnabled = false;
		this.clearReconnectTimer();
		this.teardown();
		this.removeAllListeners();
	}

	private async doConnect(): Promise<boolean> {
		if (this.workspaceRoots.length === 0) return false;
		this.setConnectionStatus("connecting");
		try {
			let entry = this.runtime.findDaemon(this.workspaceRoots);
			let launched: OwnedDaemon | undefined;
			if (!entry) {
				launched = await this.runtime.launch(this.daemonLaunchOptions());
				this.ownedDaemon = launched;
				entry = launched.entry;
			}
			this.noteOwnership(entry, launched);
			this.ensureActive();
			let rpc: CodeMonikerClient;
			try {
				rpc = await this.connectEntry(entry);
			} catch (error) {
				if (error instanceof ProtocolMismatchError && error.direction !== "daemon_older") {
					throw error;
				}
				({ rpc, entry } = await this.relaunchAndReconnect(entry, error));
			}
			this.ensureActive();
			rpc.onDidClose(() => this.onConnectionClosed());
			this.rpc = rpc;
			this.capabilities = rpc.capabilities;
			this.endpoint = entry.endpoint;
			this.pid = entry.pid;
			this.subscription = await rpc.events.subscribe((event) => this.handleEvent(event));
			this.ensureActive();
			await this.syncWorkspaceStatus();
			this.ensureActive();
			return true;
		} catch (error) {
			if (this.disposed || this.shuttingDown) {
				this.teardown();
				this.setConnectionStatus("disconnected");
				return false;
			}
			if (error instanceof ProtocolMismatchError) {
				this.protocolFault = protocolFaultMessage(error);
			}
			this.lastError = (error as Error).message;
			this.teardown();
			this.setConnectionStatus("error");
			return false;
		}
	}

	private ensureActive(): void {
		if (this.disposed || this.shuttingDown) {
			throw new Error("Session démon en cours de fermeture.");
		}
	}

	// Recycle once on stale/older daemon; leave newer daemons untouched.
	private async relaunchAndReconnect(
		entry: DaemonRegistryEntry,
		error: unknown,
	): Promise<{ rpc: CodeMonikerClient; entry: DaemonRegistryEntry }> {
		this.ensureActive();
		let launched: OwnedDaemon;
		if (error instanceof ProtocolMismatchError) {
			launched = await this.runtime.restart(entry, this.daemonLaunchOptions());
		} else {
			const current = this.runtime.findDaemon(this.workspaceRoots);
			const sameFreshClaim =
				current?.pid === entry.pid &&
				current.token === entry.token &&
				this.runtime.daemonProcessAlive(current.pid) &&
				this.runtime.daemonClaimFresh(current);
			if (sameFreshClaim) {
				throw new Error(
					`Le démon enregistré (PID ${entry.pid}) pour ${entry.workspace_root} répond mal mais est actif : ${(error as Error).message}`,
				);
			}
			this.runtime.forgetDaemon(entry);
			launched = await this.runtime.launch(this.daemonLaunchOptions());
		}
		this.ownedDaemon = launched;
		const fresh = launched.entry;
		this.noteOwnership(fresh, launched);
		this.ensureActive();
		const rpc = await this.connectEntry(fresh);
		return { rpc, entry: fresh };
	}

	private daemonLaunchOptions() {
		return {
			workspaceRoots: nonEmptyRoots(this.workspaceRoots),
			binaryCandidates: nonEmptyBinaryCandidates(binaryCandidates(this.binaryOverride)),
			supervisorPid: process.pid,
			registrationTimeoutMs: 15_000,
		};
	}

	private connectEntry(entry: DaemonRegistryEntry): Promise<CodeMonikerClient> {
		return this.runtime.connect(entry, {
			clientName: "code-moniker-desktop",
		});
	}

	private noteOwnership(entry: DaemonRegistryEntry, launched: OwnedDaemon | undefined): void {
		if (launched !== undefined) {
			if (launched.process.pid === entry.pid && launched.entry.token === entry.token) {
				this.ownedDaemon = launched;
			} else {
				this.clearOwnership();
			}
			return;
		}
		if (
			this.ownedDaemon?.process.pid !== entry.pid ||
			this.ownedDaemon.entry.token !== entry.token
		) {
			this.clearOwnership();
		}
	}

	private clearOwnership(): void {
		this.ownedDaemon = undefined;
	}

	private async syncWorkspaceStatus(): Promise<void> {
		this.setWorkspacePhase("loading");
		this.setConnectionStatus("connected");
		this.ensureActive();
		const status = await this.workspaceStatus();
		this.ensureActive();
		if (status?.phase === "failed") {
			this.lastError = status.failure?.message ?? "Échec de l'indexation de l'espace de travail.";
		}
		if (status) {
			this.setWorkspacePhase(status.phase);
		}
	}

	private handleEvent(event: WorkspaceEventDto): void {
		this.noteGeneration(event.generation);
		if (event.kind === "refreshed") {
			this.generation = undefined;
			this.setWorkspacePhase("ready");
		}
		if (event.kind === "failed") {
			this.lastError = event.stale_summary ?? "Échec de l'indexation.";
			this.setWorkspacePhase("failed");
		}
		if (event.kind === "stale" && this.ready && this.consistency === "hybrid") {
			this.scheduleHybridRefresh();
		}
		this.emit("workspaceEvent", event);
	}

	private scheduleHybridRefresh(): void {
		if (this.hybridRefresh) return;
		this.hybridRefresh = setTimeout(() => {
			this.hybridRefresh = undefined;
			void this.refresh().catch(() => {});
		}, HYBRID_REFRESH_DEBOUNCE_MS);
	}

	private noteGeneration(generation: number | null | undefined): void {
		if (typeof generation === "number") {
			this.generation = generation;
		} else if (generation && typeof generation === "object" && "revision" in generation) {
			const rev = (generation as { revision?: unknown }).revision;
			if (typeof rev === "number") this.generation = rev;
		}
	}

	private onConnectionClosed(): void {
		this.teardown();
		this.setConnectionStatus("disconnected");
		if (!this.disposed && this.reconnectEnabled && !this.reconnectTimer) {
			this.reconnectTimer = setTimeout(() => {
				this.reconnectTimer = undefined;
				void this.connectOrStart();
			}, RECONNECT_DELAY_MS);
		}
	}

	private clearReconnectTimer(): void {
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = undefined;
		}
	}

	private teardown(): void {
		if (this.hybridRefresh) {
			clearTimeout(this.hybridRefresh);
			this.hybridRefresh = undefined;
		}
		this.subscription?.dispose();
		this.subscription = undefined;
		this.rpc?.close();
		this.rpc = undefined;
		this.endpoint = undefined;
		this.pid = undefined;
		this.generation = undefined;
		this.capabilities = undefined;
		this.workspacePhase = undefined;
	}

	private setConnectionStatus(status: DaemonConnectionStatus): void {
		this.connectionStatus = status;
		if (status !== "connected") this.workspacePhase = undefined;
		if (status !== "error") this.lastError = undefined;
		this.emit("status");
	}

	private setWorkspacePhase(phase: WorkspacePhase): void {
		this.workspacePhase = phase;
		if (phase !== "failed") this.lastError = undefined;
		this.emit("status");
	}
}

function isStaleError(error: unknown): boolean {
	return error instanceof DaemonRpcError && error.code === "workspace_stale";
}
