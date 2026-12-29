import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { post } from '../../shared/http'
import { CaseLayout } from '../../shared/ui/CaseLayout'
import { SourceLabel } from '../../shared/ui/SourceLabel'
import './repayment.css'

type Transfer = {
  id: string
  label?: string
  sender?: string
  senderId?: string
  reference?: string
  status?: string
  memo?: string
  amountVnd: number
  occurredAt?: string
  reason: string
}
type RepaymentView = {
  id: string
  path: string
  revision: number
  status: string
  kind?: string
  detection?: { state: string }
  documents?: {
    id: string
    label: string
    invoiceId?: string
    receiptId?: string
    returnConfirmationId?: string
    workLabel?: string
    dueAt?: string
    submissionStatus?: string
  }[]
  advance: {
    label: string
    amountVnd: number
    occurredAt: string
    memo?: string
    reference?: string
  }
  participants: { id: string; label: string; expectedVnd: number | null; receivedVnd: number }[]
  expectedVnd: number | null
  receivedVnd: number | null
  remainingVnd: number | null
  matched: Transfer[]
  needsReview: Transfer[]
  pending: Transfer[]
  unassigned?: Transfer[]
  reviewAt: string
  reminderAt: string
  reviewReason: string
  draft: string | null
}
type Decision = 'settled' | 'missing' | 'later'

const currency = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' })
const dateTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  dateStyle: 'short',
  timeStyle: 'short',
})
const money = (value: number | null) => (value === null ? 'Chưa xác định' : currency.format(value))
const time = (value?: string) => {
  const stamp = Date.parse(value ?? '')
  return Number.isFinite(stamp) ? dateTime.format(stamp) : 'Chưa rõ'
}

function Transfers({
  items,
  title,
  empty,
  pending = false,
}: {
  items: Transfer[]
  title: string
  empty: string
  pending?: boolean
}) {
  return (
    <section className="repayment-transfers">
      <h2>
        {title} <span className="repayment-count">{items.length}</span>
      </h2>
      {items.length > 0 ? (
        <ul className="repayment-transactions">
          {items.map((item) => (
            <li key={item.id}>
              <details>
                <summary>
                  <span>
                    <strong>{item.sender || item.label || 'Khoản chuyển vào'}</strong>
                    <small>{time(item.occurredAt)}</small>
                  </span>
                  <span className={pending ? 'repayment-pending' : 'repayment-income'}>
                    +{money(item.amountVnd)}
                    <small>{pending ? 'Chờ ghi sổ' : 'Tiền vào ví'}</small>
                  </span>
                </summary>
                <dl className="repayment-reference">
                  <div>
                    <dt>Nội dung</dt>
                    <dd>{item.memo || 'Không có ghi chú'}</dd>
                  </div>
                  <div>
                    <dt>Mã tham chiếu</dt>
                    <dd>{item.reference || 'Không có'}</dd>
                  </div>
                  <div>
                    <dt>Người chuyển</dt>
                    <dd>{item.sender || item.label || item.senderId || 'Chưa rõ'}</dd>
                  </div>
                </dl>
              </details>
              <p className="repayment-match-reason">{item.reason}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p>{empty}</p>
      )}
    </section>
  )
}

function AskPAPA({
  endpoint,
  revision,
  onStale,
}: {
  endpoint: string
  revision: number
  onStale(): void
}) {
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const [fallback, setFallback] = useState(false)
  const pending = useRef<AbortController | undefined>(undefined)
  const previousRevision = useRef(revision)
  const input = useRef<HTMLInputElement>(null)
  const dock = useRef<HTMLElement>(null)
  useEffect(() => {
    const old = pending.current
    pending.current = undefined
    old?.abort()
    setBusy(false)
    setAnswer('')
    setError(
      previousRevision.current !== revision
        ? 'Dữ liệu hồ sơ đã cập nhật. Bạn có thể hỏi theo dữ liệu mới.'
        : '',
    )
    previousRevision.current = revision
    return () => {
      const active = pending.current
      pending.current = undefined
      active?.abort()
    }
  }, [endpoint, revision])
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const update = () => {
      const offset =
        viewport.scale === 1
          ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
          : 0
      dock.current?.style.setProperty('--keyboard-offset', offset + 'px')
    }
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    update()
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [])
  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!question.trim() || busy) return
    const controller = new AbortController()
    pending.current = controller
    const timer = window.setTimeout(() => controller.abort(new Error('request_timeout')), 14000)
    setBusy(true)
    setOpen(true)
    setAnswer('')
    setError('')
    setFallback(false)
    try {
      const response = await fetch(endpoint + '/ask', {
        ...post({ question: question.trim() }),
        signal: controller.signal,
      })
      if (controller !== pending.current) return
      const result = await response.json()
      if (response.status === 409) {
        onStale()
        setError('Hồ sơ vừa thay đổi. Mình đã tải lại dữ liệu; bạn gửi lại câu hỏi nhé.')
        return
      }
      if (!response.ok) throw new Error(result.message || 'Chưa đọc được hồ sơ. Bạn thử lại nhé.')
      setAnswer(result.answer)
      setFallback(Boolean(result.fallback))
    } catch (problem) {
      if (controller !== pending.current) return
      setError(
        controller.signal.aborted
          ? 'Đã dừng lượt hỏi. Bạn có thể gửi lại; hồ sơ vẫn được giữ.'
          : problem instanceof Error
            ? problem.message
            : 'Chưa hỏi được PAPA.',
      )
    } finally {
      clearTimeout(timer)
      if (controller === pending.current) setBusy(false)
    }
  }
  return createPortal(
    <section ref={dock} className="repayment-ask-dock" aria-label="Hỏi về hồ sơ đối soát">
      <header>
        <strong>Hỏi về khoản này</strong>
        <button
          type="button"
          className="secondary"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Thu gọn' : 'Mở câu trả lời'}
        </button>
      </header>
      {open && (
        <div className="repayment-answer" tabIndex={0} aria-label="Câu trả lời PAPA">
          {busy && (
            <p className="repayment-working" role="status">
              Đang đọc căn cứ và giải thích…
            </p>
          )}
          {answer && (
            <>
              <p>{answer}</p>
              {fallback && <small>Trả lời từ dữ kiện hồ sơ vì lượt AI chưa hoàn tất.</small>}
            </>
          )}
          {!busy && !answer && !error && (
            <p>Bạn có thể hỏi vì sao được nhắc, hoặc vì sao một giao dịch chưa được ghép.</p>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
      <form className="repayment-form" onSubmit={ask}>
        <label className="sr-only" htmlFor="repayment-question">
          Câu hỏi về hồ sơ
        </label>
        <input
          id="repayment-question"
          ref={input}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          maxLength={800}
          placeholder="Hỏi về khoản ứng, tiền đã trả lại…"
          required
          disabled={busy}
        />
        {busy ? (
          <button type="button" className="secondary" onClick={() => pending.current?.abort()}>
            Dừng
          </button>
        ) : (
          <button disabled={!question.trim()}>Gửi</button>
        )}
      </form>
    </section>,
    document.body,
  )
}

export function RepaymentCase({ id }: { id: string }) {
  const [record, setRecord] = useState<RepaymentView>()
  const [action, setAction] = useState<'ask' | 'decision' | null>(null)
  const actionInFlight = useRef(false)
  const busy = action !== null
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const endpoint = '/api/repayments/' + encodeURIComponent(id)
  const closed = record?.status === 'settled' || record?.status === 'archived'
  const isGroup = record?.kind === 'group'

  useEffect(() => {
    const controller = new AbortController()
    fetch(endpoint, { signal: controller.signal })
      .then(async (response) => {
        if (response.status === 404) throw new Error('Hồ sơ không có trong phiên này.')
        if (!response.ok) throw new Error('Chưa tải được hồ sơ. Bạn thử tải lại trang nhé.')
        setRecord(await response.json())
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message)
      })
    return () => controller.abort()
  }, [endpoint])

  async function refreshAfterAsk(previousVersion: number) {
    const response = await fetch(endpoint)
    if (!response.ok) throw new Error('Không tải được hồ sơ đối soát.')
    const latest: RepaymentView = await response.json()
    setRecord((current) =>
      current?.id === latest.id && current.revision === previousVersion ? latest : current,
    )
  }

  function startAction(nextAction: 'ask' | 'decision') {
    if (actionInFlight.current) return false
    actionInFlight.current = true
    setAction(nextAction)
    return true
  }

  function finishAction() {
    actionInFlight.current = false
    setAction(null)
  }

  async function decide(action: Decision) {
    if (!record || !startAction('decision')) return
    setStatus('')
    setError('')
    try {
      const response = await fetch(
        endpoint + '/decision',
        post({ action, revision: record.revision }),
      )
      const data = await response.json()
      if (response.status === 409 && data.case) {
        setRecord(data.case)
        setError('Hồ sơ vừa có dữ kiện mới. Xem lại giao dịch rồi chọn lại nhé.')
        return
      }
      if (!response.ok) throw new Error()
      setRecord(data)
      if (action === 'later')
        setStatus('Đã hẹn rà lại vào ' + time(data.reminderAt ?? data.reviewAt) + '.')
      if (action === 'settled')
        setStatus(
          record.kind === 'invoice'
            ? 'Đã ghi nhận bạn đã nộp. PAPA đã dừng nhắc nộp hồ sơ này.'
            : 'Đã ghi nhận bạn nhận đủ. PAPA đã dừng nhắc hồ sơ này.',
        )
      if (action === 'later' || action === 'settled')
        window.dispatchEvent(new Event('papa-demo-repayment-decided'))
      if (action === 'missing' && data.draft) setStatus('Đã chuẩn bị bản nháp bên dưới.')
    } catch {
      setError('Chưa lưu được lựa chọn. Bạn thử lại nhé.')
    } finally {
      finishAction()
    }
  }

  if (record?.detection && record.detection.state !== 'verified')
    return (
      <CaseLayout title="Kiểm lại khoản giao dịch">
        <section className="panel">
          <SourceLabel source="simulated" />
          <h2>{record.advance.label}</h2>
          <p>
            Khoản này chưa có căn cứ cần hoàn hoặc đang được kiểm lại. Mình đã dừng lời nhắc thu
            tiền.
          </p>
        </section>
      </CaseLayout>
    )
  return (
    <CaseLayout title={isGroup ? 'Kiểm tra tiền bạn bè chuyển lại' : 'Đối soát khoản đã ứng'}>
      <div className="repayment-page">
        <SourceLabel
          source="simulated"
          detail={isGroup ? 'Tiền ăn nhóm và giao dịch mẫu' : 'Sổ ví thử của phiên này'}
        />
        {!record && !error && <p role="status">Đang mở hồ sơ…</p>}
        {record && (
          <>
            <section className="panel">
              <header className="repayment-header">
                <h2>{record.advance.label}</h2>
                <span>
                  {isGroup ? 'Bạn đã trả trước' : 'Tiền đã ứng'}{' '}
                  <strong className="repayment-expense">−{money(record.advance.amountVnd)}</strong>
                </span>
              </header>
              <p className="repayment-origin-date">
                Chuyển đi lúc {time(record.advance.occurredAt)}
              </p>
              {record.advance.memo && <p>Ghi chú chuyển khoản: {record.advance.memo}</p>}
              {record.advance.reference && (
                <p className="repayment-origin-reference">
                  Mã khoản ứng: {record.advance.reference}
                </p>
              )}
              {record.documents?.map((doc) => (
                <section key={doc.id}>
                  <h3>{doc.label}</h3>
                  <p>
                    {doc.invoiceId
                      ? 'Hóa đơn: ' + doc.invoiceId
                      : doc.receiptId
                        ? 'Biên nhận: ' + doc.receiptId
                        : 'Xác nhận chia phần theo nguồn mô phỏng'}
                    {doc.returnConfirmationId && ' · Xác nhận trả đồ: ' + doc.returnConfirmationId}
                    {doc.workLabel && ' · ' + doc.workLabel}
                  </p>
                  {doc.dueAt && <p>Hạn theo chứng từ: {time(doc.dueAt)}</p>}
                  {doc.submissionStatus && (
                    <p>
                      {record.kind === 'invoice' && record.status === 'settled'
                        ? 'Người dùng đã xác nhận nộp; bản kê nguồn chưa được cập nhật thay.'
                        : 'Trạng thái từ bản kê: ' +
                          (doc.submissionStatus === 'not_submitted'
                            ? 'Chưa nộp'
                            : doc.submissionStatus)}
                    </p>
                  )}
                </section>
              ))}
              <dl className="repayment-totals">
                <div>
                  <dt>
                    {record.kind === 'invoice'
                      ? 'Giá trị đề nghị hoàn'
                      : isGroup
                        ? 'Bạn bè cần chuyển lại'
                        : 'Cần thu'}
                  </dt>
                  <dd>{money(record.expectedVnd)}</dd>
                </div>
                <div>
                  <dt>
                    {record.kind === 'invoice'
                      ? 'Đã hoàn theo sổ'
                      : isGroup
                        ? 'Đã ghi nhận tiền trả lại'
                        : 'Đã ghép'}
                  </dt>
                  <dd className="repayment-income">{money(record.receivedVnd)}</dd>
                </div>
                <div>
                  <dt>
                    {record.kind === 'invoice'
                      ? 'Chưa ghi nhận hoàn'
                      : isGroup
                        ? 'Chưa ghi nhận tiền trả lại'
                        : 'Chưa đối soát'}
                  </dt>
                  <dd>{money(record.remainingVnd)}</dd>
                </div>
              </dl>
              {closed ? (
                <p>
                  {record.status === 'archived'
                    ? 'Hồ sơ lưu từ kịch bản thử trước.'
                    : 'Đã kết thúc theo dõi.'}
                </p>
              ) : (
                <p>
                  {record.reviewReason}. Mốc rà của hồ sơ là{' '}
                  {time(record.reminderAt ?? record.reviewAt)}.
                </p>
              )}
              {record.participants.length > 0 && (
                <section className="repayment-transfers">
                  <h2>Phần chia đã được bạn xác nhận</h2>
                  <p>
                    Đã ghép theo giao dịch có căn cứ. Chưa ghép được không đồng nghĩa người đó chưa
                    trả.
                  </p>
                  <ul className="products">
                    <li>
                      <div>
                        Bạn<small>Phần của người ứng</small>
                      </div>
                      <strong>
                        {money(
                          record.expectedVnd === null
                            ? null
                            : record.advance.amountVnd - record.expectedVnd,
                        )}
                      </strong>
                    </li>
                    {record.participants.map((person) => (
                      <li key={person.id}>
                        <div>
                          {person.label}
                          <small>Đã ghép {money(person.receivedVnd)}</small>
                        </div>
                        <strong>{money(person.expectedVnd)}</strong>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              <Transfers
                items={record.matched}
                title={isGroup ? 'Đã tính vào tiền chuyển lại' : 'Đã ghép'}
                empty="Chưa ghép được giao dịch nào."
              />
              <Transfers
                items={record.needsReview}
                title={isGroup ? 'Tiền vào cần kiểm tra' : 'Cần xác nhận'}
                empty="Chưa có giao dịch cần xác nhận."
              />
              {!!record.unassigned?.length && (
                <Transfers items={record.unassigned} title="Tiền vào chưa gắn hồ sơ" empty="" />
              )}
              {record.pending.length > 0 && (
                <Transfers items={record.pending} title="Chờ ghi sổ" empty="" pending />
              )}
            </section>
            {(!closed || error || status) && (
              <section className="panel">
                {!closed && (
                  <h2>
                    {record.kind === 'invoice'
                      ? 'Chuẩn bị nộp hóa đơn'
                      : isGroup
                        ? 'Bạn đã nhận đủ tiền bạn bè chuyển lại chưa?'
                        : 'Bạn đã nhận đủ chưa?'}
                  </h2>
                )}
                {!closed && (
                  <div className="actions repayment-links">
                    <button disabled={busy} onClick={() => void decide('settled')}>
                      {record.kind === 'invoice' ? 'Đã nộp' : 'Đã nhận đủ'}
                    </button>
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => void decide('missing')}
                    >
                      {record.kind === 'invoice'
                        ? 'Gom hóa đơn'
                        : record.kind === 'rental' || isGroup
                          ? 'Soạn tin hỏi'
                          : 'Còn thiếu'}
                    </button>
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => void decide('later')}
                    >
                      Nhắc sau
                    </button>
                  </div>
                )}
                {error && <p role="alert">{error}</p>}
                {status && <p role="status">{status}</p>}
                {record.draft && (
                  <section className="repayment-draft">
                    <h3>
                      {record.kind === 'invoice'
                        ? 'Bản kê nháp để bạn tự nộp'
                        : isGroup
                          ? 'Tin nhắn nháp cho nhóm'
                          : 'Bản nháp hỏi lại'}
                    </h3>
                    <p>{record.draft}</p>
                  </section>
                )}
              </section>
            )}
            <AskPAPA
              key={id}
              endpoint={endpoint}
              revision={record.revision}
              onStale={() => {
                void fetch(endpoint)
                  .then((response) => (response.ok ? response.json() : Promise.reject()))
                  .then(setRecord)
                  .catch(() => setError('Chưa tải lại được hồ sơ.'))
              }}
            />
          </>
        )}
        {!record && error && <p role="alert">{error}</p>}
      </div>
    </CaseLayout>
  )
}
