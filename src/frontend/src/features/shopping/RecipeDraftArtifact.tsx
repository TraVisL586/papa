import { RecipeProductAlternatives } from './RecipeArtifact'

export type RecipeDraft = {
  name: string
  url?: string
  yield?: string
  verified?: boolean
  estimated?: boolean
  steps?: string[]
  rows: {
    id: string
    name: string
    raw?: string
    status: 'found' | 'candidate' | 'not_found' | 'pending' | 'pantry'
    products: { name: string; sku?: string; url?: string }[]
  }[]
}

export function RecipeDraftArtifact({ draft }: { draft: RecipeDraft }) {
  const shownSkus = new Set<string>()
  return (
    <section className="abby-stock-artifact recipe-artifact" aria-label="Công thức và nguyên liệu">
      <header>
        <h3>{draft.name}</h3>
      </header>
      {draft.url && (
        <p>
          <a href={draft.url} target="_blank" rel="noreferrer">
            Xem nguồn công thức ↗
          </a>
        </p>
      )}
      {!draft.verified && (
        <p>{draft.estimated ? 'Định lượng ước tính bằng AI' : 'Công thức chưa đối chiếu nguồn'}</p>
      )}
      {draft.yield && <p>Định lượng gốc cho {draft.yield}</p>}
      <ul>
        {draft.rows.map((row) => {
          const [primary, ...alternatives] = row.status === 'pantry' ? [] : row.products
          const sku = primary?.sku?.toUpperCase()
          const shared = sku && shownSkus.has(sku)
          if (sku) shownSkus.add(sku)
          return (
            <li key={row.id}>
              <strong>{row.raw || row.name}</strong>
              {primary && (
                <>
                  <small>
                    {shared
                      ? `Dùng chung sản phẩm ${sku}`
                      : `${row.status === 'found' ? 'Đã chọn' : 'Gợi ý từ Abby'} · ${primary.name}`}
                  </small>
                  <RecipeProductAlternatives products={alternatives} />
                </>
              )}
              {row.status === 'not_found' && (
                <small>Chưa tìm thấy nguyên liệu phù hợp ở Abby</small>
              )}
              {row.status === 'pantry' && <small>Đã có ở nhà</small>}
            </li>
          )
        })}
      </ul>
      {!!draft.steps?.length && (
        <section aria-label="Cách làm gợi ý">
          <h4>Cách làm gợi ý</h4>
          <ol>
            {draft.steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        </section>
      )}
    </section>
  )
}
