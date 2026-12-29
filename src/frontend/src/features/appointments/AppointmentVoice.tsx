import { useEffect, useId, useRef, useState } from 'react'
import { PapaMark } from '../../shared/ui/PapaMark'
import { post } from '../../shared/http'
import {
  hasAcknowledgeCue,
  hasRideCue,
  isAcknowledgeConfirmation,
  isAcknowledgeConfirmationPrompt,
  isRideBookingConfirmationPrompt,
  isRideConfirmation,
  voiceClarification,
  voiceInputIntent,
} from './voice-input-intent'
import { enableRingtone, playRingtone } from './ringtone'

export function canConfirmVoiceRide(
  intent: ReturnType<typeof voiceInputIntent> | undefined,
  priorIntent: ReturnType<typeof voiceInputIntent> | undefined,
  confirmationQuestion: string,
  confirmationId: string | undefined,
  rawInput = '',
): confirmationId is string {
  return Boolean(
    confirmationId &&
    intent &&
    isRideBookingConfirmationPrompt(confirmationQuestion) &&
    isRideConfirmation(intent, priorIntent, confirmationQuestion, rawInput),
  )
}

export function canConfirmVoiceAcknowledge(
  intent: ReturnType<typeof voiceInputIntent> | undefined,
  priorIntent: ReturnType<typeof voiceInputIntent> | undefined,
  confirmationQuestion: string,
  confirmationId: string | undefined,
): confirmationId is string {
  return Boolean(
    confirmationId &&
    intent &&
    isAcknowledgeConfirmationPrompt(confirmationQuestion) &&
    isAcknowledgeConfirmation(intent, priorIntent, confirmationQuestion),
  )
}

export type VoiceAction = 'self' | 'ride' | 'acknowledge' | 'other' | 'cancel'
type ConfirmableVoiceAction = 'ride' | 'acknowledge'
type TranscriptLine = { speaker: 'PAPA' | 'Bạn'; text: string }
type Proposal = { action: VoiceAction; detail?: string; confirmationId?: string }
type LiveMessage = {
  setupComplete?: object
  serverContent?: {
    inputTranscription?: { text?: string; finished?: boolean }
    interimInputTranscription?: { text?: string }
    outputTranscription?: { text?: string }
    modelTurn?: { parts?: { inlineData?: { data?: string } }[] }
    interrupted?: boolean
    turnComplete?: boolean
  }
  toolCall?: { functionCalls?: { id?: string; name?: string; args?: { action?: VoiceAction } }[] }
  toolCallCancellation?: { ids?: string[] }
}

const socketEndpoint =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained'
const voiceDisclosure =
  'Trong cuộc gọi với trợ lý AI, Gemini Live xử lý âm thanh từ micro và thông tin cuộc hẹn để trả lời bạn.'
const eventTimeFormatter = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
})

export function AppointmentVoice({
  caseId,
  version,
  eventTitle,
  eventStartAt,
  eventLocation,
  allowed,
  invitation,
  ringUntil,
  choiceExpiresAt,
  enabled,
  autoRing,
  onDecline,
  onAnswer,
  onDecision,
  onClose,
}: {
  caseId: string
  version: number
  eventTitle?: string
  eventStartAt?: string | null
  eventLocation?: string
  allowed: VoiceAction[]
  invitation: boolean
  enabled: boolean
  ringUntil: string | null
  choiceExpiresAt: string | null
  autoRing: boolean
  onDecline: () => Promise<boolean>
  onAnswer: (appointment?: import('./Appointment').Appointment, answered?: boolean) => void
  onDecision: (proposal: Proposal, confirmed: boolean) => Promise<boolean>
  onClose?: (outcome?: string) => void
}) {
  const [phase, setPhase] = useState<'idle' | 'opening' | 'live' | 'ending'>('idle')
  const [caption, setCaption] = useState({ user: '', bot: '' })
  const [transcript, setTranscript] = useState<TranscriptLine[]>([])
  const [message, setMessage] = useState('')
  const [dismissed, setDismissed] = useState(false)
  const [visible, setVisible] = useState(false)
  const [audible, setAudible] = useState(false)
  const [declining, setDeclining] = useState(false)
  const [ringError, setRingError] = useState('')
  const [seconds, setSeconds] = useState(0)
  const [startedAt, setStartedAt] = useState(0)
  const [elapsed, setElapsed] = useState(0)
  const [muted, setMuted] = useState(false)
  const mutedRef = useRef(false)
  const resumeSilence = useRef<() => void>(() => {})
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const disclosureId = useId()
  const ringUntilMs = ringUntil ? Date.parse(ringUntil) : NaN
  const ringing =
    invitation &&
    enabled &&
    !dismissed &&
    phase === 'idle' &&
    Boolean(Number.isFinite(ringUntilMs) && ringUntilMs > Date.now())
  const ringingDialog = useRef(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (ringing && autoRing) {
      ringingDialog.current = true
      setVisible(true)
    } else if (!ringing && phase === 'idle' && ringingDialog.current) {
      ringingDialog.current = false
      setVisible(false)
      onCloseRef.current?.()
    }
  }, [ringing, autoRing, phase])

  useEffect(() => {
    if (!ringing || !visible || !Number.isFinite(ringUntilMs)) return
    const tick = () => setSeconds(Math.max(0, Math.ceil((ringUntilMs - Date.now()) / 1000)))
    tick()
    const timer = window.setInterval(tick, 250)
    const stop = playRingtone(setAudible)
    return () => {
      window.clearInterval(timer)
      stop()
    }
  }, [ringing, visible, ringUntilMs])

  useEffect(() => {
    const panel = dialog.current
    if (!panel) return
    if (visible && panel.isConnected && !panel.open) panel.showModal()
    if (!visible && panel.open) panel.close()
  }, [visible])

  useEffect(() => {
    if (!startedAt || (phase !== 'live' && phase !== 'ending')) return
    const tick = () => setElapsed(Math.floor((Date.now() - startedAt) / 1000))
    tick()
    const timer = window.setInterval(tick, 500)
    return () => window.clearInterval(timer)
  }, [startedAt, phase])

  const transcriptRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const log = transcriptRef.current
    if (log) log.scrollTop = log.scrollHeight
  }, [caption, transcript])

  const closeRef = useRef<() => void>(() => {})
  const liveVersion = useRef(version)
  useEffect(() => () => closeRef.current(), [])

  useEffect(() => {
    if ((phase !== 'opening' && phase !== 'live') || (enabled && liveVersion.current === version))
      return
    closeRef.current()
    setPhase('idle')
    setCaption({ user: '', bot: '' })
    setMessage('Cuộc hẹn vừa thay đổi. Bạn có thể xem thông tin mới trong chat.')
  }, [enabled, phase, version])

  useEffect(() => {
    const expiresAtMs = choiceExpiresAt ? Date.parse(choiceExpiresAt) : NaN
    if (phase === 'idle' || !Number.isFinite(expiresAtMs)) return
    const timer = window.setTimeout(
      () => {
        closeRef.current()
        setPhase('idle')
        setVisible(false)
        const outcome = allowed.includes('ride')
          ? 'Đã quá giờ nên xuất phát. Bạn có thể xem phương án tiếp theo trong chat.'
          : 'Cuộc hẹn đã đến giờ bắt đầu. Bạn có thể xem thông tin trong chat.'
        setMessage(outcome)
        setCaption({ user: '', bot: '' })
        onCloseRef.current?.(outcome)
      },
      Math.max(0, expiresAtMs - Date.now()),
    )
    return () => window.clearTimeout(timer)
  }, [phase, choiceExpiresAt, allowed])

  async function start() {
    if (phase !== 'idle' || !enabled) return
    const wasRinging = ringing
    liveVersion.current = version
    setPhase('opening')
    ringingDialog.current = false
    setVisible(true)
    setDismissed(true)
    setElapsed(0)
    setStartedAt(0)
    setMuted(false)
    mutedRef.current = false
    setMessage('')
    setRingError('')
    setTranscript([])

    let context: AudioContext | undefined
    let stream: MediaStream | undefined
    let socket: WebSocket | undefined
    let input: AudioWorkletNode | undefined
    let stopTimer: number | undefined
    let silenceTimer: number | undefined
    let toolTimer: number | undefined
    let waitingTool: string | undefined
    let pendingToolAction: ConfirmableVoiceAction | undefined
    let heldTool: string | undefined
    let heldToolAction: ConfirmableVoiceAction | undefined
    let silencePrompted = false
    let closed = false
    let started = false
    let ending = false
    let closingAudio = false
    let decisionSaved = false
    let savedOutcomeText = ''
    let confirmationId: string | undefined
    let inputHandled = false
    let lastTurnAckCue = false
    let lastTurnRideCue = false
    let clarification: string | undefined
    let intent: ReturnType<typeof voiceInputIntent> | undefined
    let priorIntent: ReturnType<typeof voiceInputIntent> | undefined
    let nextAudio = 0
    let inputText = ''
    let outputText = ''
    let previousBot = ''
    let confirmationQuestion = ''
    let speakingAgain = false
    const activeAudio = new Set<AudioBufferSourceNode>()

    function stopAudio() {
      for (const source of activeAudio) {
        try {
          source.stop()
        } catch {
          /* Already finished. */
        }
      }
      activeAudio.clear()
      nextAudio = 0
    }

    function cleanup() {
      if (closed) return
      closed = true
      window.clearTimeout(stopTimer)
      window.clearTimeout(silenceTimer)
      window.clearTimeout(toolTimer)
      input?.disconnect()
      stream?.getTracks().forEach((track) => track.stop())
      socket?.close()
      stopAudio()
      if (context && context.state !== 'closed') void context.close()
    }

    function end(outcome: string) {
      cleanup()
      setPhase('idle')
      setCaption({ user: '', bot: '' })
      setMessage(outcome)
      setVisible(false)
      setDismissed(true)
      onCloseRef.current?.(outcome)
    }

    function send(payload: object) {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload))
    }

    function sendToolResult(
      id: string,
      status: 'clarify' | 'saved' | 'confirm_on_card' | 'pending_confirmation',
    ) {
      send({
        toolResponse: {
          functionResponses: [{ id, name: 'suggest_decision', response: { status } }],
        },
      })
    }

    async function resolveDecisionTool() {
      const id = waitingTool
      const action = id ? pendingToolAction : heldToolAction
      const wasHeld = Boolean(!id && heldTool)
      waitingTool = undefined
      pendingToolAction = undefined
      window.clearTimeout(toolTimer)
      if (closed || ending || !action || (!id && !heldTool)) return
      heldTool = undefined
      heldToolAction = undefined

      const canConfirm =
        action === 'ride'
          ? allowed.includes('ride') &&
            canConfirmVoiceRide(
              intent,
              priorIntent,
              confirmationQuestion,
              confirmationId,
              inputText,
            )
          : canConfirmVoiceAcknowledge(intent, priorIntent, confirmationQuestion, confirmationId)

      if (!inputHandled || !canConfirm) {
        if (id) {
          sendToolResult(id, 'clarify')
        } else if (wasHeld && !clarification) {
          const promptText =
            action === 'ride'
              ? intent === 'ride'
                ? '[Ứng dụng: chưa đặt xe vì cần người dùng xác nhận ở lượt riêng. Hãy nêu điểm đón, điểm đến và hỏi rõ “Bạn xác nhận đặt xe chứ?”. Không gọi suggest_decision khi chưa có lời đồng ý tiếp theo.]'
                : '[Ứng dụng: chưa chốt đặt xe vì chưa có xác nhận rõ ràng từ người dùng. Hãy tiếp tục trả lời người dùng và giữ cuộc gọi, không tự kết thúc.]'
              : intent === 'acknowledge' || lastTurnAckCue
                ? '[Ứng dụng: chưa ghi nhận xác nhận vì cần người dùng xác nhận ở lượt riêng. Hãy nhắc lại tên và giờ cuộc hẹn rồi hỏi rõ “Bạn xác nhận tham dự cuộc hẹn này chứ?”. Không gọi suggest_decision khi chưa có lời đồng ý tiếp theo.]'
                : '[Ứng dụng: chưa ghi nhận xác nhận cuộc hẹn vì chưa có đồng ý rõ ràng từ người dùng. Hãy tiếp tục trả lời người dùng và giữ cuộc gọi, không tự kết thúc.]'
          send({ realtimeInput: { text: promptText } })
        }
        return
      }

      ending = true
      window.clearTimeout(silenceTimer)
      setPhase('ending')
      decisionSaved = await onDecision({ action, confirmationId }, true)
      if (closed) return
      closingAudio = true
      savedOutcomeText =
        action === 'ride'
          ? decisionSaved
            ? 'Đã xác nhận đặt xe.'
            : 'Hãy xác nhận đặt xe trong chat.'
          : decisionSaved
            ? 'Đã xác nhận tham dự cuộc hẹn.'
            : 'Hãy xác nhận cuộc hẹn trong chat.'
      if (id) {
        sendToolResult(id, decisionSaved ? 'saved' : 'confirm_on_card')
      } else {
        const feedbackText =
          action === 'ride'
            ? decisionSaved
              ? '[Ứng dụng đã xác nhận đặt xe. Mời người dùng xem trạng thái chuyến xe trong chat.]'
              : '[Ứng dụng cần xác nhận trên thẻ. Mời người dùng mở chat.]'
            : decisionSaved
              ? '[Ứng dụng đã ghi nhận bạn xác nhận tham dự cuộc hẹn. Hãy chào ngắn gọn và kết thúc cuộc gọi.]'
              : '[Ứng dụng chưa lưu được xác nhận. Mời người dùng xác nhận trong chat.]'
        send({ realtimeInput: { text: feedbackText } })
      }
      window.clearTimeout(stopTimer)
      stopTimer = window.setTimeout(() => end(savedOutcomeText), 7000)
    }

    function waitForToolTranscript() {
      window.clearTimeout(toolTimer)
      // Release the model's tool wait, but keep the operation pending until a finalized transcript.
      toolTimer = window.setTimeout(() => {
        if (!waitingTool) return
        const id = waitingTool
        const action = pendingToolAction
        waitingTool = undefined
        pendingToolAction = undefined
        heldTool = id
        heldToolAction = action
        sendToolResult(id, 'pending_confirmation')
      }, 700)
    }

    function waitForReply() {
      window.clearTimeout(silenceTimer)
      if (closed || ending || mutedRef.current) return
      const untilAudioEnds = Math.max(0, nextAudio - (context?.currentTime ?? 0)) * 1000
      silenceTimer = window.setTimeout(
        () => {
          if (closed || ending || mutedRef.current) return
          if (silencePrompted) {
            end('Bạn có thể tiếp tục trao đổi trong chat.')
            return
          }
          silencePrompted = true
          waitingTool = undefined
          pendingToolAction = undefined
          heldTool = undefined
          heldToolAction = undefined
          window.clearTimeout(toolTimer)
          priorIntent = undefined
          intent = undefined
          lastTurnAckCue = false
          lastTurnRideCue = false
          inputHandled = false
          send({
            realtimeInput: {
              text: '[Tín hiệu từ giao diện: người dùng chưa trả lời. Hỏi lại một câu ngắn, không chốt thay họ.]',
            },
          })
          silenceTimer = window.setTimeout(() => {
            if (!mutedRef.current) end('Bạn có thể tiếp tục trao đổi trong chat.')
          }, 25_000)
        },
        untilAudioEnds + (silencePrompted ? 20_000 : 15_000),
      )
    }
    resumeSilence.current = waitForReply

    function play(data: string) {
      if (!context) return
      const raw = Uint8Array.from(atob(data), (value) => value.charCodeAt(0))
      const pcm = new DataView(raw.buffer)
      const count = Math.floor(raw.byteLength / 2)
      if (!count) return
      const buffer = context.createBuffer(1, count, 24000)
      const channel = buffer.getChannelData(0)
      for (let i = 0; i < count; i++) channel[i] = pcm.getInt16(i * 2, true) / 32768
      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(context.destination)
      activeAudio.add(source)
      source.onended = () => {
        activeAudio.delete(source)
        source.disconnect()
      }
      const at = Math.max(context.currentTime, nextAudio)
      source.start(at)
      nextAudio = at + buffer.duration
    }

    closeRef.current = cleanup
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) throw new Error()
      context = new AudioContext()
      await context.resume()
      if (closed) return
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      })
      if (closed) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      const response = await fetch(
        `/api/appointments/cases/${caseId}/voice`,
        post({ version, invitation: wasRinging }),
      )
      if (!response.ok) throw new Error()
      const { token, model, appointment, confirmationId: capability } = await response.json()
      if (closed) return
      onAnswer(appointment, wasRinging)
      if (typeof token !== 'string' || typeof model !== 'string') throw new Error()
      confirmationId = typeof capability === 'string' ? capability : undefined
      await context.audioWorklet.addModule('/appointment-voice-input.js')
      if (closed) return
      input = new AudioWorkletNode(context, 'appointment-voice-input')
      const silent = context.createGain()
      silent.gain.value = 0
      context
        .createMediaStreamSource(stream)
        .connect(input)
        .connect(silent)
        .connect(context.destination)

      const address = new URL(socketEndpoint)
      address.searchParams.set('access_token', token)
      socket = new WebSocket(address.href)
      socket.binaryType = 'arraybuffer'
      stopTimer = window.setTimeout(
        () => end('Cuộc gọi đã hết thời gian. Bạn có thể xem thông tin trong chat.'),
        170_000,
      )

      socket.onopen = () => send({ setup: { model } })
      socket.onerror = () => {
        if (!closed) end('Mình chưa kết nối được cuộc gọi. Bạn có thể trao đổi trong chat.')
      }
      socket.onclose = () => {
        if (!closed) end('Cuộc gọi đã kết thúc. Bạn có thể xem thông tin trong chat.')
      }

      input.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
        if (!started || ending || mutedRef.current || !socket || socket.bufferedAmount > 256_000)
          return
        const base64 = btoa(String.fromCharCode(...new Uint8Array(data)))
        send({
          realtimeInput: {
            audio: { data: base64, mimeType: `audio/pcm;rate=${context!.sampleRate}` },
          },
        })
      }

      socket.onmessage = async ({ data }) => {
        if (closed) return
        try {
          const event: LiveMessage = JSON.parse(
            typeof data === 'string' ? data : new TextDecoder().decode(data),
          )
          if (event.setupComplete) {
            started = true
            setStartedAt(Date.now())
            setPhase('live')
            send({
              realtimeInput: {
                text: allowed.includes('ride')
                  ? 'Bắt đầu cuộc gọi. Hãy chào, nêu lý do gọi và hỏi người dùng muốn xử lý cuộc hẹn thế nào. Giờ đi khác giờ hẹn.'
                  : 'Bắt đầu cuộc gọi. Hãy chào, nhắc tên và giờ cuộc hẹn sắp đến cùng thông tin quan trọng rồi hỏi người dùng có xác nhận tham dự hay cần hỗ trợ gì không.',
              },
            })
          }

          const part = event.serverContent
          const cancelledTools = event.toolCallCancellation?.ids ?? []
          if (waitingTool && cancelledTools.includes(waitingTool)) {
            waitingTool = undefined
            pendingToolAction = undefined
            window.clearTimeout(toolTimer)
          }
          if (heldTool && cancelledTools.includes(heldTool)) {
            heldTool = undefined
            heldToolAction = undefined
          }
          if (part?.interrupted) stopAudio()

          const user = part?.inputTranscription?.text
          if (user || part?.interimInputTranscription?.text) {
            window.clearTimeout(silenceTimer)
            silencePrompted = false
          }
          if (user) {
            if (speakingAgain || !inputText) {
              const validBookingPrompt =
                allowed.includes('ride') && isRideBookingConfirmationPrompt(previousBot)
              const validAckPrompt = isAcknowledgeConfirmationPrompt(previousBot)
              const normalizedPrior =
                intent === 'affirm' && lastTurnRideCue
                  ? 'ride'
                  : intent === 'affirm' && lastTurnAckCue
                    ? 'acknowledge'
                    : (intent === 'affirm' || intent === 'unclear') &&
                        priorIntent === 'ride' &&
                        validBookingPrompt
                      ? 'ride'
                      : (intent === 'affirm' || intent === 'unclear') &&
                          priorIntent === 'acknowledge' &&
                          validAckPrompt
                        ? 'acknowledge'
                        : intent
              priorIntent =
                normalizedPrior === 'ride'
                  ? validBookingPrompt
                    ? 'ride'
                    : undefined
                  : normalizedPrior === 'acknowledge'
                    ? validAckPrompt
                      ? 'acknowledge'
                      : undefined
                    : normalizedPrior
              intent = undefined
              confirmationQuestion = validBookingPrompt || validAckPrompt ? previousBot : ''
              previousBot = ''
              inputText = ''
              lastTurnAckCue = false
              lastTurnRideCue = false
              speakingAgain = false
              inputHandled = false
              clarification = undefined
            }
            inputText = (inputText + user).slice(-300)
            const spokenIntent = voiceInputIntent(inputText)
            const nextClarification = voiceClarification(spokenIntent, {
              online: !allowed.includes('ride'),
            })
            if (nextClarification && !clarification) {
              stopAudio()
              outputText = ''
            }
            clarification = nextClarification
            if (waitingTool && !inputHandled) waitForToolTranscript()
          }

          let toolPromptedFollowUp = false
          if (
            !ending &&
            !inputHandled &&
            (part?.inputTranscription?.finished || part?.turnComplete) &&
            !speakingAgain &&
            inputText
          ) {
            inputHandled = true
            intent = voiceInputIntent(inputText)
            lastTurnRideCue = intent === 'affirm' && !confirmationQuestion && hasRideCue(inputText)
            lastTurnAckCue =
              intent === 'affirm' && !confirmationQuestion && hasAcknowledgeCue(inputText)
            if (intent === 'stop') {
              end('Đã kết thúc cuộc gọi theo yêu cầu.')
              return
            }
            if (waitingTool || heldTool) {
              const activeAction = waitingTool ? pendingToolAction : heldToolAction
              const canConfirm =
                activeAction === 'ride'
                  ? allowed.includes('ride') &&
                    canConfirmVoiceRide(
                      intent,
                      priorIntent,
                      confirmationQuestion,
                      confirmationId,
                      inputText,
                    )
                  : activeAction === 'acknowledge'
                    ? canConfirmVoiceAcknowledge(
                        intent,
                        priorIntent,
                        confirmationQuestion,
                        confirmationId,
                      )
                    : false
              if (!waitingTool && heldTool && !clarification && !canConfirm) {
                toolPromptedFollowUp = true
              }
              void resolveDecisionTool()
            }
          }

          if (!clarification && (!ending || closingAudio) && part?.outputTranscription?.text) {
            outputText = (outputText + part.outputTranscription.text).slice(-360)
          }
          if (part) {
            setCaption({
              user: part.interimInputTranscription?.text ?? (speakingAgain ? '' : inputText),
              bot: outputText,
            })
          }
          if (!clarification && (!ending || closingAudio) && !part?.interrupted) {
            for (const audio of part?.modelTurn?.parts ?? []) {
              if (audio.inlineData?.data) play(audio.inlineData.data)
            }
          }

          const question = part?.turnComplete && clarification
          if (part?.turnComplete) {
            const lines: TranscriptLine[] = []
            if (inputText && !speakingAgain) lines.push({ speaker: 'Bạn', text: inputText })
            if (outputText) lines.push({ speaker: 'PAPA', text: outputText })
            setTranscript((previous) => [...previous, ...lines].slice(-24))
            setCaption({ user: '', bot: '' })
            if (!question && !toolPromptedFollowUp) waitForReply()
            if (closingAudio && outputText) {
              window.clearTimeout(stopTimer)
              stopTimer = window.setTimeout(
                () => end(savedOutcomeText || 'Cuộc gọi đã kết thúc.'),
                Math.max(400, (nextAudio - (context?.currentTime ?? 0)) * 1000 + 350),
              )
            }
            if (outputText && !heldTool) previousBot = outputText
            speakingAgain = true
            outputText = ''
          }

          for (const call of event.toolCall?.functionCalls ?? []) {
            if (!call.id || call.name !== 'suggest_decision' || ending) continue
            const requestedAction = call.args?.action
            const supportedAction: ConfirmableVoiceAction | undefined =
              requestedAction === 'acknowledge'
                ? 'acknowledge'
                : requestedAction === 'ride' && allowed.includes('ride')
                  ? 'ride'
                  : undefined
            if (!supportedAction || waitingTool || heldTool) {
              sendToolResult(call.id, 'clarify')
              continue
            }
            waitingTool = call.id
            pendingToolAction = supportedAction
            if (inputHandled && !speakingAgain) void resolveDecisionTool()
            else waitForToolTranscript()
          }

          if (question && !ending) {
            clarification = undefined
            send({
              realtimeInput: {
                text:
                  '[Ứng dụng yêu cầu đọc đúng lời đáp sau. Chưa ghi nhận lựa chọn hoặc gọi tool.] ' +
                  question,
              },
            })
          }
        } catch {
          if (!closed) end('Cuộc gọi bị gián đoạn. Bạn có thể xem thông tin trong chat.')
        }
      }
      closeRef.current = cleanup
    } catch {
      if (!closed) end('Mình chưa mở được cuộc gọi. Bạn có thể trao đổi trong chat.')
    }
  }

  const callStatus =
    phase === 'opening'
      ? 'Đang kết nối…'
      : phase === 'ending'
        ? 'Đang xác nhận…'
        : phase === 'live'
          ? 'Cuộc gọi đang diễn ra'
          : ringing
            ? 'Cuộc gọi đến'
            : 'Cuộc gọi đã kết thúc'
  const duration = [Math.floor(elapsed / 60), elapsed % 60]
    .map((value) => String(value).padStart(2, '0'))
    .join(':')
  const formattedStart =
    eventStartAt && Number.isFinite(Date.parse(eventStartAt))
      ? eventTimeFormatter.format(new Date(eventStartAt))
      : null

  function hangUp() {
    closeRef.current()
    setDismissed(true)
    setPhase('idle')
    setCaption({ user: '', bot: '' })
    setMessage('Đã kết thúc cuộc gọi.')
  }

  function closeDialog() {
    const finalMessage = phase !== 'idle' ? 'Đã kết thúc cuộc gọi.' : message
    if (phase !== 'idle') hangUp()
    setDismissed(true)
    setVisible(false)
    onCloseRef.current?.(finalMessage)
  }

  async function decline() {
    if (declining) return
    setDeclining(true)
    setRingError('')
    try {
      if (await onDecline()) closeDialog()
      else setRingError('Mình chưa chuyển được sang chat. Bạn có thể thử lại.')
    } catch {
      setRingError('Mình chưa chuyển được sang chat. Bạn có thể thử lại.')
    } finally {
      setDeclining(false)
    }
  }

  return (
    <section
      id={'appointment-voice-' + caseId}
      className="appointment-voice"
      aria-label="Cuộc gọi PAPA"
    >
      <dialog
        ref={dialog}
        className="call-dialog"
        data-ringing={ringing || undefined}
        aria-labelledby={titleId}
        onCancel={(event) => {
          event.preventDefault()
          if (ringing) void decline()
          else closeDialog()
        }}
      >
        <header className="call-header">
          <span className="call-avatar" aria-hidden="true">
            <PapaMark size={38} />
          </span>
          <div>
            <h2 id={titleId}>PAPA</h2>
            <p role="status">{callStatus}</p>
          </div>
          {(startedAt > 0 || phase === 'opening') && (
            <time className="call-duration" aria-label="Thời lượng cuộc gọi">
              {duration}
            </time>
          )}
        </header>
        {eventTitle && (
          <div className="call-event">
            <strong>{eventTitle}</strong>
            {(formattedStart || eventLocation) && (
              <span>{[formattedStart, eventLocation].filter(Boolean).join(' · ')}</span>
            )}
          </div>
        )}
        {ringing && (
          <>
            <p id={disclosureId}>
              <small>{voiceDisclosure}</small>
            </p>
            <p className="call-countdown">Tự chuyển sang chat sau {seconds} giây.</p>
          </>
        )}
        {!ringing && (phase !== 'idle' || transcript.length > 0) && (
          <div ref={transcriptRef} className="call-transcript" aria-label="Bản chép lời trực tiếp">
            {transcript.length === 0 && !caption.bot && !caption.user && (
              <p>Đang chờ bản chép lời…</p>
            )}
            {transcript.map(({ speaker, text }, index) => (
              <p key={index}>
                <strong>{speaker}</strong> {text}
              </p>
            ))}
            {caption.bot && (
              <p>
                <strong>PAPA:</strong> {caption.bot}
              </p>
            )}
            {caption.user && (
              <p>
                <strong>Bạn:</strong> {caption.user}
              </p>
            )}
          </div>
        )}
        {message && <p role="status">{message}</p>}
        {ringError && <p role="alert">{ringError}</p>}
        <div className="call-controls">
          {ringing ? (
            <>
              <button
                type="button"
                disabled={declining}
                aria-describedby={disclosureId}
                onClick={() => void start()}
              >
                Nghe máy
              </button>
              <button
                type="button"
                className="secondary"
                disabled={declining}
                onClick={() => void decline()}
              >
                Từ chối
              </button>
            </>
          ) : phase === 'idle' ? (
            <button type="button" className="secondary" onClick={closeDialog}>
              Đóng
            </button>
          ) : (
            <>
              <button
                type="button"
                className="secondary"
                disabled={phase !== 'live'}
                aria-pressed={muted}
                onClick={() => {
                  mutedRef.current = !mutedRef.current
                  setMuted(mutedRef.current)
                  resumeSilence.current()
                }}
              >
                {muted ? 'Bật mic' : 'Tắt mic'}
              </button>
              <button type="button" className="call-end" onClick={hangUp}>
                Kết thúc cuộc gọi
              </button>
            </>
          )}
        </div>
        {ringing && !audible && (
          <button type="button" className="secondary call-sound" onClick={enableRingtone}>
            Bật tiếng chuông
          </button>
        )}
      </dialog>
    </section>
  )
}
