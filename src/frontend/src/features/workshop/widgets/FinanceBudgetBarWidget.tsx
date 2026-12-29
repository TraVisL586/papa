import type { FinanceBudgetBarWidget as WidgetType } from '../../../../../shared/generative-ui'
import { FinanceBudgetBar } from '../../wallet/widgets/FinanceBudgetBar'

export function FinanceBudgetBarWidget({ widget }: { widget: WidgetType }) {
  return <FinanceBudgetBar widget={widget} />
}
