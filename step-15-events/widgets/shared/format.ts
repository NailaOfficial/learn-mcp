/** Amounts are always PKR. Grouping digits makes big numbers readable at a glance. */
export function pkr(value: number): string {
  const decimals = Number.isInteger(value) ? 0 : 2;
  return `Rs ${new Intl.NumberFormat("en-PK", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value)}`;
}

/** Turns "2026-03" into "Mar 26" for chart labels. */
export function monthLabel(month: string): string {
  const [year, m] = month.split("-");
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${names[Number(m) - 1] ?? month} ${String(year).slice(2)}`;
}
