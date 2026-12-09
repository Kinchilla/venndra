/** 1 -> "1st", 2 -> "2nd", 11 -> "11th". voteTopX caps at 10, but this is cheap to get right. */
export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  return `${n}${({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
}
