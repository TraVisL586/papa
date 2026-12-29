let audio: AudioContext | undefined

function ringtoneAudio() {
  if (typeof AudioContext === 'undefined') return
  try {
    audio ??= new AudioContext()
    return audio
  } catch {
    return undefined
  }
}

export function enableRingtone() {
  const context = ringtoneAudio()
  if (context && context.state === 'suspended') {
    void context.resume().catch(() => {})
  }
}

export function playRingtone(onAudio: (audible: boolean) => void) {
  const context = ringtoneAudio()
  if (!context) {
    onAudio(false)
    return () => {}
  }
  const output = context.createGain()
  output.connect(context.destination)
  let timer: number | undefined
  function pulse() {
    for (const [frequency, offset] of [
      [520, 0],
      [660, 0.22],
    ]) {
      const wave = context!.createOscillator()
      const envelope = context!.createGain()
      const start = context!.currentTime + offset
      wave.frequency.value = frequency
      wave.connect(envelope).connect(output)
      envelope.gain.setValueAtTime(0, start)
      envelope.gain.linearRampToValueAtTime(0.13, start + 0.018)
      envelope.gain.exponentialRampToValueAtTime(0.001, start + 0.18)
      wave.start(start)
      wave.stop(start + 0.19)
      wave.onended = () => {
        wave.disconnect()
        envelope.disconnect()
      }
    }
  }
  function update() {
    window.clearInterval(timer)
    const audible = context!.state === 'running'
    onAudio(audible)
    if (!audible) return
    pulse()
    timer = window.setInterval(pulse, 1450)
  }
  context.addEventListener('statechange', update)
  update()
  return () => {
    window.clearInterval(timer)
    context.removeEventListener('statechange', update)
    output.disconnect()
  }
}
