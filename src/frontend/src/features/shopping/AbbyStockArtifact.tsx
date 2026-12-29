import { useId, useState, type FormEvent } from 'react'
import { SourceLabel } from '../../shared/ui/SourceLabel'
import { watchPath } from './watch'

export type AbbyStockArtifactData = {
  kind: 'abby-stock-check'
  sku: string
}

export type StockResult = {
  branch: string
  outcome: 'listed' | 'short' | 'unknown'
  quantity: number | null
  label: string
  updatedAt: string | null
  source: 'abby' | 'test'
  sourceError?: boolean
  watchAvailable?: boolean
}

function summary(result: StockResult) {
  if (result.sourceError) return 'Chưa đọc được dữ liệu tồn'
  if (result.outcome === 'unknown') return 'Chưa xác minh được tồn'
  if (result.quantity === 0) return 'Hết hàng'
  if (result.quantity !== null) return `Còn ${result.quantity} gói`
  return result.label
}

export type AbbyWatch = { id: string; sku?: string; branch?: string; quantity?: number }

export function AbbyStockArtifact({
  id,
  products,
  initialSku,
  checkedStock,
  branches,
  watch,
  watchAvailable,
  disabled,
  onWatch,
  onStop,
}: {
  id: string
  products: { sku: string; name: string }[]
  initialSku: string
  checkedStock?: StockResult
  branches: string[]
  watch?: AbbyWatch | null
  watchAvailable?: boolean
  disabled: boolean
  onWatch?: (sku: string, branch: string, quantity: number) => Promise<void>
  onStop?: (id: string) => Promise<void>
}) {
  const branchId = useId()
  const productId = useId()
  const [sku, setSku] = useState(initialSku)
  const [branch, setBranch] = useState(checkedStock?.branch ?? '')
  const [showPicker, setShowPicker] = useState(!checkedStock)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(checkedStock)
  const [error, setError] = useState('')
  const tracked = watch?.sku === sku && watch.branch === branch ? watch : undefined

  function clearResult() {
    setResult(undefined)
    setError('')
  }

  async function checkStock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!branch || busy || disabled) return
    setBusy(true)
    clearResult()
    try {
      const query = new URLSearchParams({ sku, branch })
      const response = await fetch('/api/shopping/artifacts/stock?' + query)
      const data = await response.json()
      if (!response.ok) {
        setError(data.error || 'Chưa đọc được tồn Abby. Bạn có thể thử lại.')
        return
      }
      setResult(data)
    } catch {
      setError('Chưa đọc được tồn Abby. Bạn có thể thử lại.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section id={id} className="abby-stock-artifact" aria-label="Kiểm tra tồn ở chi nhánh">
      <header>
        <h3>{checkedStock ? 'Kết quả tồn chi nhánh' : 'Kiểm tra tồn ở chi nhánh'}</h3>
        {products.length === 1 && <span>{sku}</span>}
      </header>
      {showPicker && (
        <form onSubmit={checkStock}>
          {products.length > 1 && (
            <div className="artifact-product-picker">
              <label htmlFor={productId}>Sản phẩm</label>
              <select
                id={productId}
                value={sku}
                disabled={busy || disabled}
                onChange={(event) => {
                  setSku(event.target.value)
                  clearResult()
                }}
              >
                {products.map((product) => (
                  <option key={product.sku} value={product.sku}>
                    {product.sku} · {product.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label htmlFor={branchId}>Chi nhánh Abby</label>
            <select
              id={branchId}
              name="branch"
              value={branch}
              disabled={busy || disabled}
              onChange={(event) => {
                setBranch(event.target.value)
                clearResult()
              }}
            >
              <option value="">Chọn chi nhánh</option>
              {branches.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </div>
          <button className="secondary" disabled={!branch || busy || disabled}>
            {busy ? 'Đang kiểm tra…' : 'Kiểm tra tồn'}
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      <div role="status">
        {result && (
          <div className={`availability ${result.outcome}`}>
            <strong>
              {sku} · Abby {result.branch} · {summary(result)}
            </strong>
            <SourceLabel
              source={result.source === 'test' ? 'simulated' : 'live'}
              detail={
                result.source === 'test'
                  ? 'Tồn chi nhánh thử trên máy local'
                  : 'Bảng tồn chi nhánh Abby'
              }
            />
            {result.updatedAt && (
              <small>
                Cập nhật{' '}
                {new Date(result.updatedAt).toLocaleString('vi-VN', {
                  timeZone: 'Asia/Ho_Chi_Minh',
                })}
              </small>
            )}
            {result.source === 'test' && result.outcome === 'unknown' && (
              <small>Chưa đặt tồn thử cho SKU và chi nhánh này.</small>
            )}
          </div>
        )}
      </div>
      {tracked ? (
        <div className="artifact-actions">
          <a href={watchPath(tracked.id)}>Đang theo dõi {tracked.quantity ?? 1} gói · Xem hồ sơ</a>
          {onStop && (
            <button
              type="button"
              className="secondary"
              disabled={busy || disabled}
              onClick={() => void onStop(tracked.id)}
            >
              Dừng theo dõi
            </button>
          )}
        </div>
      ) : (
        onWatch &&
        result?.outcome === 'short' && (
          <div className="artifact-actions">
            {result.watchAvailable === false ? (
              <small>Báo hàng về trong bản thử áp dụng cho sản phẩm trong kịch bản.</small>
            ) : watchAvailable && branches.includes(branch) ? (
              <>
                {watch && <small>Đăng ký mới sẽ thay lượt theo dõi hiện tại.</small>}
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || disabled}
                  onClick={() => void onWatch(sku, branch, 1)}
                >
                  Báo mình khi có 1 gói
                </button>
              </>
            ) : (
              <small>
                {watchAvailable
                  ? 'Chi nhánh này chưa hỗ trợ theo dõi.'
                  : 'Theo dõi cần kết nối Hộp thư.'}
              </small>
            )}
          </div>
        )
      )}
      {!showPicker && (
        <div className="artifact-actions">
          <button
            type="button"
            className="secondary"
            disabled={disabled}
            onClick={() => setShowPicker(true)}
          >
            Kiểm tra chi nhánh khác
          </button>
        </div>
      )}
    </section>
  )
}
