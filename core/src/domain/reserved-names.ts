const RESERVED = new Set(['admin', 'administrator', 'mod', 'moderator', 'support', 'help', 'root', 'system', 'staff', 'official', 'security'])

// ponytail: whole words after NFKC only. Look-alike letters (Cyrillic а) and "adm1n"
// pass; review shows a newcomer's name before approval, later renames are a known gap.
export function hasReservedWord(name: string): boolean {
  // Format characters (zero-width space, soft hyphen) are invisible but would split a word.
  return name.normalize('NFKC').replace(/\p{Cf}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).some((w) => RESERVED.has(w))
}
