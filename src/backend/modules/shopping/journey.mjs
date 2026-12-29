import { createAbbyStockArtifact } from '../agent/skills/abby-shopping-artifacts/index.mjs'
import { getProductOffers, getProducts, normalize, searchProducts } from './abby.mjs'
import { branchStatus } from './stock.mjs'

export const outlets = [
  ['Thủ Đức', 'Số 1 Chu Mạnh Trinh, TP.HCM'],
  ['Phan Huy Thực', '74 Phan Huy Thực, TP.HCM'],
  ['Nơ Trang Long', '298/1 Nơ Trang Long, TP.HCM'],
  ['Nguyễn Oanh', '41/9 Nguyễn Oanh, TP.HCM'],
  ['Văn Quán', 'Hà Nội'],
  ['Hoàng Quốc Việt', 'Hà Nội'],
]

const dishes = {
  brownie: {
    name: 'Brownie mini',
    unit: 'mẻ',
    note: 'Dùng 1 set mini và 1 quả trứng mỗi mẻ, theo hướng dẫn Abby.',
    options: [
      [
        { id: 561181, use: 1, pack: 1 },
        { id: 477036, pantry: 'egg', use: 1, pack: 10 },
      ],
    ],
  },
  matcha: {
    name: 'Matcha latte',
    unit: 'ly',
    note: 'Định lượng gợi ý mỗi ly là 2 g matcha và 150 ml sữa. Có thể dùng đá ở nhà.',
    options: [565589, 565330]
      .map((id, index) => [
        { id, use: 2, pack: index === 0 ? 10 : 50 },
        { id: 100366, pantry: 'milk', use: 150, pack: 220 },
      ])
      .concat(
        [565589, 565330].map((id, index) => [
          { id, use: 2, pack: index === 0 ? 10 : 50 },
          { id: 100385, pantry: 'milk', use: 150, pack: 1000 },
        ]),
      ),
  },
  hotpot: {
    name: 'Lẩu cà chua',
    unit: 'nồi',
    note: 'Mỗi nồi dùng 1 gói cốt và gợi ý 1 gói bắp bò, 1 gói viên thả lẩu. Rau, nấm và bún có thể mua thêm ngoài giỏ.',
    options: [
      [
        { id: 459224, use: 1, pack: 1 },
        { id: 461622, pantry: 'beef', use: 1, pack: 1 },
        { id: 455218, pantry: 'balls', use: 1, pack: 1 },
      ],
    ],
  },
}

export const pantryLabels = { egg: 'Trứng', milk: 'Sữa', beef: 'Bắp bò', balls: 'Viên thả lẩu' }
export const dishLabels = Object.fromEntries(
  Object.entries(dishes).map(([key, dish]) => [key, dish.name]),
)
export const initialState = () => ({ dish: null, count: 1, budget: null, branch: null, pantry: [] })

export function rulesDelta(message) {
  const s = normalize(message)
  const delta = {}
  if (/brownie/.test(s)) delta.dish = 'brownie'
  if (/matcha/.test(s)) delta.dish = 'matcha'
  if (/lau/.test(s)) delta.dish = 'hotpot'
  const count = s.match(/\b(\d{1,3})\s*(?:me|ly|noi)\b/)
  if (count) delta.count = Number(count[1])
  const cap = s.match(/\b(\d{1,3}(?:[.,]\d+)?)\s*(k|nghin|ngan|trieu)\b/)
  const dong = s.match(/\b(\d[\d., ]{3,})\s*(?:d|dong)\b/)
  if (cap)
    delta.budget = Math.round(Number(cap[1].replace(',', '.')) * (cap[2] === 'trieu' ? 1e6 : 1000))
  else if (dong) delta.budget = Number(dong[1].replace(/\D/g, ''))
  if (/bo ngan sach|khong gioi han|khong can gioi han/.test(s)) delta.budget = null
  const branch = outlets.find(([name]) => s.includes(normalize(name)))
  if (branch) delta.branch = branch[0]
  else if (/giao hang|mua online|bo chi nhanh/.test(s)) delta.branch = null
  else if (
    /\b(?:ghe|chon|lay tai|mua tai)\s+(?:chi nhanh\s+)?(?:abby\s+)?(?:quan\s*7|q\.?\s*7)\b/.test(s)
  )
    delta.branch = 'Phan Huy Thực'
  const clauses = s.split(/[,.;]|\bnhung\b|\bcon\b/)
  const add = new Set(),
    remove = new Set()
  for (const clause of clauses) {
    for (const [key, label] of Object.entries(pantryLabels)) {
      if (!clause.includes(normalize(label))) continue
      if (/het |khong (?:co|con)|mua them|chua co/.test(clause)) {
        remove.add(key)
        add.delete(key)
      } else if (/co san|nha co|da co|khoi mua/.test(clause)) {
        add.add(key)
        remove.delete(key)
      }
    }
  }
  if (add.size) delta.addPantry = [...add]
  if (remove.size) delta.removePantry = [...remove]
  return delta
}

export function applyDelta(state, delta) {
  const next = { ...state, pantry: [...state.pantry] }
  if (Object.hasOwn(dishes, delta.dish)) {
    if (state.dish && state.dish !== delta.dish) next.count = 1
    next.dish = delta.dish
  }
  if (Number.isInteger(delta.count) && delta.count >= 1 && delta.count <= 30)
    next.count = delta.count
  if (
    delta.budget === null ||
    (Number.isSafeInteger(delta.budget) && delta.budget >= 0 && delta.budget <= 50_000_000)
  )
    next.budget = delta.budget
  if (delta.branch === null || outlets.some(([name]) => name === delta.branch))
    next.branch = delta.branch
  const validPantry = (values) =>
    Array.isArray(values) ? values.filter((key) => Object.hasOwn(pantryLabels, key)) : []
  const remove = validPantry(delta.removePantry)
  next.pantry = [...new Set([...next.pantry, ...validPantry(delta.addPantry)])].filter(
    (key) => !remove.includes(key),
  )
  return next
}

export async function constructPlan(state, readStock, { recipeIndex, fresh = false } = {}) {
  const dish = dishes[state.dish]
  if (!dish) return null
  const recipes = dish.options.map((option) =>
    option.filter((row) => !state.pantry.includes(row.pantry)),
  )
  const ids = [...new Set(recipes.flat().map((row) => row.id))]
  const products = new Map((await getProducts(ids, { fresh })).map((item) => [item.id, item]))
  const inventories = state.branch ? await readStock([...products.values()], { fresh }) : new Map()
  const evaluated = recipes.map((recipe, index) => {
    const rows = recipe.map((row) => {
      const product = products.get(row.id)
      return product
        ? { ...product, pack: row.pack, quantity: Math.ceil((row.use * state.count) / row.pack) }
        : null
    })
    const items = rows.filter(Boolean)
    const allSkus = items.length > 0 && rows.every((row) => row?.sku)
    const complete = allSkus && items.every((item) => item.price !== null)
    const total = complete ? items.reduce((sum, item) => sum + item.price * item.quantity, 0) : null
    const branch = state.branch ? branchStatus(items, inventories, state.branch) : null
    if (branch && !allSkus && branch.outcome === 'listed') branch.outcome = 'unknown'
    return {
      items,
      allSkus,
      complete,
      total,
      branch,
      recipeIndex: index,
      online: complete && items.every((item) => item.online === true),
    }
  })
  const score = (option) =>
    !option.complete
      ? 3
      : state.branch
        ? { listed: 0, unknown: 1, short: 2 }[option.branch.outcome]
        : option.online
          ? 0
          : 2
  const plan =
    evaluated[recipeIndex] ??
    [...evaluated].sort(
      (a, b) => score(a) - score(b) || (a.total ?? Infinity) - (b.total ?? Infinity),
    )[0]
  const alternatives = []
  if (plan.allSkus && plan.branch?.outcome === 'short') {
    for (const [name, address] of outlets) {
      if (name === state.branch) continue
      if (branchStatus(plan.items, inventories, name).outcome === 'listed')
        alternatives.push({
          id: 'branch:' + name,
          kind: 'branch',
          branch: name,
          address,
          recipeIndex: plan.recipeIndex,
          total: plan.total,
          items: plan.items,
        })
    }
    const contains = (items, target) =>
      items.some((item) => item.id === target.id && item.quantity === target.quantity)
    const describe = (items) => items.map((item) => item.name + ' × ' + item.quantity + ' gói')
    for (const option of evaluated) {
      if (!option.complete || option.branch?.outcome !== 'listed') continue
      const removed = plan.items.filter((item) => !contains(option.items, item))
      const added = option.items.filter((item) => !contains(plan.items, item))
      if (removed.length || added.length)
        alternatives.push({
          id: 'recipe:' + option.recipeIndex,
          kind: 'recipe',
          branch: state.branch,
          recipeIndex: option.recipeIndex,
          total: option.total,
          items: option.items,
          changes: { removed: describe(removed), added: describe(added) },
        })
    }
  }
  return {
    ...plan,
    alternatives,
    dish: dish.name,
    unit: dish.unit,
    note: dish.note,
    fetchedAt: new Date().toISOString(),
    budgetResult:
      state.budget === null || plan.total === null
        ? null
        : plan.total <= state.budget
          ? 'within'
          : 'over',
  }
}

export function shortageReply(plan) {
  if (plan.branch?.outcome !== 'short') return null
  const missing = plan.branch.details
    .filter((item) => item.outcome === 'short')
    .map(
      (item) =>
        item.name +
        ' (' +
        item.sku +
        ', ' +
        (item.missing === null
          ? 'cần ' + item.required + ' gói'
          : 'thiếu ' +
            item.missing +
            ' gói, cần ' +
            item.required +
            ', bảng tồn ghi còn ' +
            item.quantity) +
        ')',
    )
  const suggestions = plan.alternatives
    .slice(0, 2)
    .map((option) =>
      option.kind === 'branch'
        ? 'đổi sang Abby ' + option.branch
        : 'đổi sang ' + option.changes.added.join(', ') + ' tại Abby ' + option.branch,
    )
  return (
    'Abby ' +
    plan.branch.name +
    ' đang thiếu ' +
    missing.join(', ') +
    '. ' +
    (suggestions.length
      ? 'Để mua đủ giỏ, bạn có thể ' +
        suggestions.join(' hoặc ') +
        '. Chọn phương án trong giỏ để tiếp tục.'
      : 'Mình chưa xác minh được phương án đủ hàng cho cả giỏ.')
  )
}

async function findDishProducts(session, dish, message, mode) {
  let results = []
  let sourceNote = 'Mình chưa tìm thấy sản phẩm phù hợp trong danh mục Abby.'
  try {
    results = await searchProducts(dish)
    if (results.length) sourceNote = 'Mình tìm thấy các sản phẩm Abby dưới đây để bạn xem tiếp.'
  } catch {
    sourceNote = 'Mình chưa đọc được danh mục Abby. Bạn có thể thử lại.'
  }
  const location = /\b(?:quan\s*7|q\.?\s*7)\b/.test(normalize(message))
    ? ' Ở khu vực Quận 7, bạn có thể hỏi mình kiểm tra từng sản phẩm tại Abby Phan Huy Thực.'
    : ''
  const firstSku = results.find((item) => item.sku)
  session.pendingState = null
  return {
    state: session.state,
    plan: session.view?.plan ?? null,
    mode,
    results,
    artifact: firstSku ? createAbbyStockArtifact(firstSku) : undefined,
    sourceUnavailable: session.view?.sourceUnavailable ?? false,
    reply:
      'Mình chưa có công thức đã xác minh để tính giỏ cho ' + dish + '. ' + sourceNote + location,
  }
}

export async function turn(session, message, interpret, readStock, readAvailability) {
  let mode = 'form'
  let delta = rulesDelta(message)
  const parsed = normalize(message).trim()
  if (
    interpret &&
    /^(?:(?:tui|toi|minh|em|to)\s+)?(?:(?:muon|can)\s+)?lam\s+(?:banh\s+)?flan(?:\s+(?:a|nhe|nha|voi))?[.!\s]*$/.test(
      parsed,
    )
  ) {
    return findDishProducts(session, 'flan', message, 'form')
  }
  const confirmedBrownie =
    delta.dish === 'brownie' &&
    delta.count >= 1 &&
    delta.count <= 30 &&
    (delta.addPantry?.includes('egg') || delta.removePantry?.includes('egg')) &&
    /^(?:(?:(?:minh|toi|em)\s+)?(?:can|muon)\s+|giup minh\s+)?(?:lam|len gio|mua nguyen lieu)\b/.test(
      parsed,
    ) &&
    !/\?|\b(?:bao nhieu|con hang khong|co du khong|(?:dung|khong can|chua can) (?:len gio|them vao gio))\b/.test(
      parsed,
    )
  if (interpret && !confirmedBrownie) {
    try {
      const result = await interpret(message, session.pendingState ?? session.state)
      const otherDish =
        result.unsupportedDish ??
        (result.delta?.dish && result.delta.dish !== 'brownie' ? result.delta.dish : null)
      if (otherDish) {
        return findDishProducts(session, otherDish, message, 'model')
      }
      if (result.question || result.answer) {
        if (result.question && result.delta)
          session.pendingState = applyDelta(session.pendingState ?? session.state, result.delta)
        let results = []
        let artifact
        let reply = result.question ?? result.answer
        if (result.productIds?.length) {
          try {
            const ids = [...new Set(result.productIds)]
            const offers = await getProductOffers(ids)
            const products = offers.filter((offer) => !offer.error)
            const mentionedBranch = outlets.find(([name]) =>
              new RegExp('\\b' + normalize(name) + '\\b').test(parsed),
            )?.[0]
            const branch = mentionedBranch ?? result.branch
            results =
              result.stock && products.length ? await readAvailability(products, branch) : products
            if (!results.length) {
              reply =
                'Mình chưa xác minh được các sản phẩm này trên Abby. Bạn có thể hỏi lại bằng tên sản phẩm.'
            } else if (result.stock) {
              reply = branch
                ? `Đây là kết quả kiểm tồn tại Abby ${branch.replace(/^abby\s+/i, '')}.`
                : 'Đây là kết quả kiểm tồn theo chi nhánh của các sản phẩm vừa tìm.'
            } else if (
              !result.stock &&
              !result.question &&
              !result.delta &&
              results.some((product) => product.sku)
            ) {
              const explicitSku = message.match(/\bB\d{3,9}\b/i)?.[0]?.toUpperCase()
              const selected =
                results.find((product) => product.sku === explicitSku && product.sku) ??
                results.find((product) => product.sku)
              if (explicitSku && selected.sku === explicitSku)
                results = [selected, ...results.filter((product) => product !== selected)]
              const summary = reply.replace(/(?:^|\s+)Bạn (?:có )?muốn [^?!]*\?\s*$/iu, '').trim()
              const nextStep = `Bạn muốn mình kiểm tra tồn SKU ${selected.sku} tại chi nhánh Abby nào?`
              reply = summary ? `${summary} ${nextStep}` : nextStep
              artifact = createAbbyStockArtifact(selected)
            }
          } catch {
            reply = 'Mình chưa đọc được danh mục Abby. Bạn có thể gửi lại câu hỏi để thử lại.'
          }
        }
        return {
          state: session.state,
          plan: session.view?.plan ?? null,
          mode: 'model',
          reply,
          results,
          artifact,
          sourceUnavailable: session.view?.sourceUnavailable ?? false,
        }
      }
      delta = result.delta ?? {}
      mode = 'model'
    } catch {
      return {
        state: session.state,
        plan: session.view?.plan ?? null,
        mode: 'fallback',
        sourceUnavailable: session.view?.sourceUnavailable ?? false,
        reply: 'PAPA chưa xử lý được tin nhắn này. Bạn có thể thử lại sau.',
      }
    }
  }
  const currentOption = session.view?.plan?.alternatives?.find(
    (option) => option.kind === 'branch' && option.branch === delta.branch,
  )
  if (currentOption && delta.branch !== session.state.branch && !session.view.sourceUnavailable) {
    return {
      state: session.state,
      plan: session.view.plan,
      mode,
      reply: 'Chọn phương án trong giỏ để mình kiểm tra lại giá và tồn trước khi chuyển chi nhánh.',
    }
  }
  const state = applyDelta(
    mode === 'model' ? (session.pendingState ?? session.state) : session.state,
    delta,
  )
  session.pendingState = null
  const labels = {
    dish: 'món',
    count: 'số lượng',
    budget: 'ngân sách',
    branch: 'điểm ghé',
    pantry: 'đồ có sẵn',
  }
  const changes = Object.keys(labels)
    .filter((key) => JSON.stringify(state[key]) !== JSON.stringify(session.state[key]))
    .map((key) => labels[key])
  const recipeIndex =
    session.state.dish === state.dish ? session.view?.plan?.recipeIndex : undefined
  session.state = state
  if (!state.dish)
    return {
      state,
      plan: null,
      mode,
      changes,
      reply: 'Bạn muốn làm mấy mẻ brownie mini? Nhà đã có trứng chưa?',
    }
  try {
    const plan = await constructPlan(state, readStock, { recipeIndex })
    const ack = changes.length ? `Mình đã cập nhật ${changes.join(', ')}. ` : ''
    const unknownBranch = /\b(?:ghe|chi nhanh|lay hang)\b/.test(parsed)
    const reply =
      !changes.length && unknownBranch && !Object.hasOwn(delta, 'branch')
        ? 'Bạn có thể chọn một điểm Abby trong danh sách bên cạnh để mình kiểm tra lại.'
        : ack +
          (shortageReply(plan) ??
            (plan.budgetResult === 'over'
              ? 'Giỏ hiện vượt ngân sách theo giá danh mục.'
              : plan.branch?.outcome === 'unknown'
                ? 'Dữ liệu tại điểm này chưa đủ để xác nhận cả giỏ.'
                : 'Mình đã tính lại giỏ theo dữ liệu mới đọc từ Abby.'))
    return { state, plan, mode, changes, reply }
  } catch {
    const sameCart = changes.every((change) => change === labels.budget)
    return {
      state,
      plan: sameCart ? (session.view?.plan ?? null) : null,
      mode,
      changes,
      reply: 'Kết nối Abby đang gián đoạn, bạn có thể bấm kiểm tra lại.',
      sourceUnavailable: true,
    }
  }
}
