import type { ShoppingProductSuggestionsWidget as Suggestions } from '../../../../../shared/generative-ui'
import { SourceLabel } from '../../../shared/ui/SourceLabel'
import { onlineLabel } from '../ProductResults'
import { ShoppingSourceLink, shoppingPrice } from './ShoppingCartPlannerWidget'
import { ShoppingProductThumbnail } from './ShoppingProductThumbnail'

const marketLabels = {
  products: 'Nguồn sản phẩm',
  stores: 'Nguồn nơi bán',
  ideas: 'Gợi ý mua ăn ngay',
}
const localTime = (value: string) =>
  new Date(value).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })

export function ShoppingProductSuggestionsWidget({ widget }: { widget: Suggestions }) {
  const { products, market } = widget.data
  return (
    <div className="genui-shopping">
      {!!products.length && (
        <ul className="genui-ws-list" aria-label="Sản phẩm Abby">
          {products.map((product, index) => (
            <li className="genui-ws-item" key={product.sku || index}>
              <div className="genui-shopping-product">
                <ShoppingProductThumbnail src={product.imageUrl} />
                <div className="genui-shopping-product-copy">
                  <div className="genui-ws-item-head">
                    <strong>
                      <ShoppingSourceLink url={product.url}>{product.name}</ShoppingSourceLink>
                    </strong>
                    <span className="genui-ws-price">{shoppingPrice(product.priceVnd)}</span>
                  </div>
                  <small className="genui-muted">
                    {[
                      product.sku,
                      onlineLabel(product.online),
                      product.proposedQuantity && `Đề xuất ${product.proposedQuantity} đơn vị bán`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </div>
              </div>
              {!!product.stock.length && (
                <ul className="genui-shopping-stock" aria-label="Tồn theo chi nhánh">
                  {product.stock.map((stock, stockIndex) => (
                    <li key={stockIndex}>
                      <span>{[stock.branch, stock.label].filter(Boolean).join(' · ')}</span>
                      <SourceLabel source={stock.source} />
                    </li>
                  ))}
                </ul>
              )}
              {product.stockUpdatedAt && (
                <small className="genui-muted">
                  Cập nhật tồn lúc {localTime(product.stockUpdatedAt)}
                </small>
              )}
            </li>
          ))}
        </ul>
      )}
      {market.map((batch, index) => (
        <section className="genui-shopping" key={index}>
          <h4>
            {marketLabels[batch.purpose]} · {batch.query}
          </h4>
          {batch.area && <small className="genui-muted">Khu vực tìm kiếm · {batch.area}</small>}
          {batch.status === 'unavailable' ? (
            <p>Mình chưa đọc được nguồn web lúc này.</p>
          ) : !batch.items.length ? (
            <p>Chưa tìm thấy nguồn phù hợp với lượt tra này.</p>
          ) : (
            <>
              <p className="genui-muted">
                Nguồn web tham khảo · Chưa xác minh giá, tồn kho và khoảng cách
              </p>
              <ul className="genui-ws-list">
                {batch.items.map((item) => (
                  <li className="genui-ws-item" key={item.url}>
                    <ShoppingSourceLink url={item.url}>{item.name}</ShoppingSourceLink>
                    <small className="genui-muted">{new URL(item.url).hostname}</small>
                    {item.description && <p>{item.description}</p>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {batch.readAt && <small className="genui-muted">Đọc lúc {localTime(batch.readAt)}</small>}
        </section>
      ))}
    </div>
  )
}
