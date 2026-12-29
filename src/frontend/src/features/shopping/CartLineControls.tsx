export function CartLineControls({
  item,
  disabled,
  onQuantity,
  demoBrownie,
}: {
  item: { name: string; quantity: number }
  disabled: boolean
  onQuantity: (quantity: number) => void
  demoBrownie?: boolean
}) {
  return (
    <div className="cart-line-controls">
      <div className="cart-quantity" role="group" aria-label={`Số lượng ${item.name}`}>
        <button
          type="button"
          aria-label={`Giảm số lượng ${item.name}`}
          disabled={disabled || item.quantity <= 1}
          onClick={() => onQuantity(item.quantity - 1)}
        >
          −
        </button>
        <span className="cart-quantity-value">
          <span className="sr-only">Số lượng </span>
          {item.quantity}
        </span>
        <button
          type="button"
          data-demo-brownie-increase={demoBrownie ? '' : undefined}
          aria-label={`Tăng số lượng ${item.name}`}
          disabled={disabled || item.quantity >= 30}
          onClick={() => onQuantity(item.quantity + 1)}
        >
          +
        </button>
      </div>
      <button
        type="button"
        className="cart-remove"
        aria-label={`Xóa ${item.name}`}
        disabled={disabled}
        onClick={() => onQuantity(0)}
      >
        Xóa
      </button>
    </div>
  )
}
