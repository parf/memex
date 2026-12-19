/** Format a count with proper singular/plural noun: plural(1, 'item') -> "1 item", plural(2, 'item') -> "2 items". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
