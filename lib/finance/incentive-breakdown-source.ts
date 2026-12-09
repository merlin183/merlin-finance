import {z} from 'zod';
import {incentiveBreakdownSchema, type IncentivePeriod} from './incentive-settlement';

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

/** Attach read-only evidence to the scope and date range of an authorized book. */
export function attachIncentiveBreakdowns(book: Book, ownerId: string, raw: string | undefined): Book {
  if (!raw) return book;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return book;
  }
  const evidence = evidenceSchema.safeParse(data);
  if (!evidence.success || evidence.data.ownerId !== ownerId || evidence.data.businessName !== book.businessName) {
    return book;
  }
  const byIdentity = new Map(evidence.data.rows.map(row => [JSON.stringify([row.periodId, row.rowId]), row]));
  if (byIdentity.size !== evidence.data.rows.length) return book;

  return {...book, periods: book.periods.map(period => ({
    ...period,
    rows: period.rows.map(row => {
      const source = byIdentity.get(JSON.stringify([period.id, row.id]));
      return source && source.from === row.from && source.to === row.to
        ? {...row, breakdown: source.breakdown}
        : row;
    }),
  }))};
}
