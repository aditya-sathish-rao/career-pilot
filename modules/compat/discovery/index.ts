export function available(channel: string): boolean {
  return channel === 'native' || channel === 'manual'
}
