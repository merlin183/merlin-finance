import {z} from 'zod';
import {incentiveBreakdownSchema, type IncentiveBreakdown, type IncentivePeriod, type IncentiveRow} from './incentive-settlement';

const evidenceSchema = z.object({
  ownerId: z.string().uuid(),
  businessName: z.string().min(1).max(200),
  rows: z.array(z.object({
    periodId: z.string().min(1).max(80),
    rowId: z.string().min(1).max(80),
    from: z.string(),
    to: z.string(),
    breakdown: incentiveBreakdownSchema,
  }).strict()).max(366),
}).strict();

type Book = {businessName: string; version: number; periods: IncentivePeriod[]};

const reconciliationPrefix = '입출금 대사 · ';
const wholeWon = /^(?:0|[1-9]\d{0,12}|[1-9]\d{0,2}(?:,\d{3}){1,4})$/;

// Match decimal net revenue without losing low-order digits to floating point.
function decimalKey(value: string) {
  const [whole, fraction = ''] = value.split('.');
  return whole + '.' + fraction.padEnd(6, '0');
}

/** The saved source explains the base only. Adjustments are applied by the settlement engine. */
function reconciledBreakdown(row: IncentiveRow): IncentiveBreakdown | undefined {
  const [header, revenueLine, ...items] = row.source.split(/\r?\n/);
  const source = header.slice(reconciliationPrefix.length).trim();
  const match = /^토스 정산 \| ([\d,]+)(\.\d{1,6})?원$/.exec(revenueLine);
  if (!source || !match || !wholeWon.test(match[1]) || !items.length) return;
  const revenue = match[1].replaceAll(',', '') + (match[2] ?? '');
  if (decimalKey(revenue) !== decimalKey(row.revenue) || (row.revenueBasis && match[2])) return;

  const cost: IncentiveBreakdown['cost'] = [];
  for (const item of items) {
    const line = /^비용 ([^|]+) \| ([\d,]+)원$/.exec(item);
    if (!line || !wholeWon.test(line[2])) return;
    const label = line[1].trim();
    const amount = Number(line[2].replaceAll(',', ''));
    if (!amount || cost.some(entry => entry.label === label)) return;
    cost.push({group: label, label, amount, source});
  }
  if (cost.reduce((sum, item) => sum + item.amount, 0) !== row.eligibleCosts) return;
  const parsed = incentiveBreakdownSchema.safeParse(row.revenueBasis && revenue !== '0'
    ? {cost, revenue: [{group: '정산', label: '토스 정산', amount: Number(revenue), source, channel: 'toss'}]}
    : {cost, revenue: [], revenueBaseChannel: {channel: 'toss', expectedSourceRevenue: row.revenue}});
  return parsed.success ? parsed.data : undefined;
}

function privateEvidence(book: Book, ownerId: string, raw: string | undefined) {
  if (!raw) return;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return;
  }
  const evidence = evidenceSchema.safeParse(data);
  if (!evidence.success || evidence.data.ownerId !== ownerId || evidence.data.businessName !== book.businessName) {
    return;
  }
  const byIdentity = new Map(evidence.data.rows.map(row => [JSON.stringify([row.periodId, row.rowId]), row]));
  return byIdentity.size === evidence.data.rows.length ? byIdentity : undefined;
}

/** Attach read-only evidence to the scope and date range of an authorized book. */
export function attachIncentiveBreakdowns(book: Book, ownerId: string, raw: string | undefined): Book {
  const byIdentity = privateEvidence(book, ownerId, raw);
  if (!byIdentity && !book.periods.some(period => period.rows.some(row => row.source.startsWith(reconciliationPrefix)))) return book;
  return {...book, periods: book.periods.map(period => ({
    ...period,
    rows: period.rows.map(row => {
      // Never revive an older server snapshot if an explicit reconciliation became stale.
      if (row.source.startsWith(reconciliationPrefix)) return {...row, breakdown: reconciledBreakdown(row)};
      const source = byIdentity?.get(JSON.stringify([period.id, row.id]));
      return source && source.from === row.from && source.to === row.to
        ? {...row, breakdown: source.breakdown}
        : row;
    }),
  }))};
}
