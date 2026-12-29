import { useEffect, useId, useState } from 'react'
import { SourceLabel } from '../../shared/ui/SourceLabel'
import { AbbyStockArtifact, type AbbyWatch, type StockResult } from './AbbyStockArtifact'

export type CatalogProduct = {
  id: number
  sku: string
  name: string
  url?: string
  price?: number | null
  online?: boolean | null
  image?: string | null
  branchChecks?: StockRow[]
  checkedStock?: StockResult
  stock?: { updatedAt: string | null; reason?: string; branches: { name: string; label: string }[] }
}
export type StockRow = {
  id: number
  sku: string
  name: string
  required: number
  outcome: 'listed' | 'short' | 'unknown'
  label: string
  branch?: string
  quantity?: number | null
  missing?: number | null
  sourceError?: boolean
  source?: 'abby' | 'test'
  watchAvailable?: boolean
}

const money = (value: number) =>
  new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
  }).format(value)
const time = (value: string) =>
  new Date(value).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })

export function onlineLabel(online: boolean | null | undefined) {
  return online === true
    ? 'Có hàng online'
    : online === false
      ? 'Hết hàng online'
      : 'Chưa rõ tồn online'
}

export function ProductResults({
  products,
  defaultSku,
  branches,
  disabled,
  controlsOnly = false,
  watch,
  watchAvailable,
  onAdd,
  onWatch,
  onStop,
}: {
  products: CatalogProduct[]
  defaultSku?: string
  branches: string[]
  disabled: boolean
  controlsOnly?: boolean
  watch?: AbbyWatch | null
  watchAvailable?: boolean
  onAdd?: (sku: string) => void
  onWatch?: (sku: string, branch: string, quantity: number) => Promise<void>
  onStop?: (id: string) => Promise<void>
}) {
  const stockId = useId()
  const verifiedProducts = [
    ...new Map(
      products.filter((product) => product.sku).map((product) => [product.sku, product]),
    ).values(),
  ]
  const [selection, setSelection] = useState({
    sku:
      defaultSku ??
      (verifiedProducts.length === 1 &&
      !verifiedProducts[0].branchChecks &&
      !verifiedProducts[0].stock
        ? verifiedProducts[0].sku
        : undefined),
    click: 0,
  })
  const selectedProduct = verifiedProducts.find((product) => product.sku === selection.sku)
  const sku = selectedProduct?.sku

  useEffect(() => {
    if (selection.click)
      document
        .getElementById(stockId)
        ?.querySelector<HTMLSelectElement>('select[name="branch"]')
        ?.focus()
  }, [selection.click, stockId])

  return (
    <section
      className="shopping-artifact"
      aria-label={controlsOnly ? 'Thao tác sản phẩm Abby' : 'Sản phẩm Abby'}
    >
      {!controlsOnly && <h3>Sản phẩm Abby</h3>}
      <ul className="catalog">
        {products.map((product, index) => (
          <li key={product.id}>
            {!controlsOnly && product.image && <img src={product.image} alt="" loading="lazy" />}
            <div className="catalog-body">
              {controlsOnly ? (
                <strong>{product.name}</strong>
              ) : product.url ? (
                <a href={product.url} target="_blank" rel="noreferrer">
                  {index + 1}. {product.name} ↗
                </a>
              ) : (
                <strong>
                  {index + 1}. {product.name}
                </strong>
              )}
              {!controlsOnly && (
                <>
                  <small>
                    {product.sku && `${product.sku} · `}
                    {product.price == null ? 'Chưa có giá' : money(product.price)}
                    {!product.checkedStock && ` · ${onlineLabel(product.online)}`}
                  </small>
                  {product.branchChecks && (
                    <>
                      {product.branchChecks[0]?.source && (
                        <SourceLabel
                          source={product.branchChecks[0].source === 'test' ? 'simulated' : 'live'}
                        />
                      )}
                      <ul className="stock">
                        {product.branchChecks.map((row) => (
                          <li key={row.branch}>
                            <StockEvidence row={row} branch={row.branch} />
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  {product.stock &&
                    (product.stock.branches.length ? (
                      <ul className="stock">
                        <li className="stock-time">
                          {product.stock.updatedAt
                            ? `Abby cập nhật lúc ${time(product.stock.updatedAt)}`
                            : 'Abby chưa ghi thời điểm cập nhật'}
                        </li>
                        {product.stock.branches.map((branch) => (
                          <li key={branch.name}>
                            {branch.name} · {branch.label}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <small>
                        {product.stock.reason === 'SOURCE_UNAVAILABLE'
                          ? 'Lỗi đọc bảng tồn chi nhánh. Bạn có thể thử lại.'
                          : 'Chưa xác minh được tồn ở chi nhánh cần tra.'}
                      </small>
                    ))}
                </>
              )}
              {product.sku && (onAdd || (branches.length > 0 && !product.checkedStock)) && (
                <div className="artifact-actions">
                  {onAdd && (
                    <button
                      type="button"
                      className="secondary"
                      data-demo-cart-add
                      disabled={disabled}
                      onClick={() => onAdd(product.sku)}
                    >
                      Thêm {product.sku} vào giỏ
                    </button>
                  )}
                  {branches.length > 0 && !product.checkedStock && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={disabled}
                      aria-controls={sku ? stockId : undefined}
                      aria-label={`Kiểm tồn ${product.sku}`}
                      onClick={() =>
                        setSelection((previous) => ({
                          sku: product.sku,
                          click: previous.click + 1,
                        }))
                      }
                    >
                      Kiểm tồn
                    </button>
                  )}
                </div>
              )}
              {product.checkedStock && (
                <AbbyStockArtifact
                  id={`${stockId}-${product.sku}`}
                  products={[product]}
                  initialSku={product.sku}
                  checkedStock={product.checkedStock}
                  branches={branches}
                  disabled={disabled}
                  watch={watch}
                  watchAvailable={watchAvailable}
                  onWatch={onWatch}
                  onStop={onStop}
                />
              )}
            </div>
          </li>
        ))}
      </ul>
      {sku && !selectedProduct.checkedStock && branches.length > 0 && (
        <AbbyStockArtifact
          key={sku + ':' + selection.click}
          id={stockId}
          products={verifiedProducts}
          initialSku={sku}
          branches={branches}
          disabled={disabled}
          watch={watch}
          watchAvailable={watchAvailable}
          onWatch={onWatch}
          onStop={onStop}
        />
      )}
    </section>
  )
}

export function StockEvidence({ row, branch }: { row: StockRow; branch?: string }) {
  const place = branch ? ' tại Abby ' + branch : ''
  return (
    <div className={`availability ${row.outcome}`}>
      {row.sourceError ? (
        <>
          <strong>Lỗi đọc tồn{place}</strong>
          <small>Bạn có thể kiểm tra lại.</small>
        </>
      ) : (
        <>
          <strong>
            {row.outcome === 'short'
              ? (row.missing == null ? 'Thiếu hàng' : 'Thiếu ' + row.missing + ' gói') + place
              : row.outcome === 'listed'
                ? 'Đủ hàng' + place
                : 'Chưa xác minh đủ lượng' + place}
          </strong>
          <small>
            {row.quantity == null ? row.label : 'Bảng tồn ghi còn ' + row.quantity + ' gói'}
          </small>
        </>
      )}
    </div>
  )
}
