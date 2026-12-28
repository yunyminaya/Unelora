export interface LendingGrant { enabled: boolean; computer: boolean; terminal: boolean; folders: { id: string; name: string; path: string; write: boolean }[] }
export interface SharedResult { isError?: boolean; content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] }
/** Security: checks the grant again on the lending computer, whatever the server already allowed. */
export function executeSharedOperation(grant: LendingGrant, operation: unknown, signal: AbortSignal, cua?: unknown, lentMcp?: unknown): Promise<SharedResult>;
