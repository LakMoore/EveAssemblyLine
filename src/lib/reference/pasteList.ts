export type ParsedPasteItem = {
  name: string;
  quantity?: number;
  minQuantity?: number;
  maxQuantity?: number;
};

function isIntegerValue(value: string): boolean {
  return /^\d[\d,]*$/.test(value);
}

function parseTsvLines(lines: string[]): ParsedPasteItem[] {
  return lines
    .filter((line) => !line.trimStart().startsWith("Total:"))
    .flatMap((line) => {
      const [name = "", quantityText = ""] = line.split("\t").map((value) => value.trim());
      if (name.length === 0) return [];
      const range = quantityText.match(/^(\d[\d,]*)\s*-\s*(\d[\d,]*)$/);
      if (range && isIntegerValue(range[1]) && isIntegerValue(range[2])) {
        return [
          {
            name,
            minQuantity: Number(range[1].replaceAll(",", "")),
            maxQuantity: Number(range[2].replaceAll(",", "")),
          },
        ];
      }
      if (!isIntegerValue(quantityText)) return [{ name }];
      return [{ name, quantity: Number(quantityText.replaceAll(",", "")) }];
    });
}

/** Parses pasted build items in either the normal list format or game-export TSV. */
export function parsePasteList(text: string): ParsedPasteItem[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.some((line) => line.includes("\t"))) return parseTsvLines(lines);

  return lines.map((line) => {
    const trimmedLine = line.trim();
    const match = trimmedLine.match(/^(.*?)\s+(\d+)$/);
    return match ? { name: match[1].trim(), quantity: Number(match[2]) } : { name: trimmedLine };
  });
}
