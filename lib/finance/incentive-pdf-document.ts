import {formatIncentivePdfAmount, type IncentivePdfReport} from './incentive-pdf-model';

type AdminReport = Extract<IncentivePdfReport, {mode: 'admin'}>;
type IndividualReport = Extract<IncentivePdfReport, {mode: 'individual'}>;
type Month = AdminReport['rows'][number];
type Amount = Parameters<typeof formatIncentivePdfAmount>[0];
type Cell = {text: string; detail?: string; align?: 'left' | 'right'; excluded?: boolean};

const width = 595;
const height = 842;
const inset = 42;
const contentWidth = width - inset * 2;
const resolution = 2;
const pageEnd = height - 54;
const imagePrefix = 'data:image/jpeg;base64,';
const fonts = '"Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans CJK KR", sans-serif';
const ink = '#17263b';
const muted = '#486078';
const navy = '#174373';
const border = '#d7e1eb';
const tint = '#f0f5fb';
const red = '#a12e39';

function money(value: Amount, absent = '자료 없음') {
  return value === null || value === undefined ? absent : `${formatIncentivePdfAmount(value)}원`;
}

function percent(bps: number) {
  return `${(bps / 100).toLocaleString('ko-KR', {maximumFractionDigits: 2})}%`;
}

class ReportPages {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly pages: Uint8Array<ArrayBuffer>[] = [];
  private y = 55;

  constructor(private readonly modeLabel: string) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = width * resolution;
    this.canvas.height = height * resolution;
    const context = this.canvas.getContext('2d', {alpha: false});
    if (!context) throw new Error('PDF 문서를 그릴 수 없습니다.');
    this.ctx = context;
    this.ctx.scale(resolution, resolution);
    this.ctx.textBaseline = 'top';
    this.startPage();
  }

  private text(value: string, x: number, y: number, options: {size?: number; color?: string; bold?: boolean; right?: boolean; strike?: boolean} = {}) {
    const {size = 10, color = ink, bold = false, right = false, strike = false} = options;
    const ctx = this.ctx;
    ctx.font = `${bold ? '700' : '400'} ${size}px ${fonts}`;
    ctx.fillStyle = color;
    ctx.textAlign = right ? 'right' : 'left';
    ctx.fillText(value, x, y);
    if (strike) {
      const length = ctx.measureText(value).width;
      ctx.fillRect(right ? x - length : x, y + size * 0.62, length, 0.8);
    }
  }

  private wrap(value: string, maxWidth: number, size: number, bold = false) {
    const ctx = this.ctx;
    ctx.font = `${bold ? '700' : '400'} ${size}px ${fonts}`;
    const lines: string[] = [];
    for (const sourceLine of value.split(/\r\n|\r|\n/)) {
      let line = '';
      for (const word of sourceLine.trim().split(/\s+/)) {
        const joined = line ? `${line} ${word}` : word;
        if (ctx.measureText(joined).width <= maxWidth) {
          line = joined;
          continue;
        }
        if (line) lines.push(line);
        line = '';
        for (const character of word) {
          if (line && ctx.measureText(line + character).width > maxWidth) {
            lines.push(line);
            line = '';
          }
          line += character;
        }
      }
      lines.push(line);
    }
    return lines;
  }

  private startPage() {
    this.ctx.fillStyle = '#fff';
    this.ctx.fillRect(0, 0, width, height);
    this.text(`인센티브 정산 / ${this.modeLabel}`, inset, 26, {size: 9, color: navy, bold: true});
    this.ctx.fillStyle = border;
    this.ctx.fillRect(inset, 42, contentWidth, 0.8);
    this.y = 56;
  }

  private finishPage() {
    this.ctx.fillStyle = border;
    this.ctx.fillRect(inset, height - 42, contentWidth, 0.8);
    this.text(String(this.pages.length + 1), width - inset, height - 33, {size: 8, color: muted, right: true});
    const image = this.canvas.toDataURL('image/jpeg', 0.96);
    if (!image.startsWith(imagePrefix)) throw new Error('PDF 페이지 이미지를 만들 수 없습니다.');
    const raw = atob(image.slice(imagePrefix.length));
    this.pages.push(Uint8Array.from(raw, character => character.charCodeAt(0)));
  }

  newPage() {
    this.finishPage();
    this.startPage();
  }

  private ensure(heightNeeded: number) {
    if (this.y + heightNeeded <= pageEnd) return false;
    this.newPage();
    return true;
  }

  paragraph(value: string, {size = 10, color = ink, bold = false, after = 5}: {size?: number; color?: string; bold?: boolean; after?: number} = {}) {
    const lineHeight = size * 1.52;
    for (const line of this.wrap(value, contentWidth, size, bold)) {
      this.ensure(lineHeight);
      this.text(line, inset, this.y, {size, color, bold});
      this.y += lineHeight;
    }
    this.y += after;
  }

  heading(label: string, small = false) {
    this.ensure(small ? 84 : 92);
    this.y += small ? 8 : 11;
    this.paragraph(label, {size: small ? 11 : 15, color: small ? navy : ink, bold: true, after: 5});
  }

  cards(cards: {label: string; value: string}[]) {
    const gap = 10;
    const cardWidth = (contentWidth - (cards.length - 1) * gap) / cards.length;
    this.ensure(54);
    cards.forEach(({label, value}, index) => {
      const x = inset + index * (gap + cardWidth);
      this.ctx.fillStyle = tint;
      this.ctx.fillRect(x, this.y, cardWidth, 47);
      this.text(label, x + 11, this.y + 8, {size: 9, color: navy});
      this.text(value, x + cardWidth - 11, this.y + 23, {size: 15, color: ink, bold: true, right: true});
    });
    this.y += 54;
  }

  private layoutRow(cells: Cell[], widths: number[], header = false) {
    const segments = cells.map((cell, index) => ({
      ...cell,
      width: widths[index],
      lines: this.wrap(cell.text.replace(/\s+/g, ' '), widths[index] - 14, 9, header),
      detailLines: cell.detail ? this.wrap(cell.detail.replace(/\s+/g, ' '), widths[index] - 14, 8) : [],
    }));
    const rowHeight = 10 + Math.max(...segments.map(cell => cell.lines.length * 14 + cell.detailLines.length * 12));
    return {segments, rowHeight, header};
  }

  private paintRow({segments, rowHeight, header}: ReturnType<ReportPages['layoutRow']>) {
    if (header) {
      this.ctx.fillStyle = tint;
      this.ctx.fillRect(inset, this.y, contentWidth, rowHeight);
    }
    let x = inset;
    for (const cell of segments) {
      const right = cell.align === 'right';
      const textX = right ? x + cell.width - 7 : x + 7;
      let y = this.y + 5;
      for (const line of cell.lines) {
        this.text(line, textX, y, {size: 9, color: cell.excluded ? red : header ? navy : ink, bold: header, right, strike: cell.excluded});
        y += 14;
      }
      for (const line of cell.detailLines) {
        this.text(line, textX, y, {size: 8, color: muted, right});
        y += 12;
      }
      x += cell.width;
    }
    this.y += rowHeight;
    this.ctx.fillStyle = border;
    this.ctx.fillRect(inset, this.y, contentWidth, 0.65);
  }

  table(headers: Cell[], rows: Cell[][], widths: number[], continuedLabel?: string) {
    const header = this.layoutRow(headers, widths, true);
    let first = true;
    for (const cells of rows) {
      const row = this.layoutRow(cells, widths);
      const repeat = this.ensure(row.rowHeight + (first ? header.rowHeight : 0));
      if (repeat && continuedLabel) {
        this.paragraph(first ? continuedLabel : `${continuedLabel} (계속)`, {size: 10, color: navy, bold: true});
      }
      if (first || repeat) this.paintRow(header);
      this.paintRow(row);
      first = false;
    }
    this.y += 4;
  }

  finish() {
    this.finishPage();
    return pdfFromPages(this.pages);
  }
}

const labelCell = (text: string, detail?: string): Cell => ({text, detail});
const amountCell = (text: string, excluded = false): Cell => ({text, align: 'right', excluded});
const line = (label: string, value: string, source?: string, excluded = false): Cell[] => [labelCell(label, source), amountCell(value, excluded)];

function title(page: ReportPages, titleText: string, subtitle: string) {
  page.paragraph(titleText, {size: 23, bold: true, after: 5});
  page.paragraph(subtitle, {size: 11, color: muted, after: 10});
}

function reportPeriod(page: ReportPages, {period, coverage}: Pick<IncentivePdfReport, 'period' | 'coverage'>) {
  page.paragraph(`정산 기간  ${period.from} ~ ${period.to}\n지급 기준일  ${period.paymentDueDate}\n정산 상태  지급 확정 전`, {after: 8});
  const evidence = !coverage.hasData ? '입력된 정산 자료 없음' : coverage.through ? `입력된 자료 ${coverage.through}까지` : '입력된 일부 자료 반영';
  page.paragraph(`${evidence}${coverage.hasData ? coverage.complete ? ' / 기간 전체 입력' : ' / 일부 기간 입력' : ''}${coverage.hasDrafts ? ' / 초안 포함' : ''}`, {size: 9, color: muted});
  for (const range of coverage.missingRanges) page.paragraph(`미입력 기간  ${range.from} ~ ${range.to}`, {size: 9, color: muted});
}

function amountsTable(page: ReportPages, label: string, rows: Cell[][]) {
  page.table([labelCell('항목'), amountCell('금액')], rows, [contentWidth - 109, 109], label);
}

function individual(page: ReportPages, report: IndividualReport) {
  const {person} = report;
  title(page, '개인 인센티브 정산 보고서', report.businessName);
  reportPeriod(page, report);
  page.heading('대상자');
  page.paragraph(person.label, {size: 16, bold: true, after: 9});
  if (person.teamShareBps !== undefined) {
    page.cards([{label: '지급 예상 인센티브 (개인 + 팀)', value: money(person.totalAmount)}]);
    amountsTable(page, '개인 정산', [
      line(`개인 배분액 (배분 기준액 × ${percent(person.personalBps)})`, money(person.personalAmount)),
      line(`팀 배분액 (배분 기준액 × ${percent(person.teamShareBps)})`, money(person.teamAmount)),
      line('월 급여 (참고)', money(person.monthlySalary, '미등록')),
    ]);
    return;
  }
  page.cards([{label: '개인 인센티브', value: money(person.personalAmount)}]);
  amountsTable(page, '개인 정산', [
    line('월 급여 기준', money(person.monthlySalary, '미등록')),
    line('개인 배분율', percent(person.personalBps)),
    line('개인별 팀 배분', money(person.teamAmount, '미정')),
  ]);
}

function adminOverview(page: ReportPages, report: AdminReport) {
  const {totals, coverage} = report;
  title(page, '인센티브 정산 보고서', `${report.businessName} / ${report.period.label}`);
  reportPeriod(page, report);
  if (coverage.reviewedThrough) page.paragraph(`자료 검토 ${coverage.reviewedThrough}까지`, {size: 9, color: muted});
  page.heading('정산 요약');
  page.cards([
    {label: '매출 총액 (부가세 제외)', value: money(totals.revenue)},
    {label: '인정 비용 총액', value: money(totals.eligibleCosts)},
  ]);
  page.cards([
    {label: '차감 후 이익', value: money(totals.profit)},
    {label: `배분 기준액 (양수 이익 × ${percent(report.basisBps)})`, value: money(totals.distributableBase)},
  ]);
  page.heading('개인별 인센티브');
  const assigned = report.people.every(person => person.teamShareBps !== undefined);
  const share = (value: Amount, bps: number): Cell => ({
    ...amountCell(money(value)), detail: `기준액 × ${percent(bps)}`,
  });
  page.table([
    labelCell('대상'), amountCell('월 급여 (참고)'), amountCell('개인 배분액'), amountCell('팀 배분액'), amountCell('지급 예상액'),
  ], report.people.map(person => [
    labelCell(person.label), amountCell(money(person.monthlySalary, '미등록')),
    share(person.personalAmount, person.personalBps),
    person.teamShareBps === undefined ? amountCell('미정') : share(person.teamAmount, person.teamShareBps),
    amountCell(money(person.totalAmount)),
  ]), [83, 104, 106, 106, contentWidth - 399], '개인별 인센티브');
  amountsTable(page, '배분 합계', [
    line('개인 배분 소계', money(totals.personalTotal)),
    line(`${assigned ? '팀 배분 소계' : '팀 배분 재원'} (배분 기준액 × ${percent(report.teamBps)})`, money(totals.teamPoolAmount)),
    line(assigned ? '지급 예상 인센티브 합계' : '개인 배분과 팀 배분 재원 합계', money(totals.totalAllocation)),
  ]);
  if (report.rows.length === 0) return;
  page.heading('귀속 기간별 산출');
  page.table([
    labelCell('귀속 기간'), amountCell('매출 (부가세 제외)'), amountCell('인정 비용'), amountCell('차감 후 이익'), amountCell('자료 상태'),
  ], report.rows.map(month => [
    labelCell(`${month.from} ~ ${month.to}`), amountCell(money(month.revenue)), amountCell(money(month.eligibleCosts)),
    amountCell(money(month.profit)), amountCell(month.status === 'draft' ? '초안' : '검토 완료'),
  ]), [130, 108, 105, 105, contentWidth - 448], '귀속 기간별 산출');
}

function breakdownRows(lines: NonNullable<Month['breakdown']>['cost'], excluded = false) {
  return lines.map(item => line(`${item.group} / ${item.label}`, money(item.amount), item.source, excluded));
}

function adminMonth(page: ReportPages, month: Month) {
  const period = `${month.from} ~ ${month.to}`;
  const revenue = month.breakdown?.revenue ?? [];
  const costs = month.breakdown?.cost ?? [];
  const excluded = month.breakdown?.excludedCosts ?? [];
  page.heading(period);
  page.paragraph(`자료 상태  ${month.status === 'draft' ? '초안' : '검토 완료'}\n출처  ${month.source}`, {size: 9, color: muted});
  if (month.note) page.paragraph(month.note, {size: 9, color: muted});
  page.heading('매출 구성', true);
  amountsTable(page, `${period} 매출 구성`, [
    line('매출 총액 (부가세 제외)', money(month.revenue)),
    line('기준 매출 (부가세 제외)', money(month.baseRevenue)),
    ...(month.vatDeduction === null ? [] : [
      line('부가세 포함 원본', money(month.sourceRevenue)),
      line('분리한 부가세', money(month.vatDeduction)),
    ]),
    ...breakdownRows(revenue),
    ...(month.revenueBreakdownDifference && month.revenueBreakdownDifference.numerator !== '0' ? [
      line('매출 구성과 기준액 차이', money(month.revenueBreakdownDifference)),
    ] : []),
  ]);
  if (!revenue.length) page.paragraph('등록된 매출 세부 자료 없음', {size: 9, color: muted});
  page.heading('비용 구성', true);
  amountsTable(page, `${period} 비용 구성`, [
    line('인정 비용 총액', money(month.eligibleCosts)),
    line('기준 비용', money(month.baseEligibleCosts)),
    ...breakdownRows(costs),
    ...(month.costBreakdownDifference !== null && month.costBreakdownDifference !== 0 ? [
      line('비용 구성과 기준액 차이', money(month.costBreakdownDifference)),
    ] : []),
  ]);
  if (!costs.length) page.paragraph('등록된 비용 세부 자료 없음', {size: 9, color: muted});
  if (month.adjustments.length) {
    page.heading('추가 반영 내역', true);
    amountsTable(page, `${period} 추가 반영 내역`, month.adjustments.map(item => line(
      item.note,
      money(item.amount),
      `${item.kind === 'revenue' ? '매출' : '비용'} / ${item.id.startsWith('clobe-bank:') ? '은행 거래 반영' : '직접 추가'}`,
    )));
  }
  if (excluded.length) {
    page.heading('인센티브 비용 제외', true);
    amountsTable(page, `${period} 인센티브 비용 제외`, breakdownRows(excluded, true));
  }
}

/** PDF 1.4 with one locally rendered JPEG XObject per page. No report data is sent outside the browser. */
function pdfFromPages(images: Uint8Array<ArrayBuffer>[]) {
  const encoder = new TextEncoder();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const offsets: number[] = [0];
  let length = 0;
  const append = (content: string | Uint8Array<ArrayBuffer>) => {
    const bytes = typeof content === 'string' ? encoder.encode(content) : content;
    chunks.push(bytes);
    length += bytes.byteLength;
  };
  const object = (header: string, stream?: Uint8Array<ArrayBuffer>) => {
    offsets.push(length);
    append(`${offsets.length - 1} 0 obj\n${header}\n`);
    if (stream) {
      append('stream\n');
      append(stream);
      append('\nendstream\n');
    }
    append('endobj\n');
  };
  append('%PDF-1.4\n');
  append(Uint8Array.of(37, 226, 227, 207, 211, 10));
  object('<< /Type /Catalog /Pages 2 0 R >>');
  const pageIds = images.map((_, index) => 3 + index * 3);
  object(`<< /Type /Pages /Count ${images.length} /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] >>`);
  images.forEach((image, index) => {
    const id = pageIds[index];
    object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im0 ${id + 1} 0 R >> >> /Contents ${id + 2} 0 R >>`);
    object(`<< /Type /XObject /Subtype /Image /Width ${width * resolution} /Height ${height * resolution} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.byteLength} >>`, image);
    const draw = encoder.encode(`q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`);
    object(`<< /Length ${draw.byteLength} >>`, draw);
  });
  const xref = length;
  append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  offsets.slice(1).forEach(offset => append(`${String(offset).padStart(10, '0')} 00000 n \n`));
  append(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, {type: 'application/pdf'});
}

export async function renderIncentivePdf(report: IncentivePdfReport): Promise<Blob> {
  const page = new ReportPages(report.mode === 'admin' ? '관리자용' : '대상자용');
  if (report.mode === 'individual') {
    individual(page, report);
  } else {
    adminOverview(page, report);
    if (report.rows.length) {
      page.newPage();
      page.paragraph('매출 및 비용 상세', {size: 20, bold: true, after: 2});
      for (const month of report.rows) adminMonth(page, month);
    }
  }
  return page.finish();
}
