import type { ShoppingCartPlannerWidget as Planner } from '../../../../../shared/generative-ui'
import { ShoppingProductThumbnail } from './ShoppingProductThumbnail'

const currency = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' })
export const shoppingPrice = (amount: number | null) =>
  amount === null ? 'Chưa có giá' : currency.format(amount)
const number = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 })

export function ShoppingSourceLink({
  url,
  children,
}: {
  url?: string | null
  children: React.ReactNode
}) {
  return url ? (
    <a className="genui-case-link" href={url} target="_blank" rel="noreferrer">
      {children} ↗
    </a>
  ) : (
    <>{children}</>
  )
}

export function ShoppingCartPlannerWidget({ widget }: { widget: Planner }) {
  const data = widget.data
  return (
    <div className="genui-shopping">
      {data.merchandiseTotalVnd !== null && (
        <div className="genui-subject">
          <span>
            Tạm tính phần đã tìm được <small className="genui-muted">· Chưa gồm phí giao</small>
          </span>
          <strong className="genui-ws-price">{shoppingPrice(data.merchandiseTotalVnd)}</strong>
        </div>
      )}
      <div className="genui-ws-tags">
        {data.count !== null && (
          <span className="genui-tag">
            {number.format(data.count)} {data.unit}
          </span>
        )}
        {data.branch && <span className="genui-tag">Chi nhánh {data.branch}</span>}
        {data.estimated && <span className="genui-tag genui-tag-warn">Định lượng ước tính</span>}
        {data.unverified && !data.estimated && (
          <span className="genui-tag genui-tag-warn">Chưa đối chiếu công thức</span>
        )}
        {data.budgetCapVnd !== null && (
          <span className="genui-tag">Trần chi {shoppingPrice(data.budgetCapVnd)}</span>
        )}
        {data.watch?.active && <span className="genui-tag genui-tag-ok">Đang theo dõi tồn</span>}
      </div>
      {data.recipeUrl && (
        <p>
          <ShoppingSourceLink url={data.recipeUrl}>Xem nguồn công thức</ShoppingSourceLink>
        </p>
      )}
      {data.recipeYield && <p className="genui-muted">Định lượng gốc cho {data.recipeYield}</p>}
      {!!data.items.length && (
        <ul className="genui-ws-list" aria-label="Sản phẩm Abby dự kiến mua">
          {data.items.map((item) => (
            <li className="genui-ws-item" key={item.id}>
              <div className="genui-shopping-product">
                <ShoppingProductThumbnail src={item.imageUrl} />
                <div className="genui-shopping-product-copy">
                  <div className="genui-ws-item-head">
                    <strong>
                      <ShoppingSourceLink url={item.productUrl}>{item.name}</ShoppingSourceLink> ×{' '}
                      {item.quantity}
                    </strong>
                    <span className="genui-ws-price">{shoppingPrice(item.lineTotalVnd)}</span>
                  </div>
                  {item.stockLabel && <small className="genui-muted">{item.stockLabel}</small>}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {!!data.pantryExcluded.length && (
        <p>
          <strong>Đã có ở nhà</strong> · {data.pantryExcluded.join(', ')}
        </p>
      )}
      {!!data.ingredients?.length && (
        <details className="genui-shopping-details" open={!data.items.length}>
          <summary>Định lượng và lựa chọn theo nguyên liệu</summary>
          <ul className="genui-ws-list">
            {data.ingredients.map((row, index) => (
              <li className="genui-ws-item" key={index}>
                <strong>{row.name}</strong>
                <small className="genui-muted">
                  {[row.amount === row.name ? '' : row.amount, row.status]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
                {row.product && (
                  <ShoppingSourceLink url={row.product.url}>{row.product.name}</ShoppingSourceLink>
                )}
                {!!row.alternatives.length && (
                  <ul>
                    {row.alternatives.map((option, optionIndex) => (
                      <li key={optionIndex}>
                        <ShoppingSourceLink url={option.url}>{option.name}</ShoppingSourceLink>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {!!data.alternatives.length && (
        <section aria-label="Phương án thay thế">
          <h4>Phương án thay thế</h4>
          <ul className="genui-ws-list">
            {data.alternatives.map((option) => (
              <li className="genui-ws-item" key={option.proposalId}>
                <ShoppingSourceLink url={option.url}>{option.summary}</ShoppingSourceLink>
                {option.branch && (
                  <small className="genui-muted">
                    {[option.branch, option.address].filter(Boolean).join(' · ')}
                  </small>
                )}
                {option.totalVnd !== null && <strong>{shoppingPrice(option.totalVnd)}</strong>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!data.steps?.length && (
        <details className="genui-shopping-details">
          <summary>Cách làm gợi ý</summary>
          <ol>
            {data.steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        </details>
      )}
      {!!data.assumptions?.length && (
        <details className="genui-shopping-details">
          <summary>Giả định đang dùng</summary>
          <ul>
            {data.assumptions.map((assumption, index) => (
              <li key={index}>{assumption}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
