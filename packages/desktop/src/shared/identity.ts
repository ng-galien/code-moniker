// Identity paths are "/"-joined "kind:name" segments owned by the daemon.

export function segmentName(identity: string): string {
	const segment = identity.split("/").pop() ?? identity;
	const colon = segment.indexOf(":");
	return colon >= 0 ? segment.slice(colon + 1) : segment;
}

export function parentPrefix(identity: string): string {
	return identity.includes("/") ? identity.slice(0, identity.lastIndexOf("/")) : "";
}

export function ancestors(prefix: string): string[] {
	const segments = prefix ? prefix.split("/") : [];
	return segments.map((_, index) => segments.slice(0, index + 1).join("/"));
}

export function identityFromUri(uri: string): string {
	const scheme = uri.indexOf("://");
	if (scheme < 0) return uri;
	const rooted = uri.slice(scheme + 3);
	const separator = rooted.indexOf("/");
	return separator < 0 ? "" : rooted.slice(separator + 1);
}

export function baseName(filePath: string): string {
	const normalized = filePath.replace(/\\/g, "/");
	const index = normalized.lastIndexOf("/");
	return index >= 0 ? normalized.slice(index + 1) : normalized;
}
