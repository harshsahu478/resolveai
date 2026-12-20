/** Characters as the API counts them (code points), not UTF-16 units. */
export const characterCount = (text: string | undefined): number => Array.from(text ?? '').length
