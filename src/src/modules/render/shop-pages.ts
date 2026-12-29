/** Paginação das imagens de loja: fileiras de cards por seção, em um número de páginas que cabe num álbum do Telegram. */
export const MAX_SHOP_PAGES = 10;

export interface PageSection<T> { title: string; subtitle: string | null; upcoming: boolean; items: T[] }
export interface PageBand<T> extends PageSection<T> {
  /** Quantos cards vão em cada fileira. */
  lines: number[];
  /** Seções pequenas com o mesmo número dividem uma fileira. */
  row: number;
}
export interface PageSlice<T> { page: number; totalPages: number; sections: PageBand<T>[]; itemCount: number }

/** Divide os cards em fileiras de tamanho parecido, sem deixar um sozinho no fim. As menores, de cards maiores, vêm primeiro. */
export function splitLines(total: number, columns: number): number[] {
  const lines = Math.ceil(total / columns);
  const base = Math.floor(total / lines);
  return Array.from({ length: lines }, (_, index) => base + (index >= lines - (total % lines) ? 1 : 0));
}

/** Uma ou mais seções que dividem a mesma fileira, ou uma fileira de uma seção maior. */
type ShopLine<T> = { section: PageSection<T>; items: T[] }[];

function linesOf<T>(sections: PageSection<T>[], columns: number): ShopLine<T>[] {
  const lines: ShopLine<T>[] = [];
  let canShare = false;
  for (const section of sections) {
    const { items } = section;
    const last = lines.at(-1);
    if (canShare && last && last.reduce((sum, group) => sum + group.items.length, 0) + items.length <= columns) {
      last.push({ section, items });
      continue;
    }
    let start = 0;
    for (const count of splitLines(items.length, columns)) lines.push([{ section, items: items.slice(start, start += count) }]);
    canShare = items.length < columns;
  }
  return lines;
}

/** Páginas com um número parecido de fileiras. Uma seção que continua na página seguinte repete o nome. */
export function paginateShop<T>(sections: PageSection<T>[], { columns, linesPerPage }: { columns: number; linesPerPage: number }): PageSlice<T>[] {
  const lines = linesOf(sections.filter((section) => section.items.length > 0), columns);
  if (!lines.length) return [];
  const totalPages = Math.min(MAX_SHOP_PAGES, Math.ceil(lines.length / linesPerPage));
  let start = 0;
  return Array.from({ length: totalPages }, (_, index) => {
    const count = Math.floor(lines.length / totalPages) + (index < lines.length % totalPages ? 1 : 0);
    const bands: PageBand<T>[] = [];
    let previous: PageSection<T> | null = null;
    for (const [row, line] of lines.slice(start, start += count).entries()) {
      for (const { section, items } of line) {
        const band = bands.at(-1);
        if (band && previous === section) { band.items.push(...items); band.lines.push(items.length); }
        else bands.push({ title: section.title, subtitle: section.subtitle, upcoming: section.upcoming, items: [...items], lines: [items.length], row });
        previous = section;
      }
    }
    return { page: index + 1, totalPages, sections: bands, itemCount: bands.reduce((sum, band) => sum + band.items.length, 0) };
  });
}
