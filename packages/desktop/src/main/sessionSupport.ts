import { PROTOCOL_VERSION, ProtocolMismatchError } from "@code-moniker/client";

export function nonEmptyRoots(roots: string[]): [string, ...string[]] {
	if (roots.length === 0) {
		throw new Error("Aucun dossier racine configuré pour l'espace de travail.");
	}
	return roots as [string, ...string[]];
}

export function nonEmptyBinaryCandidates(candidates: string[]): [string, ...string[]] {
	if (candidates.length === 0) {
		throw new Error("Aucun binaire code-moniker disponible.");
	}
	return candidates as [string, ...string[]];
}

export function protocolFaultMessage(error: ProtocolMismatchError): string {
	return error.direction === "daemon_older"
		? `Le démon actif utilise le protocole ${error.actual} alors que l'application attend ${PROTOCOL_VERSION}. Mettez à jour le binaire code-moniker puis reconnectez.`
		: `Le démon actif utilise le protocole ${error.actual}, plus récent que ${PROTOCOL_VERSION} attendu par l'application. Le démon a été laissé actif.`;
}
