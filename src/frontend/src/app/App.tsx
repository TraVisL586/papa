import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { CartLineControls } from '../features/shopping/CartLineControls'
import { ChatHome, readConversationId } from '../features/home/ChatHome'
import { DuetWorkspace, type CanvasTab } from '../features/home/DuetWorkspace'
import { InboxPage, type Notice } from '../features/inbox/InboxPage'
import { LoginPage } from '../features/auth/LoginPage'
import { useAccount } from '../features/auth/account'
// Tiny route helpers kept local so heavy feature chunks stay 100% lazy-loaded.
const stockDemoPath = '/demo/ton-kho'
const stockGuideKey = (accountId?: string) => `papa:stock-guide:${accountId ?? 'guest'}`
const paymentIdFromPath = (pathname: string): string | null =>
  /^\/thanh-toan\/([a-f0-9-]{36})$/i.exec(pathname)?.[1] ?? null
const workshopIdFromPath = (pathname: string): string | null =>
  /^\/workshop\/([a-f0-9-]{36})$/i.exec(pathname)?.[1] ?? null

import { ShoppingCheckout } from '../features/payments/ShoppingCheckout'
import type { AbbyWatch } from '../features/shopping/AbbyStockArtifact'
import { StockEvidence, onlineLabel, type StockRow } from '../features/shopping/ProductResults'
import { SpendAlert, type SpendWarning } from '../features/shopping/SpendAlert'
import {
  abbyTrialResumeKey,
  notifyShoppingChanged,
  shoppingChangeKey,
} from '../features/shopping/cart-events'
import type { StockQuantity } from '../features/shopping/AbbyStockTrial'
import {
  loadWatch,
  watchEndpoint,
  watchIdFromPath,
  watchSourceLabel,
  type WatchedCart,
} from '../features/shopping/watch'
import { post } from '../shared/http'
import { ConfirmDialogProvider } from '../shared/proactive/ConfirmDialog'
import { fetchCurrentBriefing, fetchDemoStatus } from '../shared/proactive/api'
import type { DemoScenarioId, ProactiveBriefing, SignalSeverity } from '../shared/proactive/types'
import { UndoToastProvider } from '../shared/proactive/UndoToast'
import { useProactiveEvents } from '../shared/proactive/useProactiveEvents'
import { usePageRestore } from '../shared/usePageRestore'
import { CaseLayout } from '../shared/ui/CaseLayout'
import { SourceLabel } from '../shared/ui/SourceLabel'
import {
  OnboardingPermissions,
  openOnboardingEvent,
  shouldAutoOpenOnboarding,
} from '../features/appointments/OnboardingPermissions'
import { AppLink, navigate, useGlobalSpaLinkInterceptor, useRoute } from './router'
import { AppShell } from './AppShell'
import { CommandBar } from './CommandBar'
import './app.css'

// Lazy-loaded heavy routes & optional modules
const FinanceStudio = lazy(() =>
  import('../features/wallet/FinanceStudio').then((m) => ({ default: m.FinanceStudio })),
)
const WorkshopListPage = lazy(() =>
  import('../features/workshop/WorkshopPage').then((m) => ({ default: m.WorkshopListPage })),
)
const WorkshopRegistrationPage = lazy(() =>
  import('../features/workshop/WorkshopPage').then((m) => ({
    default: m.WorkshopRegistrationPage,
  })),
)
const AppointmentDetailPage = lazy(() =>
  import('../features/appointments/Appointment').then((m) => ({
    default: m.AppointmentDetailPage,
  })),
)
const Calendar = lazy(() =>
  import('../features/appointments/Calendar').then((m) => ({ default: m.Calendar })),
)
const OpsPage = lazy(() => import('../features/ops/OpsPage').then((m) => ({ default: m.OpsPage })))
const AccountSettings = lazy(() =>
  import('../features/auth/AccountSettings').then((m) => ({ default: m.AccountSettings })),
)
const AccountPolicy = lazy(() =>
  import('../features/auth/AccountSettings').then((m) => ({ default: m.AccountPolicy })),
)
const AccountDeletionStatus = lazy(() =>
  import('../features/auth/AccountSettings').then((m) => ({ default: m.AccountDeletionStatus })),
)
const PaymentDemoPage = lazy(() =>
  import('../features/payments/PaymentPage').then((m) => ({ default: m.PaymentDemoPage })),
)
const PaymentResultPage = lazy(() =>
  import('../features/payments/PaymentPage').then((m) => ({ default: m.PaymentResultPage })),
)
const RepaymentCase = lazy(() =>
  import('../features/repayments/Repayment').then((m) => ({ default: m.RepaymentCase })),
)
const StockScenarios = lazy(() =>
  import('../features/shopping/StockScenarios').then((m) => ({ default: m.StockScenarios })),
)
const StockScenarioGuide = lazy(() =>
  import('../features/shopping/StockScenarios').then((m) => ({ default: m.StockScenarioGuide })),
)
const DemoMissionDrawer = lazy(() => import('../features/demo/DemoMissionDrawer'))

type Product = {
  id: number
  sku: string
  name: string
  url: string
  price: number | null
  online: boolean | null
  image: string | null
  pack: number | null
  quantity: number
  pickupBranch?: string
}
type BranchStock = { name: string; details: StockRow[]; outcome: StockRow['outcome'] }
type Proposal = {
  id: string
  kind: 'branch' | 'recipe'
  branch: string
  address?: string
  total: number | null
  changes?: { removed: string[]; added: string[] }
}
type Plan = {
  items: Product[]
  dish: string
  total: number | null
  unit: string
  fetchedAt: string
  branch?: BranchStock
  alternatives?: Proposal[]
}
type View = {
  revision: number
  state?: { count: number; pantry: string[]; branch: string | null }
  plan: Plan | null
  catalogItems?: Product[]
  branches?: string[]
  stockWatchAvailable?: boolean
  watchAvailable?: boolean
  watch?: AbbyWatch | null
  stockSource?: 'test' | 'abby'
  testItems?: { id: number; name: string; sku: string }[]
  testStockScenario?: string | null
  testStockRows?: StockQuantity[]
  reply?: string
  sourceUnavailable?: boolean
  spendAlert?: SpendWarning | null
  activeRecipeProposalId?: string | null
  activeCartAdditionId?: string | null
}

const money = (value: number) =>
  new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(value)
const time = (value: string) =>
  new Date(value).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })

type CartSpend = {
  cartRevision: number
  merchandiseVnd: number | null
  balanceVnd: number | null
  feeVnd: number | null
  budget: { shortfallVnd: number | null }
  balance: { shortfallVnd: number | null }
  bills: {
    dueBills: { status: string; label: string; dueDate: string; shortfallVnd: number | null }[]
    historyProjection?: {
      firstShortfallVnd: number | null
      firstShortfallDate: string | null
    } | null
  }
}

function CartItems({
  items,
  stock,
  nextSteps,
  controls,
}: {
  items: Product[]
  stock?: BranchStock
  nextSteps?: ReactNode
  controls?: (item: Product) => ReactNode
}) {
  const lastShort = stock?.details.filter((row) => row.outcome === 'short').at(-1)?.id
  return (
    <>
      <ul className="products">
        {items.map((item) => {
          const availability = stock?.details.find((row) => row.id === item.id)
          return (
            <li key={item.id}>
              {item.image && <img src={item.image} alt="" loading="lazy" />}
              <div>
                <a href={item.url} target="_blank" rel="noreferrer">
                  {item.name} ↗
                </a>
                <small>
                  {item.sku}
                  {!controls && ` · Cần ${item.quantity} gói`}
                  {item.pack != null && item.pack > 1 ? ` · ${item.pack} đơn vị/gói` : ''}
                </small>
                {availability ? (
                  <>
                    <StockEvidence row={availability} branch={stock?.name} />
                    {availability.source && (
                      <SourceLabel source={availability.source === 'test' ? 'simulated' : 'live'} />
                    )}
                  </>
                ) : (
                  <small>{onlineLabel(item.online)}</small>
                )}
                {controls?.(item)}
                {item.id === lastShort && nextSteps}
              </div>
              <strong>{item.price === null ? 'Chưa có giá' : money(item.price)}</strong>
            </li>
          )
        })}
      </ul>
      {!lastShort && nextSteps}
    </>
  )
}

/**
 * Focused Shopping Cart & Spend Guard Canvas paired cleanly with Unified ChatHome
 * inside the Duet Split-Pane Workspace (duplicate Shopping chat box retired).
 */
function ShoppingCartCanvas({
  guideKey,
  standalone = false,
}: {
  guideKey: string
  standalone?: boolean
}) {
  const countId = useId()
  const [view, setView] = useState<View>({ revision: 0, plan: null })
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  const [cartError, setCartError] = useState('')
  const [basketFeedback, setBasketFeedback] = useState('')
  const [cartSpend, setCartSpend] = useState<CartSpend>()
  const [batchCount, setBatchCount] = useState('1')
  const locked = useRef(false)

  const loadShoppingView = useCallback(async (signal?: AbortSignal): Promise<View> => {
    const response = await fetch('/api/shopping', { signal })
    if (!response.ok) throw new Error('Chưa tải được giỏ hàng.')
    return response.json() as Promise<View>
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    loadShoppingView(controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return
        setView(next)
        setBatchCount(String(next.state?.count ?? 1))
        setReady(true)
      })
      .catch(() => {
        if (!controller.signal.aborted) setCartError('Chưa tải được giỏ hàng.')
      })
    return () => controller.abort()
  }, [loadShoppingView])

  useEffect(() => {
    if (!ready) return
    const controller = new AbortController()
    const refresh = () => {
      if (document.hidden || locked.current) return
      void loadShoppingView(controller.signal)
        .then((next) => {
          if (!controller.signal.aborted && !locked.current) {
            setView((current) => (next.revision >= current.revision ? next : current))
          }
        })
        .catch(() => {})
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === shoppingChangeKey) refresh()
    }
    window.addEventListener('papa:cart-refresh', refresh)
    window.addEventListener('papa:attention-refresh', refresh)
    window.addEventListener(shoppingChangeKey, refresh)
    window.addEventListener('storage', onStorage)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      controller.abort()
      window.removeEventListener('papa:cart-refresh', refresh)
      window.removeEventListener('papa:attention-refresh', refresh)
      window.removeEventListener(shoppingChangeKey, refresh)
      window.removeEventListener('storage', onStorage)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [ready, loadShoppingView])

  async function cartAction(path: string, body: unknown, refresh = false) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setCartError('')
    setBasketFeedback('')
    try {
      const response = await fetch('/api/shopping/' + path, post(body))
      if (!response.ok) {
        const err = await response.json().catch(() => ({}))
        if (err.view) setView(err.view)
        throw new Error(err.error || 'Chưa thực hiện được thao tác.')
      }
      const next: View = refresh ? await loadShoppingView() : await response.json()
      setView(next)
      if (path === 'cart/item') setBasketFeedback('Đã cập nhật giỏ hàng.')
      if (path === 'proposals/apply') setBasketFeedback('Đã đổi phương án chi nhánh.')
      notifyShoppingChanged()
    } catch (err) {
      setCartError(err instanceof Error ? err.message : 'Chưa thực hiện được thao tác.')
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  async function checkCartSpend() {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setCartError('')
    setCartSpend(undefined)
    try {
      const response = await fetch('/api/shopping/spend-check', post({ revision: view.revision }))
      const result = await response.json()
      if (!response.ok) {
        if (result.view) setView(result.view)
        throw new Error(result.error || 'Chưa kiểm chi được.')
      }
      setCartSpend(result)
    } catch (err) {
      setCartError(err instanceof Error ? err.message : 'Chưa kiểm chi được.')
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  const checkoutItems = [...(view.plan?.items ?? []), ...(view.catalogItems ?? [])]
  const checkoutTotal = checkoutItems.every((item) => item.price != null)
    ? checkoutItems.reduce((sum, item) => sum + (item.price ?? 0) * item.quantity, 0)
    : 0
  const hasCheckout =
    !view.sourceUnavailable && Number.isSafeInteger(checkoutTotal) && checkoutTotal > 0
  const actionsDisabled = busy || !ready

  const content = (
    <section className="panel basket" id="gio" aria-labelledby="basket-title" aria-live="polite">
      <header className="basket-head">
        <h2 id="basket-title" tabIndex={-1}>
          Giỏ nguyên liệu &amp; Kiểm chi
        </h2>
      </header>
      <div className="basket-body">
        {cartError && (
          <p className="shopping-error" role="alert">
            {cartError}
          </p>
        )}
        {basketFeedback && <p role="status">{basketFeedback}</p>}
        {view.stockSource === 'test' && (
          <div className="stock-demo-entry">
            <SourceLabel source="simulated" detail="Tồn kho thử nghiệm" />
            {Boolean(view.testItems?.length) && (
              <AppLink to={stockDemoPath}>Tồn kho mô phỏng →</AppLink>
            )}
          </div>
        )}
        {view.spendAlert && <SpendAlert warning={view.spendAlert} onOpenCart={() => {}} />}
        {view.sourceUnavailable && (
          <p role="alert">
            Chưa đọc được Abby. Giá hiển thị là giá trước đó.{' '}
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void cartAction('refresh-prices', { revision: view.revision })}
            >
              Tra lại giá
            </button>
          </p>
        )}

        {view.plan ? (
          <>
            <p className="dish">
              {view.plan.dish} · {view.state?.count} {view.plan.unit}
            </p>
            <div className="branch-picker">
              <label htmlFor="cart-branch">Chi nhánh Abby</label>
              <select
                id="cart-branch"
                disabled={busy}
                value={view.state?.branch ?? ''}
                onChange={(event) =>
                  void cartAction('branch', {
                    branch: event.target.value || null,
                    revision: view.revision,
                  })
                }
              >
                <option value="">Chưa chọn · xem tồn online</option>
                {view.branches?.map((branch) => (
                  <option key={branch}>{branch}</option>
                ))}
              </select>
            </div>
            <CartItems
              items={view.plan.items}
              stock={view.plan.branch}
              controls={(item) => (
                <CartLineControls
                  item={item}
                  disabled={actionsDisabled}
                  onQuantity={(quantity) =>
                    void cartAction('cart/item', {
                      revision: view.revision,
                      section: 'recipe',
                      id: item.id,
                      quantity,
                    })
                  }
                />
              )}
              nextSteps={
                !view.sourceUnavailable && Boolean(view.plan.alternatives?.length) ? (
                  <section className="alternatives" aria-label="Phương án đủ hàng">
                    <h3>Phương án đủ hàng</h3>
                    {view.plan.alternatives?.map((option) => (
                      <div className="option" key={option.id}>
                        <strong>
                          {option.kind === 'branch'
                            ? 'Đổi sang Abby ' + option.branch
                            : 'Đổi sản phẩm tại Abby ' + option.branch}
                        </strong>
                        {option.address && <small>{option.address}</small>}
                        <small>
                          {option.total === null
                            ? 'Chưa đủ giá'
                            : 'Tạm tính ' + money(option.total)}
                        </small>
                        <button
                          className="secondary"
                          disabled={busy}
                          onClick={() =>
                            void cartAction('proposals/apply', {
                              proposalId: option.id,
                              revision: view.revision,
                            })
                          }
                        >
                          Chọn phương án này
                        </button>
                      </div>
                    ))}
                  </section>
                ) : undefined
              }
            />
            {view.plan.total != null && (
              <div className="total">
                <span>Tạm tính nguyên liệu</span>
                <strong>{money(view.plan.total)}</strong>
              </div>
            )}
            <small>
              <SourceLabel source="live" detail={'Danh mục Abby · ' + time(view.plan.fetchedAt)} />
            </small>
            <div className="artifact-count" style={{ marginTop: 8 }}>
              <label htmlFor={countId}>Số {view.plan.unit}</label>
              <input
                id={countId}
                type="number"
                min={1}
                max={30}
                value={batchCount}
                onChange={(e) => setBatchCount(e.target.value)}
              />
              <AppLink
                to={`/?prefill=${encodeURIComponent(`Cập nhật số lượng ${view.plan.dish} thành ${batchCount} ${view.plan.unit}`)}`}
                className="secondary-link"
                onClick={() => {
                  window.dispatchEvent(
                    new CustomEvent('papa:prefill-prompt', {
                      detail: {
                        text: `Cập nhật số lượng ${view.plan?.dish ?? 'công thức'} thành ${batchCount} ${view.plan?.unit ?? 'mẻ'}`,
                      },
                    }),
                  )
                }}
              >
                Nhờ PAPA chỉnh
              </AppLink>
            </div>
          </>
        ) : (
          !view.catalogItems?.length && (
            <p className="empty">
              Hỏi PAPA ở khung chat bên trái để tìm nguyên liệu, công thức làm bánh hoặc kiểm tra
              tồn kho Abby.
            </p>
          )
        )}

        {!!view.catalogItems?.length && (
          <section className="catalog-basket" aria-label="Sản phẩm thêm từ danh mục">
            <h3>Sản phẩm thêm từ danh mục</h3>
            <ul className="products">
              {view.catalogItems.map((item) => (
                <li key={item.id}>
                  {item.image && <img src={item.image} alt="" loading="lazy" />}
                  <div>
                    <a href={item.url} target="_blank" rel="noreferrer">
                      {item.name} ↗
                    </a>
                    <small>
                      {item.sku} ·{' '}
                      {item.pickupBranch ? `Abby ${item.pickupBranch}` : onlineLabel(item.online)}
                    </small>
                    <CartLineControls
                      item={item}
                      disabled={actionsDisabled}
                      onQuantity={(quantity) =>
                        void cartAction('cart/item', {
                          revision: view.revision,
                          section: 'catalog',
                          id: item.id,
                          quantity,
                        })
                      }
                    />
                  </div>
                  <strong>
                    {item.price === null ? 'Chưa có giá' : money(item.price * item.quantity)}
                  </strong>
                </li>
              ))}
            </ul>
          </section>
        )}

        {!!checkoutItems.length && (
          <button
            type="button"
            className="secondary shopping-spend-check"
            disabled={actionsDisabled}
            onClick={() => void checkCartSpend()}
          >
            Kiểm chi với ví
          </button>
        )}

        {cartSpend?.cartRevision === view.revision && (
          <section className="shopping-artifact" aria-label="Kết quả kiểm chi" role="status">
            <div className="total">
              <span>Tiền hàng</span>
              <strong>
                {cartSpend.merchandiseVnd == null
                  ? 'Chưa đủ dữ liệu'
                  : money(cartSpend.merchandiseVnd)}
              </strong>
            </div>
            <p>
              {cartSpend.balanceVnd == null
                ? 'Chưa có số dư ví thử.'
                : `Số dư ví thử ${money(cartSpend.balanceVnd)}.`}
            </p>
            {!!cartSpend.budget.shortfallVnd && (
              <p>Vượt trần chi {money(cartSpend.budget.shortfallVnd)}.</p>
            )}
            {!!cartSpend.balance.shortfallVnd && (
              <p>Ví còn thiếu {money(cartSpend.balance.shortfallVnd)} để mua giỏ.</p>
            )}
            {cartSpend.bills.dueBills
              .filter((bill) => bill.status === 'short' && bill.shortfallVnd != null)
              .map((bill) => (
                <p key={bill.label + bill.dueDate}>
                  Có thể thiếu {money(bill.shortfallVnd!)} để trả {bill.label} (
                  {bill.dueDate.split('-').reverse().join('/')}).
                </p>
              ))}
          </section>
        )}

        {hasCheckout && (
          <ShoppingCheckout
            key={view.revision + ':' + checkoutTotal}
            revision={view.revision}
            total={checkoutTotal}
            warning={view.spendAlert}
            onRefreshPrices={async () => {
              const response = await fetch(
                '/api/shopping/refresh-prices',
                post({ revision: view.revision }),
              )
              const data = await response.json()
              if (!response.ok && !data.view)
                throw new Error(data.error || 'Chưa cập nhật được giá.')
              setView(data.view ?? data)
              notifyShoppingChanged()
            }}
          />
        )}
      </div>
    </section>
  )

  if (!standalone) return content

  return (
    <main className="narrow" style={{ display: 'grid', gap: '1rem' }}>
      <div className="actions" style={{ justifyContent: 'space-between' }}>
        <h1 style={{ fontFamily: 'var(--font-display)', fontSize: '1.6rem', margin: 0 }}>
          Mua sắm Abby
        </h1>
        <AppLink to="/" className="secondary-link">
          ← Mở trong Duet Workspace
        </AppLink>
      </div>
      {Boolean(view.testItems?.length) && (
        <StockScenarioGuide
          key={guideKey}
          storageKey={guideKey}
          activeScenario={view.testStockScenario}
        />
      )}
      {content}
    </main>
  )
}

function StockDemo({ guideKey }: { guideKey: string }) {
  const [view, setView] = useState<View>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/shopping?stockTable=1', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error()
        setView(await response.json())
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => controller.abort()
  }, [])
  return (
    <main className="narrow stock-demo">
      <header className="stock-demo-header">
        <h1>Tồn kho mô phỏng</h1>
        <AppLink to="/mua-sam">Về Mua sắm</AppLink>
      </header>
      {failed && <p role="alert">Chưa tải được dữ liệu thử.</p>}
      {!view && !failed && <p role="status">Đang tải dữ liệu thử…</p>}
      {view?.branches?.length && view.testItems?.length ? (
        <Suspense fallback={<p role="status">Đang mở bảng tồn kho…</p>}>
          <StockScenarios
            branches={view.branches}
            items={view.testItems}
            guideKey={guideKey}
            activeScenario={view.testStockScenario}
            stockRows={view.testStockRows}
          />
        </Suspense>
      ) : (
        view && <p>Công cụ này chỉ hiển thị trong môi trường dữ liệu mô phỏng.</p>
      )}
    </main>
  )
}

function Case({ id }: { id: string }) {
  const [notice, setNotice] = useState<Notice>()
  const [error, setError] = useState('')
  useEffect(() => {
    fetch(`/api/cases/${encodeURIComponent(id)}`)
      .then(async (response) => {
        if (response.status === 404) {
          setError('Hồ sơ không có hoặc bạn chưa được cấp quyền truy cập.')
          return
        }
        if (!response.ok) throw new Error()
        setNotice(await response.json())
      })
      .catch(() => setError('Chưa tải được hồ sơ.'))
  }, [id])
  return (
    <CaseLayout title="Hồ sơ thử">
      <section className="panel">
        {error ? (
          <p role="alert">{error}</p>
        ) : notice ? (
          <>
            <SourceLabel source="simulated" detail="Hồ sơ thử của Hộp thư" />
            <p>Bạn đã hẹn PAPA gửi tin để kiểm tra hộp thư.</p>
            <p>Tin đến lúc {time(notice.sentAt)}.</p>
          </>
        ) : (
          <p role="status">Đang mở hồ sơ…</p>
        )}
      </section>
    </CaseLayout>
  )
}

type ShoppingWatch = WatchedCart<NonNullable<View['state']>, Plan, BranchStock> & {
  preparation?: {
    branch: string
    stock: BranchStock
    stockSource: 'test' | 'abby'
    estimatedTotal: number | null
    preparedAt: string
    items: (Omit<Product, 'price' | 'quantity'> & { unitPrice: number | null; required: number })[]
  } | null
}
type ResumePreview = Pick<Plan, 'items' | 'branch' | 'total'> & {
  version: string
  source: ShoppingWatch['source']
}

function WatchedCartPage({ id, accountId }: { id: string; accountId?: string }) {
  const [watch, setWatch] = useState<ShoppingWatch>()
  const [preview, setPreview] = useState<ResumePreview>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const endpoint = watchEndpoint(id)
  usePageRestore(() => setBusy(false))

  useEffect(() => {
    const controller = new AbortController()
    loadWatch<ShoppingWatch>(id, controller.signal)
      .then((next) => {
        if (!next) throw new Error('Hồ sơ không có hoặc bạn chưa được cấp quyền.')
        setWatch(next)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message)
      })
    return () => controller.abort()
  }, [id])

  async function stop() {
    setBusy(true)
    setError('')
    try {
      const response = await fetch(endpoint + '/stop', post({}))
      if (!response.ok) throw new Error()
      setWatch((prev) => prev && { ...prev, canStop: false, stopReason: 'stopped' })
    } catch {
      setError('Chưa dừng được theo dõi. Bạn có thể thử lại.')
    } finally {
      setBusy(false)
    }
  }

  async function resume() {
    if (!watch || busy) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch(
        endpoint + '/resume',
        post({
          revision: watch.revision,
          reviewedVersion: preview?.version ?? watch.resumeVersion,
        }),
      )
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        if (response.status === 409 && data.resumePreview) {
          setPreview(data.resumePreview)
          return
        }
        throw new Error(data.error || 'Chưa mở lại được giỏ theo dõi.')
      }
      notifyShoppingChanged()
      if (accountId && watch.source === 'test' && !watch.snapshot.catalog) {
        try {
          sessionStorage.setItem(abbyTrialResumeKey(accountId), id)
        } catch {
          // Optional marker.
        }
      }
      navigate('/mua-sam#gio')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa mở lại được giỏ theo dõi.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <CaseLayout title="Giỏ Abby được theo dõi">
      {error && <p role="alert">{error}</p>}
      {watch ? (
        <section className="panel" aria-label="Phương án mua tiếp">
          <h2>{watch.preparation ? 'Phương án mua tiếp' : watch.snapshot.plan.dish}</h2>
          <p>
            {watch.preparation && `${watch.snapshot.plan.dish} · `}
            {watch.snapshot.state.count} {watch.snapshot.plan.unit} · Abby{' '}
            {watch.snapshot.state.branch}
          </p>
          <p className="source-note">
            <SourceLabel
              source={watchSourceLabel(watch.source)}
              detail={watch.source === 'test' ? 'Tồn chi nhánh thử' : 'Nguồn tồn Abby'}
            />
          </p>
          {watch.preparation ? (
            <>
              <CartItems
                items={watch.preparation.items.map(({ unitPrice, required, ...item }) => ({
                  ...item,
                  price: unitPrice,
                  quantity: required,
                }))}
                stock={watch.preparation.stock}
              />
            </>
          ) : (
            <CartItems items={watch.snapshot.plan.items} stock={watch.observation} />
          )}
          {preview && (
            <section className="alternatives" aria-labelledby="resume-review-title">
              <h3 id="resume-review-title" role="status">
                Giá hoặc tồn Abby đã đổi. Xem lại trước khi xác nhận.
              </h3>
              <CartItems items={preview.items} stock={preview.branch} />
            </section>
          )}
          <div className="actions">
            <button disabled={busy} onClick={() => void resume()}>
              {preview ? 'Xác nhận giỏ cập nhật' : 'Mua tiếp'}
            </button>
            {watch.canStop && (
              <button className="secondary" disabled={busy} onClick={() => void stop()}>
                Dừng theo dõi
              </button>
            )}
          </div>
        </section>
      ) : (
        !error && <p role="status">Đang mở hồ sơ theo dõi…</p>
      )}
    </CaseLayout>
  )
}

function readInitialTheme(): 'light' | 'dark' {
  try {
    const saved = window.localStorage.getItem('papa-theme')
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // Ignore storage restriction.
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function AppContent() {
  useGlobalSpaLinkInterceptor()
  const route = useRoute()
  const { pathname: path, search: searchStr, hash } = route
  const search = new URLSearchParams(searchStr)

  const { state: session, error: sessionError, refresh: refreshSession } = useAccount()
  const [theme, setTheme] = useState<'light' | 'dark'>(readInitialTheme)
  const [commandOpen, setCommandOpen] = useState(false)
  const [ambientOpen, setAmbientOpen] = useState(false)
  const [activeCanvas, setActiveCanvas] = useState<CanvasTab>('shopping')
  const [briefingState, setBriefingState] = useState<SignalSeverity>('calm')
  const [pendingCount, setPendingCount] = useState(0)
  const [demoMode, setDemoMode] = useState(false)
  const [onboardingMode, setOnboardingMode] = useState<'auto' | 'open' | 'closed'>('auto')
  const [returningToOnboarding] = useState(() => search.get('onboarding') === '1')
  const onboardingAccount = useRef<string | null>(null)

  const proactiveReady = Boolean(
    session && (!session.required || (session.account && session.policyComplete !== false)),
  )
  const isDemoAccount =
    demoMode &&
    Boolean(
      session?.account
        ? session.account.email === 'demo@papa.local' || session.account.username === 'demo'
        : session && !session.required,
    )
  const sse = useProactiveEvents(proactiveReady)

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    try {
      window.localStorage.setItem('papa-theme', theme)
    } catch {
      // Ignore storage error.
    }
  }, [theme])

  useEffect(() => {
    const onNavigate = (event: Event) => {
      const target = (event as CustomEvent<string>).detail
      if (typeof target === 'string' && target.startsWith('/')) navigate(target)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setCommandOpen((open) => !open)
      }
    }
    window.addEventListener('papa:navigate', onNavigate)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('papa:navigate', onNavigate)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    if (session?.demoMode === true || session?.demoAvailable === true) {
      setDemoMode(true)
      return
    }
    void fetchDemoStatus().then((status) => {
      if (!cancelled) setDemoMode(status.enabled === true)
    })
    return () => {
      cancelled = true
    }
  }, [session?.demoMode, session?.demoAvailable])

  useEffect(() => {
    if (!proactiveReady) return
    const syncBriefing = () => {
      void fetchCurrentBriefing()
        .then((b) => {
          if (!b) return
          setBriefingState(b.ambientState)
          setPendingCount(b.pulse.pendingDecisions)
        })
        .catch(() => {})
    }
    syncBriefing()
    window.addEventListener('papa:briefing-refresh', syncBriefing)
    return () => window.removeEventListener('papa:briefing-refresh', syncBriefing)
  }, [proactiveReady])

  const handleBriefingChange = useCallback((b: ProactiveBriefing | null) => {
    if (!b) return
    setBriefingState(b.ambientState)
    setPendingCount(b.pulse.pendingDecisions)
  }, [])

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))
  }, [])

  const handleDemoScenario = useCallback((id: DemoScenarioId) => {
    void import('../shared/proactive/api').then(({ runDemoScenario }) =>
      runDemoScenario(id).then(() => {
        window.dispatchEvent(new Event('papa:briefing-refresh'))
        window.dispatchEvent(new Event('papa:attention-refresh'))
        window.dispatchEvent(new Event('papa:cart-refresh'))
        window.dispatchEvent(new Event('papa:wallet-refresh'))
        window.dispatchEvent(new Event('papa:calendar-refresh'))
        navigate('/')
        if (id === 'proactive-triage') setActiveCanvas('finance')
        else if (id === 'genui-shopping') setActiveCanvas('shopping')
        else if (id === 'hitl-calendar') setActiveCanvas('calendar')
        else if (id === 'adaptive-memory') setActiveCanvas('workshop')
      }),
    )
  }, [])

  useEffect(() => {
    const accountId = session?.account?.id ?? null
    if (onboardingAccount.current !== accountId) {
      onboardingAccount.current = accountId
      setOnboardingMode('auto')
    }
  }, [session?.account?.id])

  useEffect(() => {
    const open = () => setOnboardingMode('open')
    window.addEventListener(openOnboardingEvent, open)
    return () => window.removeEventListener(openOnboardingEvent, open)
  }, [])

  if (path === '/tai-khoan/da-xoa') {
    return (
      <Suspense
        fallback={
          <main className="narrow auth-page">
            <p role="status">Đang tải…</p>
          </main>
        }
      >
        <AccountDeletionStatus />
      </Suspense>
    )
  }
  if (!session) {
    return (
      <main className="narrow auth-page">
        {sessionError ? (
          <>
            <p role="alert">Chưa kiểm tra được phiên đăng nhập.</p>
            <button onClick={refreshSession}>Thử lại</button>
          </>
        ) : (
          <p role="status">Đang khôi phục phiên…</p>
        )}
      </main>
    )
  }

  if (path === '/dang-nhap' || (session.required && !session.account)) {
    return (
      <LoginPage
        available={session.available}
        passwordAvailable={session.passwordAvailable}
        emailLinkAvailable={session.emailLinkAvailable}
        googleAvailable={session.googleAvailable}
        accountEmail={session.account?.email ?? session.account?.username ?? undefined}
        demoMode={demoMode}
      />
    )
  }

  if (session.account && session.policyComplete === false && path !== '/tai-khoan') {
    return (
      <Suspense
        fallback={
          <main className="narrow auth-page">
            <p role="status">Đang tải…</p>
          </main>
        }
      >
        <AccountPolicy version={session.policyVersion ?? ''} onComplete={refreshSession} />
      </Suspense>
    )
  }

  const appointmentId = /^\/ca-nhan\/cuoc-hen\/([a-f0-9-]{36})$/i.exec(path)?.[1]
  const openAppointmentInChat = Boolean(appointmentId && search.get('trong-chat') === '1')
  const overview =
    (path === '/' && hash !== '#gio' && hash !== '#gio-home') || openAppointmentInChat
  const shopping =
    path === '/mua-sam' || (path === '/' && (hash === '#gio' || hash === '#gio-home'))
  const homeConversationId = readConversationId(searchStr)
  const watchId = watchIdFromPath(path)
  const paymentId = paymentIdFromPath(path)
  const workshopId = workshopIdFromPath(path)

  let screen: ReactNode
  if (overview) {
    screen = (
      <DuetWorkspace
        account={session.account}
        activeCanvas={activeCanvas}
        onSelectCanvas={setActiveCanvas}
        onBriefingChange={handleBriefingChange}
        chatNode={
          <ChatHome
            key={homeConversationId + ':' + (openAppointmentInChat ? appointmentId : '')}
            conversationId={homeConversationId}
            appointmentId={openAppointmentInChat ? appointmentId : undefined}
          />
        }
        shoppingCanvasNode={<ShoppingCartCanvas guideKey={stockGuideKey(session.account?.id)} />}
      />
    )
  } else if (appointmentId) {
    screen = (
      <main className="narrow calendar-page">
        <div className="actions" style={{ justifyContent: 'space-between', marginBottom: '12px' }}>
          <AppLink to="/ca-nhan" className="case-back">
            ← Về Cá nhân
          </AppLink>
          <AppLink to={`/ca-nhan/cuoc-hen/${appointmentId}?trong-chat=1`} className="case-back">
            Hỏi &amp; xử lý trên Trợ lý →
          </AppLink>
        </div>
        <AppointmentDetailPage id={appointmentId} />
      </main>
    )
  } else if (shopping) {
    screen = <ShoppingCartCanvas guideKey={stockGuideKey(session.account?.id)} standalone />
  } else if (path === '/hop-thu') {
    screen = <InboxPage />
  } else if (path === '/hoat-dong-nen') {
    screen = <OpsPage />
  } else if (path === '/workshop') {
    screen = <WorkshopListPage />
  } else if (workshopId) {
    screen = <WorkshopRegistrationPage key={workshopId} id={workshopId} />
  } else if (path === '/ca-nhan') {
    screen = <Calendar account={session.account} />
  } else if (path === '/tai-khoan' && session.account) {
    screen = <AccountSettings session={session} refresh={refreshSession} />
  } else if (path === '/tai-khoan') {
    screen = (
      <main className="narrow auth-page">
        <AppLink to="/dang-nhap">Đăng nhập</AppLink>
      </main>
    )
  } else if (path === '/tai-chinh') {
    screen = (
      <FinanceStudio
        transactionId={new URLSearchParams(hash.slice(1)).get('giao-dich') ?? undefined}
      />
    )
  } else if (path === '/tai-chinh/vi') {
    screen = <FinanceStudio />
  } else if (path === '/tai-chinh/du-lieu') {
    screen = <FinanceStudio initialEditing />
  } else if (/^\/tai-chinh\/dong-tien\/[a-f0-9-]{36}$/.test(path)) {
    screen = <FinanceStudio key={path} watchId={path.split('/').at(-1)} />
  } else if (path === '/demo/doi-soat') {
    screen = <FinanceStudio />
  } else if (path.startsWith('/tai-chinh/doi-soat/')) {
    const id = path.slice('/tai-chinh/doi-soat/'.length)
    screen = <RepaymentCase key={id} id={id} />
  } else if (path === stockDemoPath) {
    screen = <StockDemo guideKey={stockGuideKey(session.account?.id)} />
  } else if (path === '/demo/thanh-toan') {
    screen = <PaymentDemoPage />
  } else if (path.startsWith('/viec/')) {
    screen = <Case id={path.slice('/viec/'.length)} />
  } else if (watchId) {
    screen = <WatchedCartPage id={watchId} accountId={session.account?.id} />
  } else if (paymentId) {
    screen = <PaymentResultPage id={paymentId} />
  } else {
    screen = (
      <main className="narrow">
        <h1>Không tìm thấy trang</h1>
        <AppLink to="/">Về Trang chủ</AppLink>
      </main>
    )
  }

  const showOnboarding = Boolean(
    session.account &&
    session.policyComplete !== false &&
    path !== '/tai-khoan' &&
    (onboardingMode === 'open' ||
      (onboardingMode === 'auto' &&
        (returningToOnboarding ||
          (!demoMode && shouldAutoOpenOnboarding(session.account.id, path, searchStr))))),
  )

  return (
    <AppShell
      key={session.account?.id}
      path={path}
      chat={overview}
      account={session.account}
      googleAvailable={session.googleAvailable}
      onOpenOnboarding={session.account ? () => setOnboardingMode('open') : undefined}
      proactiveReady={proactiveReady}
      ambientState={briefingState}
      pendingCount={pendingCount}
      sseConnected={sse.connected}
      theme={theme}
      onToggleTheme={toggleTheme}
      onOpenCommandBar={() => setCommandOpen(true)}
      ambientOpen={ambientOpen}
      onToggleAmbient={() => setAmbientOpen((prev) => !prev)}
      onCloseAmbient={() => setAmbientOpen(false)}
    >
      <Suspense
        fallback={
          <main className="narrow">
            <p role="status">Đang tải…</p>
          </main>
        }
      >
        {screen}
      </Suspense>

      <CommandBar
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        demoMode={isDemoAccount}
        proactiveReady={proactiveReady}
        onToggleTheme={toggleTheme}
        onOpenAmbient={() => setAmbientOpen(true)}
        onSelectCanvas={setActiveCanvas}
        onRunDemoScenario={isDemoAccount ? handleDemoScenario : undefined}
      />

      {isDemoAccount && (
        <Suspense fallback={null}>
          <DemoMissionDrawer onSelectCanvas={setActiveCanvas} />
        </Suspense>
      )}

      {session.account && (
        <OnboardingPermissions
          open={showOnboarding}
          accountId={session.account.id}
          onClose={() => setOnboardingMode('closed')}
        />
      )}
    </AppShell>
  )
}

export function App() {
  return (
    <UndoToastProvider>
      <ConfirmDialogProvider>
        <AppContent />
      </ConfirmDialogProvider>
    </UndoToastProvider>
  )
}
