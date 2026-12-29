import type { Notice } from './InboxPage'

export function freshNotices(items: Notice[], seen: Set<string> | undefined) {
  if (!seen) return [] // Loading old history is never a new interruption.
  const paths = new Set<string>()
  return items.filter((item) => {
    if (
      seen.has(item.id) ||
      item.caseKind === 'demo' ||
      item.presentation?.hidden ||
      item.presentation?.status === 'closed' ||
      paths.has(item.path)
    )
      return false
    paths.add(item.path)
    return true
  })
}

let context: AudioContext | undefined
const preference = 'papa-notice-sound'
export function soundEnabled() {
  try {
    return localStorage.getItem(preference) === 'on'
  } catch {
    return false
  }
}
export async function setSound(enabled: boolean) {
  if (enabled) {
    context ??= new AudioContext()
    await context.resume()
    if (context.state !== 'running') throw new Error('audio_not_running')
  }
  try {
    localStorage.setItem(preference, enabled ? 'on' : 'off')
  } catch {
    /* memory-only status is still reported by caller */
  }
  if (!enabled && context?.state === 'running') await context.suspend()
  window.dispatchEvent(new Event('papa-sound-change'))
}
export function chime() {
  if (!soundEnabled() || context?.state !== 'running') return false
  const oscillator = context.createOscillator(),
    gain = context.createGain()
  oscillator.frequency.value = 660
  gain.gain.setValueAtTime(0, context.currentTime)
  gain.gain.linearRampToValueAtTime(0.06, context.currentTime + 0.02)
  gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.3)
  oscillator.connect(gain)
  gain.connect(context.destination)
  oscillator.start()
  oscillator.stop(context.currentTime + 0.32)
  oscillator.onended = () => {
    oscillator.disconnect()
    gain.disconnect()
  }
  return true
}
