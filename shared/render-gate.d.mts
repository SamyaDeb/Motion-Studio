export declare function safeBrowserArgs(args: readonly string[], gatePort: number): string[];
export declare function isLoopback(host: string): boolean;
export interface RenderGate { readonly port: number; readonly refused: readonly string[]; unref(): void; close(): Promise<void> }
export declare function startRenderGate(isOwnPort: (port: number) => boolean): Promise<RenderGate>;
