// Renders validated ```table and ```csv blocks produced by the make_table / make_csv codemode tools.
// All content is built with DOM APIs and textContent — never innerHTML — so block data cannot inject markup.

const MAX_COLUMNS = 12, MAX_ROWS = 200, MAX_CELL = 200, MAX_TEXT = 120, MAX_NAME = 80;
const PREVIEW_ROWS = 10;

function fail(message) { throw new Error(message); }
function text(value, max) {
  return typeof value === "string" && value.length <= max ? value : "";
}

function validate(spec, { requireFilename }) {
  if (!spec || spec.version !== 1) fail("Ungültige Tabellendaten");
  if (!Array.isArray(spec.columns) || spec.columns.length < 1 || spec.columns.length > MAX_COLUMNS) fail(`1–${MAX_COLUMNS} Spalten erwartet`);
  const columns = spec.columns.map((c) => text(c, MAX_NAME) || "?");
  if (!Array.isArray(spec.rows) || spec.rows.length < 1 || spec.rows.length > MAX_ROWS) fail(`1–${MAX_ROWS} Zeilen erwartet`);
  const rows = spec.rows.map((row, i) => {
    if (!Array.isArray(row) || row.length !== columns.length) fail(`Zeile ${i + 1} hat die falsche Zellenzahl`);
    return row.map((cell) => {
      if (cell === null) return null;
      if (typeof cell === "number" && Number.isFinite(cell)) return cell;
      if (typeof cell === "string" && cell.length <= MAX_CELL) return cell;
      fail(`Zeile ${i + 1} hat eine ungültige Zelle`);
    });
  });
  let filename;
  if (spec.filename !== undefined || requireFilename) {
    filename = text(spec.filename, MAX_NAME);
    if (!filename || !/^[A-Za-z0-9._-]+$/.test(filename)) fail("Ungültiger Dateiname");
    if (!filename.endsWith(".csv")) filename += ".csv";
  }
  return { title: text(spec.title, MAX_TEXT), columns, rows, filename };
}

function buildTable(spec, maxRows) {
  const table = document.createElement("table");
  table.className = "data-table";
  if (spec.title) {
    const caption = document.createElement("caption");
    caption.textContent = spec.title;
    table.append(caption);
  }
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const column of spec.columns) {
    const th = document.createElement("th");
    th.textContent = column;
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);
  const tbody = document.createElement("tbody");
  for (const row of spec.rows.slice(0, maxRows)) {
    const tr = document.createElement("tr");
    for (const cell of row) {
      const td = document.createElement("td");
      if (cell === null) { td.className = "null"; td.textContent = "–"; }
      else if (typeof cell === "number") { td.className = "num"; td.textContent = String(cell); }
      else td.textContent = cell;
      tr.append(td);
    }
    tbody.append(tr);
  }
  table.append(tbody);
  return table;
}

function csvField(cell) {
  if (cell === null) return "";
  const value = String(cell);
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function toCsv(spec) {
  // BOM + CRLF so Excel opens UTF-8 umlauts correctly.
  const lines = [spec.columns, ...spec.rows].map((row) => row.map(csvField).join(","));
  return "\ufeff" + lines.join("\r\n") + "\r\n";
}

export function renderTable(container, rawJson) {
  container.classList.add("data-block");
  let spec;
  try { spec = validate(JSON.parse(rawJson), { requireFilename: false }); }
  catch (error) {
    const note = document.createElement("p");
    note.className = "chart-error";
    note.textContent = `Tabelle kann nicht angezeigt werden: ${error.message}`;
    container.append(note);
    return;
  }
  const wrap = document.createElement("div");
  wrap.className = "data-table-wrap";
  wrap.append(buildTable(spec, MAX_ROWS));
  container.append(wrap);
  if (spec.filename) container.append(csvButton(spec));
}

export function renderCsv(container, rawJson) {
  container.classList.add("data-block");
  let spec;
  try { spec = validate(JSON.parse(rawJson), { requireFilename: true }); }
  catch (error) {
    const note = document.createElement("p");
    note.className = "chart-error";
    note.textContent = `CSV kann nicht angezeigt werden: ${error.message}`;
    container.append(note);
    return;
  }
  container.append(csvButton(spec));
  const wrap = document.createElement("div");
  wrap.className = "data-table-wrap";
  wrap.append(buildTable(spec, PREVIEW_ROWS));
  container.append(wrap);
  if (spec.rows.length > PREVIEW_ROWS) {
    const note = document.createElement("p");
    note.className = "csv-note";
    note.textContent = `Vorschau: erste ${PREVIEW_ROWS} von ${spec.rows.length} Zeilen – die CSV enthält alle.`;
    container.append(note);
  }
}

function csvButton(spec) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "csv-download";
  button.textContent = `CSV herunterladen (${spec.filename})`;
  button.onclick = () => {
    const blob = new Blob([toCsv(spec)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = spec.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const wrap = document.createElement("p");
  wrap.className = "csv-actions";
  wrap.append(button);
  return wrap;
}
