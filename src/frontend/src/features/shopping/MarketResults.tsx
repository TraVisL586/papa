export type MarketBatch = {
  query: string
  area?: string
  purpose: 'products' | 'stores' | 'ideas'
  status: 'found' | 'not_found' | 'unavailable'
  reason: string | null
  readAt: string
  items: {
    title: string
    url: string
    description: string
    source: 'web'
    price: null
    stock: 'unverified'
    distance: null
  }[]
}

function safeHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname
  } catch {
    return 'Liên kết ngoài'
  }
}

export function MarketResults({ batches }: { batches: MarketBatch[] }) {
  return (
    <div className="market-results">
      {batches.map((batch) => (
        <section
          className="shopping-artifact market-batch"
          key={JSON.stringify([batch.purpose, batch.query, batch.area])}
          aria-label={`Nguồn tham khảo cho ${batch.query}`}
        >
          <h3>
            {batch.purpose === 'stores'
              ? 'Nguồn nơi bán'
              : batch.purpose === 'ideas'
                ? 'Gợi ý mua ăn ngay'
                : 'Nguồn sản phẩm'}{' '}
            · {batch.query}
          </h3>
          {batch.area && <p>Khu vực tìm kiếm · {batch.area}</p>}
          {batch.status === 'unavailable' ? (
            <p>
              {batch.reason === 'missing_key' || batch.reason === 'access_denied'
                ? 'Nguồn tìm kiếm web hiện chưa được kết nối. Mình vẫn có thể tra các lựa chọn trong danh mục Abby.'
                : 'Mình chưa đọc được nguồn web lúc này. Các kết quả đã có vẫn được giữ để bạn xem.'}
            </p>
          ) : batch.status === 'not_found' ? (
            <p>
              Chưa tìm thấy nguồn phù hợp với lượt tra này. Bạn có thể đổi từ khóa hoặc mở rộng khu
              vực.
            </p>
          ) : (
            <>
              <p>
                Đây là các trang mình tìm được để bạn tham khảo. Giá, hàng tại cửa hàng và khoảng
                cách chưa xác minh.
              </p>
              <ul>
                {batch.items.map((item) => (
                  <li key={item.url}>
                    <a href={item.url} target="_blank" rel="noreferrer">
                      {item.title} ↗
                    </a>
                    <small>{safeHostname(item.url)} · Nguồn web</small>
                    {item.description && <p>{item.description}</p>}
                  </li>
                ))}
              </ul>
            </>
          )}
          <small>
            Đọc lúc{' '}
            {new Date(batch.readAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })} ·
            Chưa đặt hàng
          </small>
        </section>
      ))}
    </div>
  )
}
