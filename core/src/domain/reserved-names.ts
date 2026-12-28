const RESERVED = new Set(['admin', 'administrator', 'mod', 'moderator', 'support', 'help', 'root', 'system', 'staff', 'official', 'security'])

// ponytail: whole words after NFKC only. Look-alike letters (Cyrillic а) and "adm1n"
// pass; review shows a newcomer's name before approval, later renames are a known gap.
export function hasReservedWord(name: string): boolean {
  return name.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).some((w) => RESERVED.has(w))
}
