/**
 * Which fiscal quarter a stored quarter is.
 *
 * Annual rows carry the company's fiscal year. Quarterly rows mostly carry the calendar quarter
 * they ended in, under the same two column names, so NVIDIA's "FY2026 Q4" was the quarter to
 * October 2026 (fiscal Q3 of FY2027) and its four "FY2026" quarters added up to 362bn beside a
 * fiscal 2026 of 216bn. Some companies' quarters do carry fiscal labels, and no period end is
 * stored to tell the two apart.
 *
 * The revenues do tell: the four quarters of a fiscal year add up to its annual figure. This
 * finds where in the quarterly labels the fiscal years end, and translates the labels only when
 * that sum is exact in the newest years it can be checked in.
 *
 * Toyota's and Alibaba's US pages hold both kinds, older quarters by calendar and newer ones by
 * fiscal year. Two signs of that stop the translation: a label later than today's calendar
 * quarter, which cannot be a calendar quarter, and one quarter's revenue under two labels.
 */
export interface PeriodRow {
  fiscalYear: number | null;
  fiscalQuarter: number | null;
  revenue: number | null;
}

export interface QuarterLabels {
  /** fiscal: labels are the company's own. calendar: translated. unknown: could not be checked. */
  basis: "fiscal" | "calendar" | "unknown";
  /** Quarters after the start of the labelled year in which the fiscal year of that number ends, 0-3. */
  yearEnd: number | null;
  warning: string | null;
}

/** Reported and stored figures differ by rounding only; a neighbouring four quarters differ by more. */
const SUM_TOLERANCE = 0.001;
/** Beyond this, a year's own four labels do not describe the same twelve months as its annual row. */
const MISMATCH = 0.02;

/** Newest checkable fiscal years that must all add up, and quarters looked at for repeats. */
const YEARS_CHECKED = 2;
const QUARTERS_CHECKED = 8;

const slot = (year: number, quarter: number) => year * 4 + quarter - 1;

export function quarterLabels(rows: PeriodRow[], today = new Date()): QuarterLabels {
  const annual = new Map<number, number>();
  const quarters = new Map<number, number>();
  for (const row of rows) {
    if (row.fiscalYear == null || row.revenue == null || row.revenue <= 0) continue;
    if (!row.fiscalQuarter) annual.set(row.fiscalYear, row.revenue);
    else if (row.fiscalQuarter >= 1 && row.fiscalQuarter <= 4) quarters.set(slot(row.fiscalYear, row.fiscalQuarter), row.revenue);
  }
  const sumEnding = (end: number): number | null => {
    let sum = 0;
    for (let at = end - 3; at <= end; at++) {
      const revenue = quarters.get(at);
      if (revenue == null) return null;
      sum += revenue;
    }
    return sum;
  };
  const years = [...annual].sort((a, b) => b[0] - a[0]);
  const fits = [0, 1, 2, 3].filter(yearEnd => {
    const checkable = years.filter(([year]) => sumEnding(year * 4 + yearEnd) != null).slice(0, YEARS_CHECKED);
    return checkable.length > 0 && checkable.every(([year, revenue]) =>
      Math.abs(sumEnding(year * 4 + yearEnd)! - revenue) <= revenue * SUM_TOLERANCE);
  });
  const newest = [...quarters].sort((a, b) => b[0] - a[0]).slice(0, QUARTERS_CHECKED);
  const mixed = new Set(newest.map(([, revenue]) => revenue)).size < newest.length;
  const notYetEnded = newest.length > 0 && newest[0][0] > slot(today.getUTCFullYear(), Math.floor(today.getUTCMonth() / 3) + 1);
  if (fits.length === 1 && !mixed) {
    if (fits[0] === 3) return { basis: "fiscal", yearEnd: 3, warning: null };
    if (!notYetEnded) return { basis: "calendar", yearEnd: fits[0], warning: null };
  }
  const mismatched = years.find(([year, revenue]) => {
    const sum = sumEnding(year * 4 + 3);
    return sum != null && Math.abs(sum - revenue) > revenue * MISMATCH;
  });
  return { basis: "unknown", yearEnd: null, warning: mixed
    ? "The same quarter's revenue is stored under two quarter labels, so the quarters mix two ways of counting. Do not add quarters up, and do not read the labels as the company's fiscal quarters."
    : mismatched
    ? `The four quarters labelled FY${mismatched[0]} do not add up to the FY${mismatched[0]} annual revenue. The quarter labels do not follow the company's fiscal year; do not add quarters into fiscal years or compare them with annual rows by label.`
    : quarters.size && annual.size
      ? "The quarter labels could not be checked against the annual figures. They may be calendar quarters rather than the company's fiscal quarters."
      : null };
}

export interface LabelledQuarter {
  period: string;
  fiscalYear: number | null;
  fiscalQuarter: number | null;
  /** The calendar quarter the period ended in, when the stored label was one. */
  calendarQuarter?: string;
}

/** The fiscal quarter for a stored one, counted from the company's year end, or the stored label when it is not translated. */
export function labelQuarter(fiscalYear: number | null, fiscalQuarter: number | null, labels: QuarterLabels): LabelledQuarter {
  if (fiscalYear == null) return { period: "unknown", fiscalYear, fiscalQuarter };
  if (!fiscalQuarter) return { period: `FY${fiscalYear}`, fiscalYear, fiscalQuarter };
  if (labels.basis !== "calendar" || labels.yearEnd == null) return { period: `FY${fiscalYear} Q${fiscalQuarter}`, fiscalYear, fiscalQuarter };
  // Quarters since the end of fiscal year 0, so 1-4 are its successor's four quarters.
  const since = slot(fiscalYear, fiscalQuarter) - labels.yearEnd;
  const year = Math.ceil(since / 4);
  const quarter = since - (year - 1) * 4;
  return { period: `FY${year} Q${quarter}`, fiscalYear: year, fiscalQuarter: quarter, calendarQuarter: `${fiscalYear} Q${fiscalQuarter}` };
}

export const QUARTER_LABEL_NOTE = "period, fiscalYear and fiscalQuarter count from the company's fiscal year end, which was worked out from its annual revenue. Fiscal years are named by the calendar year they end in; some companies, mostly retailers, use the year before. A company that has just changed its year end can be off. calendarQuarter is the calendar quarter the period ended in.";
