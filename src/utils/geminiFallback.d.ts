export type GeminiFallbackTarget = "key" | "model" | "stop";

export function geminiFallbackTarget(status: number): GeminiFallbackTarget;
