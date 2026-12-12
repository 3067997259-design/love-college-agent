export function createInputGate(): {
  authorize<T extends { id: string }>(root: string, message: T): T
  accepts(root: string, messages: readonly unknown[], incoming: (message: unknown) => boolean): boolean
  filter(root: string, messages: unknown[], incoming: (message: unknown) => boolean): boolean
  clear(root: string): void
}
