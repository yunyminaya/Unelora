// Reads the tables and repeated lists of a page as rows, in the page's isolated world, so a bot copies no value by hand.
import { csvCell } from "./csv.ts";

export interface PageTable { caption: string; columns: string[]; rows: string[][]; total: number }

export const MAX_TABLE_ROWS = 2_000;
const MAX_TABLES = 12;
const CELL_CHARS = 500;

/** `this` is the document or the element to look in. Form fields are never read. */
export const READ_TABLES = `function (maxRows, maxTables, cellChars) {
  const clean = (text) => String(text || "").replace(/\\s+/g, " ").trim().slice(0, cellChars);
  const shown = (element) => !element.checkVisibility || element.checkVisibility();
  const textOf = (element) => clean(element.innerText ?? element.textContent);
  const root = this.nodeType === 9 ? this.documentElement : this;
  const found = [];
  const all = (from, css) => [...(from.matches && from.matches(css) ? [from] : []), ...from.querySelectorAll(css)];
  const captionFor = (element) => {
    const own = element.querySelector(":scope > caption");
    if (own) return textOf(own);
    const label = element.getAttribute("aria-label");
    if (label) return clean(label);
    let near = element;
    for (let up = 0; near && up < 4; up += 1) {
      for (let before = near.previousElementSibling; before; before = before.previousElementSibling) {
        const heading = /^H[1-6]$/.test(before.tagName) ? before : [...before.querySelectorAll("h1,h2,h3,h4,h5,h6")].pop();
        if (heading) return textOf(heading);
      }
      near = near.parentElement;
    }
    return "";
  };
  const grid = (element, rowCss, cellCss, headCss) => {
    const rows = [...element.querySelectorAll(rowCss)].filter((row) => row.closest("table,[role=table],[role=grid],[role=treegrid]") === element && shown(row));
    const carried = [];
    const cells = rows.map((row) => {
      const line = [];
      const own = [...row.querySelectorAll(cellCss)].filter((cell) => cell.closest(rowCss) === row);
      let at = 0;
      const carry = () => { while (carried[at] && carried[at].left > 0) { line.push(carried[at].text); carried[at].left -= 1; at += 1; } };
      for (const cell of own) {
        carry();
        const text = textOf(cell);
        const wide = Math.min(Math.max(cell.colSpan || 1, 1), 50);
        for (let i = 0; i < wide; i += 1) { line.push(text); carried[at] = { text, left: Math.max((cell.rowSpan || 1) - 1, 0) }; at += 1; }
      }
      carry();
      return { line, head: own.length > 0 && own.every((cell) => cell.matches(headCss)) };
    }).filter((row) => row.line.some(Boolean));
    if (cells.length < 2 || Math.max(...cells.map((row) => row.line.length)) < 2) return null;
    const width = Math.max(...cells.map((row) => row.line.length));
    const head = cells.findIndex((row) => row.head && row.line.length === width);
    const columns = head >= 0 ? cells[head].line : [];
    const body = cells.filter((row, index) => index > head || (head < 0));
    return { columns: Array.from({ length: width }, (_, i) => columns[i] || "Column " + (i + 1)), rows: body.map((row) => Array.from({ length: width }, (_, i) => row.line[i] ?? "")) };
  };
  const add = (element, table) => {
    if (table && table.rows.length) found.push({ caption: captionFor(element), columns: table.columns, rows: table.rows.slice(0, maxRows), total: table.rows.length });
  };
  const grids = all(root, "table,[role=table],[role=grid],[role=treegrid]").filter((element) => shown(element) && element.getAttribute("role") !== "presentation");
  for (const element of grids) {
    if (found.length >= maxTables) break;
    if (element.querySelector("table,[role=table],[role=grid]") && element.tagName === "TABLE") continue;
    add(element, element.tagName === "TABLE" ? grid(element, "tr", "td,th", "th") : grid(element, "[role=row]", "[role=cell],[role=gridcell],[role=columnheader],[role=rowheader]", "[role=columnheader]"));
  }
  const shape = (element) => element.tagName + "." + [...element.classList].filter((name) => !/\\d|active|selected|first|last|odd|even/i.test(name)).sort().join(".");
  const lists = [];
  for (const parent of all(root, "*")) {
    if (["SCRIPT", "STYLE", "SVG", "SELECT", "TABLE", "TBODY", "THEAD", "TR", "NAV", "HEADER", "FOOTER"].includes(parent.tagName.toUpperCase()) || parent.children.length < 3) continue;
    if (parent.closest("nav,header,footer,table,[role=navigation],[role=grid],[role=table]")) continue;
    const groups = new Map();
    for (const child of parent.children) { const key = shape(child); groups.set(key, [...(groups.get(key) || []), child]); }
    const items = [...groups.values()].sort((a, b) => b.length - a.length)[0].filter(shown);
    if (items.length < 3) continue;
    const size = items.reduce((sum, item) => sum + Math.min(textOf(item).length, 400), 0);
    if (size / items.length >= 12) lists.push({ parent, items, size });
  }
  lists.sort((a, b) => b.size - a.size);
  const taken = [];
  for (const { parent, items } of lists) {
    if (found.length >= maxTables) break;
    if (taken.some((other) => other.contains(parent) || parent.contains(other))) continue;
    const order = [];
    const records = items.map((item) => {
      const record = new Map();
      const put = (key, text) => {
        let name = key;
        for (let copy = 2; record.has(name); copy += 1) name = key + " " + copy;
        if (!order.includes(name)) order.push(name);
        record.set(name, text);
      };
      const visit = (node, path) => {
        if (node.nodeType === 3) { const text = clean(node.data); if (text) put(path, text); return; }
        if (node.nodeType !== 1 || ["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "INPUT", "TEXTAREA", "SELECT", "SVG"].includes(node.tagName.toUpperCase()) || !shown(node)) return;
        const here = node === item ? "" : path + ">" + shape(node);
        for (const child of node.childNodes) visit(child, here);
      };
      visit(item, "");
      const link = item.matches("a[href]") ? item : item.querySelector("a[href]");
      if (link && /^https?:$/.test(link.protocol)) put("link", link.origin + link.pathname + link.search);
      return record;
    });
    const kept = order.filter((key) => records.filter((record) => record.has(key)).length >= Math.max(2, items.length * 0.3)).slice(0, 20);
    if (kept.length < 2) continue;
    let unnamed = 0;
    add(parent, { columns: kept.map((key) => key === "link" ? "Link" : "Column " + (unnamed += 1)), rows: records.map((record) => kept.map((key) => record.get(key) || "")) });
    taken.push(parent);
  }
  return found;
}`;

export const READ_TABLES_ARGS = [MAX_TABLE_ROWS, MAX_TABLES, CELL_CHARS] as const;

const csvRows = (table: PageTable, rows: readonly string[][]) => [table.columns, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");

export const tableCsv = (table: PageTable): string => `${csvRows(table, table.rows)}\n`;

const named = (table: PageTable, index: number) => `table ${index + 1}${table.caption ? ` ${JSON.stringify(table.caption.slice(0, 120))}` : ""}: ${table.total} rows; columns ${JSON.stringify(table.columns.map((column) => column.slice(0, 60)))}`;

export const NO_TABLE = "No table or repeated list was found there. Scroll so the page loads it, or read the text with agent_browser_read.";

/** The chosen table's rows as CSV, with the others named so the next call can pick one. */
export function describeTables(tables: readonly PageTable[], { index, offset = 0, limit = 50 }: { index?: number; offset?: number; limit?: number }): { text: string; table?: PageTable } {
  if (!tables.length) return { text: NO_TABLE };
  const chosen = (index ?? 1) - 1;
  const table = tables[chosen];
  if (!table) return { text: `There are ${tables.length} tables here:\n${tables.map(named).join("\n")}` };
  const rows = table.rows.slice(offset, offset + limit);
  const left = table.rows.length - offset - rows.length;
  const others = tables.flatMap((other, at) => (at === chosen ? [] : [named(other, at)]));
  return {
    table,
    text: [
      `${named(table, chosen)}. Rows ${rows.length ? `${offset + 1}–${offset + rows.length}` : "none"} as CSV:`,
      csvRows(table, rows),
      left > 0 ? `… ${left} more rows: call again with offset ${offset + rows.length}, or pass save for the whole table as a file.` : "",
      table.total > table.rows.length ? `Only the first ${table.rows.length} of ${table.total} rows were read.` : "",
      others.length ? `Other tables here, for table: ${others.join("; ")}` : "",
    ].filter(Boolean).join("\n"),
  };
}
