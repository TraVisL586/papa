const entryColumns = `t.id, t.label, t.amount_vnd AS "amountVnd", t.occurred_at AS "occurredAt",
  t.posted_revision AS "postedRevision", t.reference, t.sender_id AS "senderId", t.memo`

export class WalletLedgerRangeError extends RangeError {}

function safeAmount(amount) {
  const value = Number(amount)
  if (!Number.isSafeInteger(value))
    throw new WalletLedgerRangeError('Wallet ledger amount is out of range')
  return value
}

function transactionView({ postedRevision, ...entry }) {
  return {
    ...entry,
    amountVnd: safeAmount(entry.amountVnd),
    occurredAt: entry.occurredAt.toISOString(),
    status: postedRevision == null ? 'pending' : 'posted',
  }
}

export async function readDemoTransactions(db, recipient) {
  const { rows } = await db.query(
    `SELECT ${entryColumns}
    FROM wallet_demo_transactions t WHERE t.recipient = $1 ORDER BY t.occurred_at DESC, t.id`,
    [recipient],
  )
  return rows.map(transactionView)
}

export async function readWalletLedger(db, recipient) {
  const { rows } = await db.query(
    `SELECT w.revision, w.balance_vnd AS "snapshotBalanceVnd",
      w.balance_recorded_at AS "balanceRecordedAt", w.balance_revision AS "balanceRevision", w.bill, w.finance_studio AS "financeStudio",
      ${entryColumns}, p.description AS "checkoutDescription"
    FROM wallet_demo_sessions w LEFT JOIN wallet_demo_transactions t USING (recipient)
    LEFT JOIN test_payments p ON p.recipient = t.recipient AND p.id::text = substr(t.id, 8)
      AND t.id LIKE 'stripe:%' AND t.reference = p.stripe_checkout_session_id
    WHERE w.recipient = $1 ORDER BY t.occurred_at DESC, t.id`,
    [recipient],
  )
  if (!rows.length) return undefined
  const { revision, snapshotBalanceVnd, balanceRecordedAt, balanceRevision, bill, financeStudio } =
    rows[0]
  const ledger = rows.filter((row) => row.id !== null)
  // A wallet edit sets an absolute balance. Apply only postings made after that snapshot.
  const postedDelta = ledger.reduce(
    (total, entry) =>
      entry.postedRevision > balanceRevision ? total + BigInt(entry.amountVnd) : total,
    0n,
  )
  const pendingIncoming = ledger.reduce(
    (total, entry) =>
      entry.postedRevision === null && BigInt(entry.amountVnd) > 0n
        ? total + BigInt(entry.amountVnd)
        : total,
    0n,
  )
  return {
    revision,
    balanceVnd:
      snapshotBalanceVnd == null ? null : safeAmount(BigInt(snapshotBalanceVnd) + postedDelta),
    balanceRecordedAt,
    pendingIncomingVnd: safeAmount(pendingIncoming),
    bill,
    financeStudio,
    transactions: ledger.map(
      ({
        id,
        label,
        amountVnd,
        occurredAt,
        postedRevision,
        reference,
        senderId,
        memo,
        checkoutDescription,
      }) =>
        transactionView({
          id,
          label,
          amountVnd,
          occurredAt,
          postedRevision,
          reference,
          senderId,
          memo: memo ?? checkoutDescription ?? null,
        }),
    ),
  }
}

export async function lockDemoWalletLedger(client, recipient) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 1))', [recipient])
}

export async function seedDemoWallet(
  client,
  recipient,
  { balanceVnd, electricityVnd, electricityDueDate },
) {
  await lockDemoWalletLedger(client, recipient)
  const bill = {
    electricity: { amountVnd: electricityVnd, dueDate: electricityDueDate, paid: false },
  }
  await client.query(
    `INSERT INTO wallet_demo_sessions
    (recipient, revision, balance_vnd, balance_recorded_at, balance_revision, bill)
    VALUES ($1, 1, $2, CASE WHEN $2::bigint IS NOT NULL THEN now() END, 1, $3)
    ON CONFLICT (recipient) DO NOTHING`,
    [recipient, balanceVnd ?? null, JSON.stringify(bill)],
  )
}

async function advanceRevision(client, recipient) {
  const {
    rows: [row],
  } = await client.query(
    `UPDATE wallet_demo_sessions SET revision = revision + 1
    WHERE recipient = $1 RETURNING revision`,
    [recipient],
  )
  return row.revision
}

export async function upsertDemoTransaction(client, recipient, input) {
  await lockDemoWalletLedger(client, recipient)
  const { id, label, amountVnd, status, reference = null, senderId = null, memo = null } = input
  const occurredAt = new Date(input.occurredAt).toISOString()
  const {
    rows: [row],
  } = await client.query(
    `SELECT ${entryColumns} FROM wallet_demo_transactions t
    WHERE t.recipient = $1 AND t.id = $2`,
    [recipient, id],
  )
  if (row) {
    const stored = transactionView(row)
    if (
      stored.label !== label ||
      stored.amountVnd !== amountVnd ||
      stored.occurredAt !== occurredAt ||
      stored.reference !== reference ||
      stored.senderId !== senderId ||
      stored.memo !== memo
    ) {
      return { conflict: true }
    }
    if (stored.status === 'posted' || status === 'pending') return { ...stored, changed: false }
    const revision = await advanceRevision(client, recipient)
    await client.query(
      `UPDATE wallet_demo_transactions SET posted_revision = $3
      WHERE recipient = $1 AND id = $2`,
      [recipient, id, revision],
    )
    await readWalletLedger(client, recipient)
    return { ...stored, status, changed: true }
  }

  await seedDemoWallet(client, recipient, { electricityVnd: null, electricityDueDate: null })
  const revision = await advanceRevision(client, recipient)
  await client.query(
    `INSERT INTO wallet_demo_transactions
    (recipient, id, label, amount_vnd, occurred_at, posted_revision, reference, sender_id, memo)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      recipient,
      id,
      label,
      amountVnd,
      occurredAt,
      status === 'posted' ? revision : null,
      reference,
      senderId,
      memo,
    ],
  )
  await readWalletLedger(client, recipient)
  return { id, label, amountVnd, occurredAt, status, reference, senderId, memo, changed: true }
}

export async function removeDemoTransactions(client, recipient, ids) {
  await lockDemoWalletLedger(client, recipient)
  // A manual snapshot may already include old fixture entries. Reverse those entries before replacing them.
  const { rowCount } = await client.query(
    `WITH removed AS (
      DELETE FROM wallet_demo_transactions
      WHERE recipient = $1 AND id = ANY($2::text[]) AND id LIKE 'fixture:%'
      RETURNING amount_vnd, posted_revision
    )
    UPDATE wallet_demo_sessions w SET revision = revision + 1,
      balance_vnd = balance_vnd - COALESCE((SELECT sum(amount_vnd)
        FROM removed WHERE posted_revision <= w.balance_revision), 0)
    WHERE w.recipient = $1 AND EXISTS (SELECT 1 FROM removed)`,
    [recipient, ids],
  )
  if (rowCount) await readWalletLedger(client, recipient)
}
