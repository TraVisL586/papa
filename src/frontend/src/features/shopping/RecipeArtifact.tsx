type RecipeProductOption = { name: string; sku?: string; url?: string }

export function RecipeProductAlternatives({ products = [] }: { products?: RecipeProductOption[] }) {
  if (!products.length) return null
  return (
    <details className="recipe-product-alternatives">
      <summary>Xem thêm lựa chọn ({products.length})</summary>
      <ul>
        {products.map((product) => (
          <li key={product.sku || product.name}>
            {product.url ? (
              <a href={product.url} target="_blank" rel="noreferrer">
                {product.name} ↗
              </a>
            ) : (
              product.name
            )}
          </li>
        ))}
      </ul>
    </details>
  )
}

export type RecipeProposal = {
  id: string
  name: string
  url: string
  yield: string
  scale: number
  unknownScale: boolean
  subtotal: number
  verified?: boolean
  estimated?: boolean
  steps?: string[]
  assumptions?: string[]
  alternative?: { name: string; url: string; explanation: string }
  rows: {
    name: string
    raw: string
    amount: number | null
    unit: 'g' | 'ml' | 'piece' | null
    status: 'ready' | 'pantry' | 'unavailable' | 'missing' | 'unconfirmed'
    product?: { name: string; sku: string; url: string }
    otherProducts?: RecipeProductOption[]
    quantity?: number
    subtotal?: number
    leftover?: number
    pantryAmount?: number
    missingAmount?: number | null
    pantryConversionUnknown?: boolean
    reason?: string
  }[]
}

const labels = {
  ready: 'Có hàng online',
  pantry: 'Đã có ở nhà',
  unavailable: 'Chưa đọc được danh mục Abby',
  missing: 'Chưa tìm được sản phẩm phù hợp ở Abby',
  unconfirmed: 'Chưa xác minh được lượng mua hoặc tồn online',
}

const currency = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' })
const number = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 })

export function canAddRecipe(proposal: RecipeProposal) {
  return (
    (proposal.verified !== false || proposal.estimated === true) &&
    proposal.rows.some((row) => row.status === 'ready')
  )
}

export function RecipeArtifact({
  proposal,
  current,
  disabled,
  onApprove,
  onRefresh,
  onChooseAlternative,
  onChangeProduct,
}: {
  proposal: RecipeProposal
  current: boolean
  disabled: boolean
  onApprove?: () => void
  onRefresh?: () => void
  onChooseAlternative?: (url: string) => void
  onChangeProduct?: (ingredient: string) => void
}) {
  const canAdd = canAddRecipe(proposal)
  const partial = proposal.rows.some((row) => row.status !== 'ready' && row.status !== 'pantry')
  const shownSkus = new Set<string>()
  return (
    <section className="abby-stock-artifact recipe-artifact" aria-label="Phương án nguyên liệu">
      <header>
        <h3>{proposal.name}</h3>
      </header>
      {proposal.url ? (
        <p>
          <a href={proposal.url} target="_blank" rel="noreferrer">
            Xem nguồn công thức ↗
          </a>
        </p>
      ) : (
        <p>
          {proposal.estimated
            ? 'Định lượng ước tính bằng AI · Bạn xem lại trước khi duyệt'
            : 'Gợi ý nguyên liệu bằng AI · Chưa đối chiếu nguồn công thức'}
        </p>
      )}
      {proposal.yield && (
        <p>
          Định lượng gốc cho {proposal.yield}
          {proposal.scale !== 1 && <> · Đã nhân {number.format(proposal.scale)} lần</>}
        </p>
      )}
      {proposal.unknownScale && <p>Chưa quy đổi được khẩu phần theo nguồn công thức.</p>}
      <ul>
        {[...proposal.rows]
          .sort((left, right) => {
            const rank = (row: RecipeProposal['rows'][number]) =>
              row.status === 'ready' ? 0 : row.product ? 1 : row.status === 'pantry' ? 2 : 3
            return rank(left) - rank(right)
          })
          .map((row, index) => {
            const sku = row.product?.sku.toUpperCase()
            const shared = sku && shownSkus.has(sku)
            if (sku) shownSkus.add(sku)
            return (
              <li key={index}>
                <strong>{row.name}</strong>
                {row.amount !== null ? (
                  <p>
                    {number.format(row.amount) +
                      (row.unit === 'piece' ? ' đơn vị' : ' ' + row.unit)}
                  </p>
                ) : (
                  row.raw !== row.name && <p>{row.raw}</p>
                )}
                <small>{labels[row.status]}</small>
                {Boolean(row.pantryAmount) && (
                  <small>
                    Đã có {number.format(row.pantryAmount!)}{' '}
                    {row.unit === 'piece' ? 'đơn vị' : row.unit}
                    {row.missingAmount != null && (
                      <>
                        {' '}
                        · Còn thiếu {number.format(row.missingAmount)}{' '}
                        {row.unit === 'piece' ? 'đơn vị' : row.unit}
                      </>
                    )}
                  </small>
                )}
                {row.status === 'pantry' && !row.pantryAmount && (
                  <small>Giả định bạn có đủ lượng cần dùng ở trên</small>
                )}
                {row.pantryConversionUnknown && (
                  <small>Chưa có dữ liệu quy đổi lượng đang có, chưa tính số gói</small>
                )}
                {row.product &&
                  (shared ? (
                    <small>Dùng chung sản phẩm {sku}</small>
                  ) : (
                    <p>
                      <a href={row.product.url} target="_blank" rel="noreferrer">
                        {row.product.name} ↗
                      </a>
                    </p>
                  ))}
                <RecipeProductAlternatives products={row.otherProducts} />
                {row.subtotal !== undefined && (
                  <small>
                    {row.quantity === 0
                      ? 'Đã tính chung trong cùng sản phẩm'
                      : `${row.quantity} đơn vị bán · ${currency.format(row.subtotal)}`}
                  </small>
                )}
                {row.status === 'ready' && row.reason && <small>{row.reason}</small>}
                {row.leftover !== undefined && (
                  <small>
                    Dư {number.format(row.leftover)} {row.unit === 'piece' ? 'đơn vị' : row.unit}
                  </small>
                )}
                {current && row.product && onChangeProduct && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={disabled}
                    onClick={() => onChangeProduct(row.name)}
                  >
                    Đổi lựa chọn
                  </button>
                )}
              </li>
            )
          })}
      </ul>
      {canAdd && (
        <p>
          Tạm tính phần đã tìm được <strong>{currency.format(proposal.subtotal)}</strong> · Chưa gồm
          phí giao
        </p>
      )}
      {partial && <p>Phương án còn thiếu nguyên liệu.</p>}
      {proposal.alternative && (
        <p>
          {proposal.alternative.explanation}{' '}
          <a href={proposal.alternative.url} target="_blank" rel="noreferrer">
            {proposal.alternative.name} ↗
          </a>
        </p>
      )}
      {!!proposal.steps?.length && (
        <section aria-label="Cách làm gợi ý">
          <h4>Cách làm gợi ý</h4>
          <ol>
            {proposal.steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        </section>
      )}
      {!!proposal.assumptions?.length && (
        <details>
          <summary>Giả định đang dùng</summary>
          <ul>
            {proposal.assumptions.map((assumption, index) => (
              <li key={index}>{assumption}</li>
            ))}
          </ul>
        </details>
      )}
      {current && (
        <div className="artifact-actions">
          {canAdd && onApprove && (
            <button
              type="button"
              className="secondary"
              data-demo-cart-add
              disabled={disabled}
              onClick={onApprove}
            >
              {proposal.estimated
                ? 'Thêm giỏ theo định lượng ước tính'
                : partial
                  ? 'Thêm phần đã xác minh vào giỏ'
                  : 'Thêm nguyên liệu vào giỏ'}
            </button>
          )}
          {onRefresh && (
            <button type="button" className="secondary" disabled={disabled} onClick={onRefresh}>
              Kiểm tra lại giá và hàng
            </button>
          )}
          {proposal.alternative && onChooseAlternative && (
            <button
              type="button"
              className="secondary"
              disabled={disabled}
              onClick={() => onChooseAlternative(proposal.alternative!.url)}
            >
              Xem phương án theo công thức thay thế
            </button>
          )}
        </div>
      )}
    </section>
  )
}
