import { spawn } from "node:child_process";
import { binaryCandidates } from "./paths";

export type CliOutcome =
	| { kind: "done"; code: number; stdout: string; stderr: string }
	| { kind: "missing"; tried: string }
	| { kind: "spawnError"; message: string };

export async function runCli(
	args: string[],
	options: { input?: string; cwd?: string; binaryOverride?: string | null; timeoutMs?: number } = {},
): Promise<CliOutcome> {
	const candidates = binaryCandidates(options.binaryOverride);
	for (const binary of candidates) {
		const result = await spawnOnce(binary, args, options);
		if (result.kind !== "missing") return result;
	}
	return { kind: "missing", tried: candidates.join(", ") };
}

function spawnOnce(
	binary: string,
	args: string[],
	options: { input?: string; cwd?: string; timeoutMs?: number },
): Promise<CliOutcome> {
	return new Promise((resolve) => {
		const child = spawn(binary, args, {
			cwd: options.cwd,
			stdio: ["pipe", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		let settled = false;
		const timer = options.timeoutMs
			? setTimeout(() => {
				if (settled) return;
				settled = true;
				child.kill();
				resolve({ kind: "spawnError", message: `Délai dépassé (${options.timeoutMs} ms)` });
			}, options.timeoutMs)
			: undefined;

		const finish = (outcome: CliOutcome) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			resolve(outcome);
		};

		child.on("error", (err: NodeJS.ErrnoException) => {
			if (err.code === "ENOENT") finish({ kind: "missing", tried: binary });
			else finish({ kind: "spawnError", message: err.message });
		});
		child.stdout.on("data", (chunk) => {
			stdout += chunk.toString();
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk.toString();
		});
		child.on("close", (code) => {
			finish({ kind: "done", code: code ?? 0, stdout, stderr });
		});
		child.stdin.end(options.input ?? "");
	});
}
