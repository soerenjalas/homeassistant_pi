import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { renderTable, renderCsv, toCsv } from "../public/tables.js";

function dom() {
  const instance = new JSDOM("");
  globalThis.document = instance.window.document;
  globalThis.Blob = instance.window.Blob;
  globalThis.URL = instance.window.URL;
  return instance;
}

const spec = {
  version: 1,
  title: "Lichter & Geräte",
  columns: ["Raum", "An", "Helligkeit"],
  rows: [["Bad", "an", 80], ["Küche", null, 0], ['He said "hi"', "aus", 12.5]],
};

test("renderTable builds a sanitized DOM table with title, numbers, and nulls", () => {
  const instance = dom();
  const host = instance.window.document.createElement("div");
  renderTable(host, JSON.stringify(spec));
  assert.equal(host.querySelector("caption").textContent, "Lichter & Geräte");
  assert.deepEqual([...host.querySelectorAll("th")].map((th) => th.textContent), ["Raum", "An", "Helligkeit"]);
  const cells = [...host.querySelectorAll("td")];
  assert.equal(cells.length, 9);
  assert.equal(cells[4].className, "null");
  assert.equal(cells[4].textContent, "–");
  assert.equal(cells[2].className, "num");
  assert.equal(cells[2].textContent, "80");
  assert.equal(cells[6].textContent, 'He said "hi"');
  assert.equal(host.querySelector("script, img, [onclick]"), null);
  assert.equal(host.querySelector(".csv-download"), null, "no download button without filename");
  instance.window.close();
  delete globalThis.document;
});

test("renderTable shows an error note for invalid blocks instead of throwing", () => {
  const instance = dom();
  const host = instance.window.document.createElement("div");
  renderTable(host, "{not json");
  assert.match(host.querySelector(".chart-error").textContent, /kann nicht angezeigt werden/);
  renderTable(host, JSON.stringify({ version: 1, columns: ["a"], rows: [[1, 2]] }));
  assert.equal(host.querySelectorAll(".chart-error").length, 2);
  instance.window.close();
  delete globalThis.document;
});

test("renderCsv offers a download button and a bounded preview", () => {
  const instance = dom();
  const host = instance.window.document.createElement("div");
  const manyRows = Array.from({ length: 25 }, (_, i) => [`Zeile ${i + 1}`, i]);
  renderCsv(host, JSON.stringify({ version: 1, filename: "export", columns: ["Name", "Wert"], rows: manyRows }));
  const button = host.querySelector(".csv-download");
  assert.ok(button, "download button rendered");
  assert.match(button.textContent, /export\.csv/);
  assert.equal(host.querySelectorAll("tbody tr").length, 10, "preview is bounded");
  assert.match(host.querySelector(".csv-note").textContent, /erste 10 von 25/);
  instance.window.close();
  delete globalThis.document;
});

test("toCsv escapes quotes, commas, and newlines and adds a BOM for Excel", () => {
  const csv = toCsv({
    columns: ["Name", "Notiz"],
    rows: [["Bad", 'er sagte "hallo", laut'], ["Küche", "zeile1\nzeile2"], ["Leer", null]],
  });
  assert.ok(csv.startsWith("\ufeff"), "BOM present");
  assert.match(csv, /"er sagte ""hallo"", laut"/);
  assert.match(csv, /"zeile1\nzeile2"/);
  assert.match(csv, /Leer,\r\n/, "null cell becomes an empty field");
  assert.ok(csv.endsWith("\r\n"));
});

test("renderTable adds a download button when the block carries a filename", () => {
  const instance = dom();
  const host = instance.window.document.createElement("div");
  renderTable(host, JSON.stringify({ ...spec, filename: "lichter.csv" }));
  assert.ok(host.querySelector(".csv-download"));
  instance.window.close();
  delete globalThis.document;
});
