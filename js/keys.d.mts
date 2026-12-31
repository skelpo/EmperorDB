export function newSecret(): Buffer
export function identity(secret: Uint8Array): { key: string; cert: string; pub: Buffer }
export function keyIn(certificate: Uint8Array | undefined): Buffer | null
export function written(b: Uint8Array): string
export function keyOf(text: string): Buffer | null
