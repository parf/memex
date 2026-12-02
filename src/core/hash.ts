// Content hash: XXH3-64, cheap and fast, used to skip obvious duplicates (D40).
export function contentHash(data: Uint8Array | string): string {
  const v = Bun.hash.xxHash3(data);
  return BigInt.asUintN(64, BigInt(v)).toString(16).padStart(16, '0');
}
