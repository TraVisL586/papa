import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { useConfirmDialog } from '../../shared/proactive/ConfirmDialog'
import { post } from '../../shared/http'
import { Icon } from '../../shared/ui/Icon'
import { notifyShoppingChanged } from './cart-events'
import { AbbyStockTrial, type StockQuantity, type TrialStock } from './AbbyStockTrial'

export const stockDemoPath = '/demo/ton-kho'

type TestProduct = { id: number; name: string; sku: string }
type StockDraftRow = { branch: string; productId: number; quantity: string }
type StockDraft = { scenario?: StockScenario; rows: StockDraftRow[] }

function rememberStockGuide(key: string) {
  try {
    localStorage.setItem(key, '1')
  } catch {
    /* Continue without browser storage. */
  }
}

export function stockGuideKey(accountId?: string) {
  return `papa:stock-guide:${accountId ?? 'guest'}`
}

function stockGuideSeen(key: string) {
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

export function StockScenarioGuide({
  storageKey,
  activeScenario,
}: {
  storageKey: string
  activeScenario?: string | null
}) {
  const [hidden, setHidden] = useState(() => stockGuideSeen(storageKey))
  useEffect(() => {
    function refresh() {
      if (stockGuideSeen(storageKey)) setHidden(true)
    }
    window.addEventListener('pageshow', refresh)
    window.addEventListener('storage', refresh)
    refresh()
    return () => {
      window.removeEventListener('pageshow', refresh)
      window.removeEventListener('storage', refresh)
    }
  }, [storageKey])
  const active = scenarios.find((scenario) => scenario.id === activeScenario)
  if (!active && hidden) return null

  return (
    <aside className="panel stock-scenario-guide" aria-labelledby="stock-guide-title">
      <div>
        <h2 id="stock-guide-title">
          {active ? 'Kịch bản tồn kho đang dùng' : 'Thử hỏi tồn kho Abby'}
        </h2>
        <p>
          {active
            ? active.title
            : 'Nạp kịch bản để thử tra tồn theo chi nhánh và nhận báo khi sản phẩm có hàng lại.'}
        </p>
      </div>
      <div className="stock-guide-actions">
        <a className="secondary-link" href={stockDemoPath}>
          {active ? 'Đổi kịch bản' : 'Mở kịch bản tồn kho'}
        </a>
        {!active && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              rememberStockGuide(storageKey)
              setHidden(true)
            }}
          >
            Ẩn hướng dẫn
          </button>
        )}
      </div>
    </aside>
  )
}

const brownieSku = 'B12191'
const comparisonStock = new Map([
  ['Thủ Đức', 5],
  ['Phan Huy Thực', 0],
  ['Nơ Trang Long', 3],
  ['Nguyễn Oanh', 8],
  ['Văn Quán', 2],
  ['Hoàng Quốc Việt', 0],
])
const scenarios = [
  {
    id: 'compare',
    title: 'Tra tồn kho nhiều chi nhánh',
    description:
      'Hỏi “Set brownie mini còn ở chi nhánh nào?” để thấy nơi còn hàng và nơi hết hàng.',
    thuDucQuantity: 5,
  },
  {
    id: 'sold-out',
    title: 'Brownie mini hết hàng ở Thủ Đức',
    description: 'Nạp mẫu này rồi mở Mua sắm và đăng ký theo dõi set brownie mini ở Thủ Đức.',
    thuDucQuantity: 0,
  },
  {
    id: 'restocked',
    title: 'Brownie mini có hàng lại ở Thủ Đức',
    description: 'Sau khi đăng ký theo dõi, nạp mẫu này để thử nhận báo hàng về.',
    thuDucQuantity: 5,
  },
] as const
type StockScenario = (typeof scenarios)[number]

function tableRows(branches: string[], items: TestProduct[], stockRows: StockQuantity[]) {
  return branches.flatMap((branch) =>
    items.map(({ id }) => {
      const quantity = stockRows.find((row) => row.branch === branch && row.id === id)?.quantity
      return { branch, productId: id, quantity: quantity == null ? '' : String(quantity) }
    }),
  )
}

function stockAmount(quantity: number | null) {
  return quantity === null ? 'chưa rõ' : `${quantity} gói`
}

export function StockScenarios({
  branches,
  items,
  guideKey,
  activeScenario,
  stockRows = [],
  watchId,
}: {
  branches: string[]
  items: TestProduct[]
  guideKey: string
  activeScenario?: string | null
  stockRows?: StockQuantity[]
  watchId?: string
}) {
  const [selection, setSelection] = useState(activeScenario ?? scenarios[0].id)
  const [draft, setDraft] = useState<StockDraft | undefined>(() => {
    const active = scenarios.find((option) => option.id === activeScenario)
    return active || watchId
      ? { scenario: active, rows: tableRows(branches, items, stockRows) }
      : undefined
  })
  const [applied, setApplied] = useState(draft)
  const [trial, setTrial] = useState<TrialStock>()
  const changedCell = useRef<HTMLTableCellElement>(null)
  const [trialBusy, setTrialBusy] = useState(false)
  const [edited, setEdited] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const scenario = scenarios.find((option) => option.id === selection) ?? scenarios[0]
  const draftApplied = draft !== undefined && draft === applied
  const scenarioState = !draft?.scenario ? 'empty' : draftApplied ? 'applied' : 'draft'
  const scenarioRequired = activeScenario !== undefined && scenarioState !== 'applied'
  const editorDisabled = busy || trialBusy
  const primaryBranch =
    trial &&
    (trial.changes.find((change) => change.branch !== trial.branch) ?? trial.changes[0])?.branch

  useLayoutEffect(() => {
    if (!trial) return
    changedCell.current?.scrollIntoView({
      block: 'center',
      inline: 'nearest',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
    })
  }, [trial])

  function showTrial(result: TrialStock) {
    const rows = (applied?.rows ?? tableRows(branches, items, stockRows)).map((row) => {
      const change = result.changes.find(
        (entry) => entry.branch === row.branch && entry.id === row.productId,
      )
      return change
        ? { ...row, quantity: change.quantity === null ? '' : String(change.quantity) }
        : row
    })
    const next = { scenario: applied?.scenario, rows }
    setDraft(next)
    setApplied(next)
    setTrial(result)
  }

  const confirm = useConfirmDialog()
  async function loadDraft() {
    if (
      edited &&
      !(await confirm({
        title: 'Thay bản nháp tồn kho?',
        body: 'Thay các chỉnh sửa chưa áp dụng bằng kịch bản đã chọn?',
        confirmLabel: 'Thay bản nháp',
      }))
    )
      return
    const rows = branches.flatMap((branch) =>
      items.map((product) => {
        const amount =
          product.sku === brownieSku
            ? branch === 'Thủ Đức'
              ? scenario.thuDucQuantity
              : comparisonStock.get(branch)
            : 12
        return {
          branch,
          productId: product.id,
          quantity: amount === undefined ? '' : String(amount),
        }
      }),
    )
    setDraft({ scenario, rows })
    setTrial(undefined)
    setEdited(false)
    setError('')
  }

  async function applyDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft?.scenario || editorDisabled || draftApplied) return
    setBusy(true)
    setError('')
    try {
      const rows = draft.rows.map((row) => ({
        branch: row.branch,
        id: row.productId,
        quantity: row.quantity === '' ? null : Number(row.quantity),
      }))
      const response = await fetch(
        '/api/shopping/test-stock',
        post({ scenarioId: draft.scenario.id, rows }),
      )
      if (!response.ok) {
        const problem = await response.json().catch(() => null)
        setError(
          typeof problem?.error === 'string'
            ? problem.error
            : 'Chưa áp dụng được tồn thử. Bạn có thể thử lại với bản nháp này.',
        )
        return
      }
      setEdited(false)
      setApplied(draft)
      rememberStockGuide(guideKey)
      notifyShoppingChanged()
    } catch {
      setError('Chưa áp dụng được tồn thử. Bạn có thể thử lại với bản nháp này.')
    } finally {
      setBusy(false)
    }
  }

  const stockSourceNote = (
    <p>
      Chỉ tồn kho của <strong>set brownie mini và trứng gà</strong> được mô phỏng để thử tính năng
      theo dõi tồn và báo hàng về. Tồn kho theo chi nhánh của các mặt hàng khác lấy từ Abby. Nếu
      Abby chưa có dữ liệu đủ mới, PAPA hiển thị <strong>Chưa rõ</strong>.
    </p>
  )

  return (
    <>
      {activeScenario !== undefined && (
        <>
          <section
            className="panel stock-scenario-picker"
            aria-label="Chọn kịch bản tồn kho"
            data-demo-stock-scenario={scenarioState}
          >
            <div className="stock-scenario-controls">
              <label>
                Kịch bản
                <select
                  value={selection}
                  disabled={editorDisabled}
                  onChange={(event) => setSelection(event.target.value)}
                >
                  {scenarios.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.title}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="secondary"
                data-demo-stock-draft
                disabled={editorDisabled}
                onClick={() => void loadDraft()}
              >
                Nạp bản nháp
              </button>
            </div>
            <p>{scenario.description}</p>
          </section>
          <section className="panel stock-scenario-picker" aria-labelledby="stock-help-title">
            <h2 id="stock-help-title">Cách thử báo hàng về</h2>
            {!draft && stockSourceNote}
            <ol>
              <li>
                Nạp bản nháp, đặt số lượng của sản phẩm ở chi nhánh muốn thử về 0, rồi bấm{' '}
                <strong>Áp dụng kịch bản</strong>.
              </li>
              <li>
                Mở Mua sắm, kiểm tra tồn tại chi nhánh đó và chọn{' '}
                <strong>Báo mình khi có 1 gói</strong>.
              </li>
              <li>
                Quay lại đây, đặt số lượng lớn hơn 0 và áp dụng. Mở <strong>Hộp thư</strong> để xem
                báo hàng về.
              </li>
            </ol>
          </section>
        </>
      )}
      {draft && (
        <form className="panel stock-draft" onSubmit={applyDraft} aria-busy={busy}>
          <h2>
            {trial || !draft.scenario
              ? 'Tồn kho mô phỏng đang dùng'
              : `${draftApplied ? 'Đã áp dụng' : 'Bản nháp'} · ${draft.scenario.title}`}
          </h2>
          {stockSourceNote}
          {activeScenario !== undefined && (
            <p>
              Nhập 0 để thử hết hàng hoặc để trống khi chưa rõ. PAPA chỉ dùng số mới sau khi bạn áp
              dụng.
            </p>
          )}
          <table>
            <thead>
              <tr>
                <th scope="col">Chi nhánh</th>
                {items.map((item) => (
                  <th scope="col" key={item.id}>
                    {item.name}
                    <small>{item.sku}</small>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {branches.map((branch, branchIndex) => (
                <tr key={branch}>
                  <th scope="row">{branch}</th>
                  {items.map((item, itemIndex) => {
                    const index = branchIndex * items.length + itemIndex
                    const row = draft.rows[index]
                    const change = trial?.changes.find(
                      (entry) => entry.branch === branch && entry.id === item.id,
                    )
                    const changed = change && change.previousQuantity !== change.quantity
                    const isTrialTarget = trial?.itemId === item.id && primaryBranch === branch
                    const alreadyStocked =
                      isTrialTarget && branch === trial?.otherBranch && change && !changed
                    return (
                      <td
                        key={item.id}
                        ref={isTrialTarget ? changedCell : undefined}
                        data-stock-changed={changed ? '' : undefined}
                        data-stock-checked={alreadyStocked ? '' : undefined}
                      >
                        <input
                          type="number"
                          min={0}
                          max={999}
                          aria-label={`${item.name} ở ${branch}, số gói`}
                          value={row.quantity}
                          disabled={editorDisabled}
                          readOnly={activeScenario === undefined || !draft.scenario}
                          onChange={(event) => {
                            const quantity = event.target.value
                            setDraft({
                              ...draft,
                              rows: draft.rows.map((entry, rowIndex) =>
                                rowIndex === index ? { ...entry, quantity } : entry,
                              ),
                            })
                            setEdited(true)
                            setTrial(undefined)
                          }}
                        />
                        {change && (
                          <small className="stock-cell-result">
                            {changed
                              ? `${stockAmount(change.previousQuantity)} → ${stockAmount(change.quantity)}`
                              : alreadyStocked
                                ? `Đã có sẵn ${stockAmount(change.quantity)}`
                                : `Đã ở mức ${stockAmount(change.quantity)}`}
                          </small>
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {trial && (
            <a className="secondary-link" href="#abby-stock-trial">
              Xem kết quả lượt kiểm ↓
            </a>
          )}
          {error && <p role="alert">{error}</p>}
          {activeScenario !== undefined && draft.scenario && !trial && (
            <div className="stock-draft-actions">
              <button
                type="submit"
                data-demo-stock-apply
                className={draftApplied ? 'stock-applied-button' : undefined}
                disabled={editorDisabled || draftApplied}
              >
                {draftApplied && <Icon name="check" />}
                {busy ? 'Đang áp dụng…' : draftApplied ? 'Đã áp dụng' : 'Áp dụng kịch bản'}
              </button>
            </div>
          )}
          <div role="status" className="stock-apply-status">
            {applied?.scenario && !trial && (
              <div className="stock-apply-feedback" key={applied.scenario.id}>
                <Icon name="check" />
                <p>
                  <strong>Kịch bản vừa áp dụng</strong>
                  <span>{applied.scenario.title}</span>
                </p>
                <a className="secondary-link" href="/mua-sam">
                  Mở chat Mua sắm
                </a>
              </div>
            )}
          </div>
        </form>
      )}
      {watchId && (
        <AbbyStockTrial
          key={watchId}
          watchId={watchId}
          draftPending={busy || scenarioRequired}
          onApplied={showTrial}
          onBusyChange={setTrialBusy}
        />
      )}
    </>
  )
}
