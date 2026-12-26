// Local, side-effect-free codemode tools: exact computation instead of model arithmetic.
// All are read-only, idempotent, local-only, and need no approval (see toolPolicy in security.mjs).
// stats/convert/ha_time declare outputSchema, so codemode scripts receive structuredContent as
// typed data they can compute with. make_table/make_csv return fenced blocks the model includes
// verbatim in its answer, exactly like make_chart blocks.

const MAX_SERIES = 8, MAX_POINTS = 10000, MAX_TEXT = 120, MAX_NAME = 80;
const MAX_COLUMNS = 12, MAX_ROWS = 200, MAX_CELL = 200, MAX_CONVERSIONS = 50;

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const round = (v) => Number(v.toPrecision(10));

function fail(message) {
  return { content: [{ type: "text", text: message }], details: { error: message }, isError: true };
}
function ok(text, details, structuredContent) {
  return { content: [{ type: "text", text }], details, ...(structuredContent === undefined ? {} : { structuredContent }) };
}
function text(value, max, label) {
  if (typeof value !== "string") return { error: `${label} must be a string` };
  const trimmed = value.trim();
  if (!trimmed) return { error: `${label} must not be empty` };
  if (trimmed.length > max) return { error: `${label} is longer than ${max} characters` };
  return { value: trimmed };
}

// ---------------------------------------------------------------- stats

function validateStats(args) {
  if (!args || typeof args !== "object") return { error: "arguments must be an object" };
  if (!Array.isArray(args.series) || args.series.length < 1 || args.series.length > MAX_SERIES) {
    return { error: `series must contain 1–${MAX_SERIES} entries` };
  }
  const series = [];
  for (const [i, entry] of args.series.entries()) {
    if (!entry || typeof entry !== "object") return { error: `series[${i}] must be an object` };
    let name = `Serie ${i + 1}`;
    if (entry.name !== undefined) {
      const parsed = text(entry.name, MAX_NAME, `series[${i}].name`);
      if (parsed.error) return parsed;
      name = parsed.value;
    }
    if (!Array.isArray(entry.points) || entry.points.length < 1 || entry.points.length > MAX_POINTS) {
      return { error: `series[${i}] must contain 1–${MAX_POINTS} points` };
    }
    const points = [];
    for (const point of entry.points) {
      if (!Array.isArray(point) || point.length !== 2 || !isNum(point[0]) || (point[1] !== null && !isNum(point[1]))) {
        return { error: `series[${i}] has an invalid point (expected [x, y|null] with numeric x)` };
      }
      points.push([point[0], point[1]]);
    }
    series.push({ name, points });
  }
  let threshold = null;
  if (args.threshold !== undefined) {
    if (!isNum(args.threshold)) return { error: "threshold must be a number" };
    threshold = args.threshold;
  }
  return { value: { series, threshold } };
}

function computeStats({ series, threshold }) {
  const result = [];
  for (const s of series) {
    const sorted = [...s.points].sort((a, b) => a[0] - b[0]);
    const values = sorted.filter(([, y]) => y !== null).map(([, y]) => y);
    if (!values.length) return { error: `series "${s.name}" has no numeric points` };
    const ascending = [...values].sort((a, b) => a - b);
    const n = values.length;
    const sum = values.reduce((a, b) => a + b, 0);
    const mean = sum / n;
    const median = n % 2 ? ascending[(n - 1) / 2] : (ascending[n / 2 - 1] + ascending[n / 2]) / 2;
    const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
    const first = sorted.find(([, y]) => y !== null);
    const last = sorted.findLast(([, y]) => y !== null);
    const stat = {
      name: s.name, count: n,
      min: round(ascending[0]), max: round(ascending[n - 1]),
      mean: round(mean), median: round(median), sum: round(sum),
      stddev: round(Math.sqrt(variance)),
      first: { x: first[0], y: round(first[1]) }, last: { x: last[0], y: round(last[1]) },
    };
    if (threshold !== null) {
      let aboveMs = 0, belowMs = 0, aboveCount = 0, belowCount = 0;
      for (const [, y] of sorted) {
        if (y === null) continue;
        if (y > threshold) aboveCount++; else belowCount++;
      }
      for (let i = 0; i < sorted.length - 1; i++) {
        const [x, y] = sorted[i];
        if (y === null) continue;
        const dt = sorted[i + 1][0] - x;
        if (y > threshold) aboveMs += dt; else belowMs += dt;
      }
      stat.threshold = threshold;
      stat.aboveMs = round(aboveMs); stat.belowMs = round(belowMs);
      stat.aboveCount = aboveCount; stat.belowCount = belowCount;
      stat.totalMs = round(sorted[sorted.length - 1][0] - sorted[0][0]);
    }
    result.push(stat);
  }
  return { value: { series: result } };
}

const pointSchema = { type: "array", items: [{ type: "number" }, { type: ["number", "null"] }], minItems: 2, maxItems: 2 };
const xySchema = { type: "object", required: ["x", "y"], properties: { x: { type: "number" }, y: { type: "number" } } };

const statsTool = {
  name: "stats",
  label: "Statistics",
  description: "Exact statistics over one or more data series: count, min, max, mean, median, sum, population stddev, first/last reading. With a threshold, also time above/below it (x units, ms for timestamps) and point counts. Null y values are skipped; durations use intervals between consecutive points sorted by x. Use this instead of mental arithmetic on history data.",
  exposure: "codemode",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  parameters: {
    type: "object", required: ["series"],
    properties: {
      series: {
        type: "array", minItems: 1, maxItems: MAX_SERIES,
        items: {
          type: "object", required: ["points"],
          properties: {
            name: { type: "string" },
            points: { type: "array", minItems: 1, maxItems: MAX_POINTS, items: pointSchema },
          },
        },
      },
      threshold: { type: "number", description: "Optional: also compute time above/below this y value (in x units) and point counts." },
    },
  },
  outputSchema: {
    type: "object", required: ["series"],
    properties: {
      series: {
        type: "array",
        items: {
          type: "object",
          required: ["name", "count", "min", "max", "mean", "median", "sum", "stddev", "first", "last"],
          properties: {
            name: { type: "string" }, count: { type: "number" },
            min: { type: "number" }, max: { type: "number" }, mean: { type: "number" },
            median: { type: "number" }, sum: { type: "number" }, stddev: { type: "number" },
            first: xySchema, last: xySchema,
            threshold: { type: "number" }, aboveMs: { type: "number" }, belowMs: { type: "number" },
            aboveCount: { type: "number" }, belowCount: { type: "number" }, totalMs: { type: "number" },
          },
        },
      },
    },
  },
  async execute(_toolCallId, args) {
    const validated = validateStats(args);
    if (validated.error) return fail(validated.error);
    const computed = computeStats(validated.value);
    if (computed.error) return fail(computed.error);
    const lines = computed.value.series.map((s) => {
      let line = `${s.name}: count=${s.count} min=${s.min} max=${s.max} mean=${s.mean} median=${s.median} sum=${s.sum} stddev=${s.stddev} first=${s.first.y}@${s.first.x} last=${s.last.y}@${s.last.x}`;
      if (s.threshold !== undefined) line += ` | threshold=${s.threshold} aboveMs=${s.aboveMs} belowMs=${s.belowMs} aboveCount=${s.aboveCount} belowCount=${s.belowCount} totalMs=${s.totalMs}`;
      return line;
    });
    return ok(lines.join("\n"), { stats: computed.value }, computed.value);
  },
};

// ---------------------------------------------------------------- convert

// Base units: temperature °C (affine), power W, energy Wh, time ms, length m, mass kg, volume l, pressure Pa, speed m/s.
const UNITS = {
  c: { dim: "temperature", toBase: (v) => v, fromBase: (v) => v },
  f: { dim: "temperature", toBase: (v) => (v - 32) * 5 / 9, fromBase: (v) => v * 9 / 5 + 32 },
  k: { dim: "temperature", toBase: (v) => v - 273.15, fromBase: (v) => v + 273.15 },
  w: { dim: "power", factor: 1 }, kw: { dim: "power", factor: 1e3 }, mw: { dim: "power", factor: 1e6 },
  wh: { dim: "energy", factor: 1 }, kwh: { dim: "energy", factor: 1e3 }, mwh: { dim: "energy", factor: 1e6 },
  j: { dim: "energy", factor: 1 / 3600 }, kj: { dim: "energy", factor: 1e3 / 3600 }, mj: { dim: "energy", factor: 1e6 / 3600 },
  ms: { dim: "time", factor: 1 }, s: { dim: "time", factor: 1e3 }, min: { dim: "time", factor: 6e4 }, h: { dim: "time", factor: 36e5 }, d: { dim: "time", factor: 864e5 },
  mm: { dim: "length", factor: 1e-3 }, cm: { dim: "length", factor: 1e-2 }, m: { dim: "length", factor: 1 }, km: { dim: "length", factor: 1e3 },
  mi: { dim: "length", factor: 1609.344 }, ft: { dim: "length", factor: 0.3048 }, in: { dim: "length", factor: 0.0254 },
  mg: { dim: "mass", factor: 1e-6 }, g: { dim: "mass", factor: 1e-3 }, kg: { dim: "mass", factor: 1 }, t: { dim: "mass", factor: 1e3 },
  lb: { dim: "mass", factor: 0.45359237 }, oz: { dim: "mass", factor: 0.028349523125 },
  ml: { dim: "volume", factor: 1e-3 }, l: { dim: "volume", factor: 1 }, m3: { dim: "volume", factor: 1e3 }, gal: { dim: "volume", factor: 3.785411784 },
  pa: { dim: "pressure", factor: 1 }, hpa: { dim: "pressure", factor: 1e2 }, kpa: { dim: "pressure", factor: 1e3 },
  bar: { dim: "pressure", factor: 1e5 }, psi: { dim: "pressure", factor: 6894.757293168 },
  "m/s": { dim: "speed", factor: 1 }, "km/h": { dim: "speed", factor: 1 / 3.6 }, mph: { dim: "speed", factor: 0.44704 },
};

function convertOne(entry) {
  if (!entry || typeof entry !== "object") return { error: "entry must be an object" };
  if (!isNum(entry.value)) return { error: "value must be a number" };
  if (typeof entry.from !== "string" || typeof entry.to !== "string") return { error: "from and to must be unit strings" };
  const from = UNITS[entry.from], to = UNITS[entry.to];
  if (!from) return { error: `unknown unit "${entry.from}"; known units: ${Object.keys(UNITS).join(", ")}` };
  if (!to) return { error: `unknown unit "${entry.to}"; known units: ${Object.keys(UNITS).join(", ")}` };
  if (entry.from === entry.to) return { value: round(entry.value) };
  const powerEnergy = (from.dim === "power" && to.dim === "energy") || (from.dim === "energy" && to.dim === "power");
  if (from.dim !== to.dim && !powerEnergy) return { error: `cannot convert ${entry.from} (${from.dim}) to ${entry.to} (${to.dim})` };
  if (powerEnergy) {
    if (!isNum(entry.hours) || entry.hours < 0 || (from.dim === "energy" && entry.hours === 0)) {
      return { error: `converting between power and energy requires hours (${from.dim === "energy" ? "> 0" : ">= 0"})` };
    }
    const base = from.toBase ? from.toBase(entry.value) : entry.value * from.factor;
    const converted = from.dim === "power" ? base * entry.hours : base / entry.hours;
    return { value: round(to.fromBase ? to.fromBase(converted) : converted / to.factor) };
  }
  const base = from.toBase ? from.toBase(entry.value) : entry.value * from.factor;
  return { value: round(to.fromBase ? to.fromBase(base) : base / to.factor) };
}

const convertTool = {
  name: "convert",
  label: "Unit conversion",
  description: `Exact unit conversion. Units: ${Object.keys(UNITS).join(", ")}. Power↔energy conversions (e.g. w→kwh) require hours. Use this instead of mental arithmetic for energy, cost, or climate figures.`,
  exposure: "codemode",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  parameters: {
    type: "object", required: ["conversions"],
    properties: {
      conversions: {
        type: "array", minItems: 1, maxItems: MAX_CONVERSIONS,
        items: {
          type: "object", required: ["value", "from", "to"],
          properties: {
            value: { type: "number" }, from: { type: "string" }, to: { type: "string" },
            hours: { type: "number", description: "Required for power↔energy conversions: duration in hours." },
          },
        },
      },
    },
  },
  outputSchema: {
    type: "object", required: ["results"],
    properties: {
      results: {
        type: "array",
        items: {
          type: "object", required: ["value", "from", "to", "result"],
          properties: {
            value: { type: "number" }, from: { type: "string" }, to: { type: "string" },
            hours: { type: "number" }, result: { type: "number" },
          },
        },
      },
    },
  },
  async execute(_toolCallId, args) {
    if (!args || typeof args !== "object" || !Array.isArray(args.conversions) || args.conversions.length < 1 || args.conversions.length > MAX_CONVERSIONS) {
      return fail(`conversions must contain 1–${MAX_CONVERSIONS} entries`);
    }
    const results = [];
    for (const [i, entry] of args.conversions.entries()) {
      const converted = convertOne(entry);
      if (converted.error) return fail(`conversions[${i}]: ${converted.error}`);
      results.push({ value: entry.value, from: entry.from, to: entry.to, ...(entry.hours !== undefined ? { hours: entry.hours } : {}), result: converted.value });
    }
    const structured = { results };
    const lines = results.map((r) => `${r.value} ${r.from} → ${r.to} = ${r.result}${r.hours !== undefined ? ` (over ${r.hours} h)` : ""}`);
    return ok(lines.join("\n"), { conversions: structured }, structured);
  },
};

// ---------------------------------------------------------------- ha_time

function wallParts(ms, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((p) => p.type === type)?.value);
  return { y: get("year"), mo: get("month"), d: get("day"), h: get("hour"), mi: get("minute"), s: get("second") };
}

function validTimeZone(timeZone) {
  try { new Intl.DateTimeFormat("en-US", { timeZone }); return true; } catch { return false; }
}
function validLocale(locale) {
  try { new Intl.DateTimeFormat(locale); return true; } catch { return false; }
}

// Wall-clock time in a zone → unix ms. Iteratively corrects the zone offset; ambiguous DST
// wall clocks resolve to one side. ISO strings with Z/offset parse directly.
function parseWallClock(raw, timeZone) {
  let normalized = raw.trim().replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) normalized += "T00:00:00";
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(normalized)) {
    const ms = Date.parse(normalized);
    return Number.isNaN(ms) ? null : ms;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(normalized)) return null;
  const naive = Date.parse(normalized + (normalized.length === 16 ? ":00" : "") + "Z");
  if (Number.isNaN(naive)) return null;
  let guess = naive;
  for (let i = 0; i < 4; i++) {
    const p = wallParts(guess, timeZone);
    const diff = naive - Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
    if (diff === 0) return guess;
    guess += diff;
  }
  return guess;
}

const haTimeTool = {
  name: "ha_time",
  label: "Time helpers",
  description: "Timezone-safe time helpers. action=format: unix ms → ISO, localized string, weekday (timeZone, locale optional). action=parse: ISO or wall-clock text (YYYY-MM-DD[T ]HH:MM[:SS], date-only allowed) → unix ms, interpreted in timeZone when no offset is given. action=duration: ms → human breakdown (e.g. 1d 2h 3m). Use this instead of guessing timestamps or timezone offsets.",
  exposure: "codemode",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  parameters: {
    type: "object", required: ["action"],
    properties: {
      action: { type: "string", enum: ["format", "parse", "duration"] },
      ms: { type: "number", description: "Unix milliseconds; required for format and duration." },
      text: { type: "string", description: "Date/time text; required for parse." },
      timeZone: { type: "string", description: "IANA zone, e.g. Europe/Berlin. Default UTC." },
      locale: { type: "string", description: "BCP-47 locale for format output. Default en-US." },
    },
  },
  outputSchema: {
    type: "object",
    properties: {
      action: { type: "string" }, ms: { type: "number" }, iso: { type: "string" }, local: { type: "string" },
      weekday: { type: "string" }, timeZone: { type: "string" }, text: { type: "string" },
      days: { type: "number" }, hours: { type: "number" }, minutes: { type: "number" },
      seconds: { type: "number" }, milliseconds: { type: "number" },
    },
  },
  async execute(_toolCallId, args) {
    if (!args || typeof args !== "object" || !["format", "parse", "duration"].includes(args.action)) {
      return fail('action must be one of: format, parse, duration');
    }
    const timeZone = args.timeZone === undefined ? "UTC" : args.timeZone;
    if (typeof timeZone !== "string" || !validTimeZone(timeZone)) return fail(`unknown timeZone "${timeZone}"`);
    const locale = args.locale === undefined ? "en-US" : args.locale;
    if (typeof locale !== "string" || !validLocale(locale)) return fail(`unknown locale "${locale}"`);

    if (args.action === "parse") {
      const parsed = text(args.text, 100, "text");
      if (parsed.error) return fail(parsed.error);
      const ms = parseWallClock(parsed.value, timeZone);
      if (ms === null) return fail(`could not parse "${parsed.value}" as a date/time`);
      const structured = { action: "parse", ms, timeZone, text: parsed.value };
      return ok(`parsed "${parsed.value}" (${timeZone}) → ${ms} (${new Date(ms).toISOString()})`, { time: structured }, structured);
    }

    if (!isNum(args.ms) || Math.abs(args.ms) > 8.64e15) return fail("ms must be a finite number within the Date range");
    if (args.action === "format") {
      const date = new Date(args.ms);
      const structured = {
        action: "format", ms: args.ms, iso: date.toISOString(), timeZone,
        local: new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "full", timeStyle: "long" }).format(date),
        weekday: new Intl.DateTimeFormat(locale, { timeZone, weekday: "long" }).format(date),
      };
      return ok(`${structured.iso} = ${structured.local} (${structured.weekday}, ${timeZone})`, { time: structured }, structured);
    }

    const abs = Math.abs(args.ms);
    let rest = abs;
    const days = Math.floor(rest / 864e5); rest -= days * 864e5;
    const hours = Math.floor(rest / 36e5); rest -= hours * 36e5;
    const minutes = Math.floor(rest / 6e4); rest -= minutes * 6e4;
    const seconds = Math.floor(rest / 1e3); rest -= seconds * 1e3;
    const milliseconds = rest;
    const parts = [];
    if (days) parts.push(`${days}d`);
    if (hours) parts.push(`${hours}h`);
    if (minutes) parts.push(`${minutes}m`);
    if (seconds) parts.push(`${seconds}s`);
    if (milliseconds) parts.push(`${milliseconds}ms`);
    const breakdown = (args.ms < 0 ? "-" : "") + (parts.join(" ") || "0ms");
    const structured = { action: "duration", ms: args.ms, text: breakdown, days, hours, minutes, seconds, milliseconds };
    return ok(breakdown, { time: structured }, structured);
  },
};

// ---------------------------------------------------------------- make_table / make_csv

function validateTabular(args, { requireFilename }) {
  if (!args || typeof args !== "object") return { error: "arguments must be an object" };
  let title = "";
  if (args.title !== undefined) {
    const parsed = text(args.title, MAX_TEXT, "title");
    if (parsed.error) return parsed;
    title = parsed.value;
  }
  if (!Array.isArray(args.columns) || args.columns.length < 1 || args.columns.length > MAX_COLUMNS) {
    return { error: `columns must contain 1–${MAX_COLUMNS} entries` };
  }
  const columns = [];
  for (const [i, column] of args.columns.entries()) {
    const parsed = text(column, MAX_NAME, `columns[${i}]`);
    if (parsed.error) return parsed;
    columns.push(parsed.value);
  }
  if (!Array.isArray(args.rows) || args.rows.length < 1 || args.rows.length > MAX_ROWS) {
    return { error: `rows must contain 1–${MAX_ROWS} entries` };
  }
  const rows = [];
  for (const [i, row] of args.rows.entries()) {
    if (!Array.isArray(row) || row.length !== columns.length) {
      return { error: `rows[${i}] must have exactly ${columns.length} cells` };
    }
    const cells = [];
    for (const [j, cell] of row.entries()) {
      if (cell === null) { cells.push(null); continue; }
      if (isNum(cell)) { cells.push(cell); continue; }
      const parsed = text(cell, MAX_CELL, `rows[${i}][${j}]`);
      if (parsed.error) return parsed;
      cells.push(parsed.value);
    }
    rows.push(cells);
  }
  let filename;
  if (args.filename !== undefined || requireFilename) {
    const parsed = text(args.filename, MAX_NAME, "filename");
    if (parsed.error) return requireFilename && args.filename === undefined ? { error: "filename is required" } : parsed;
    if (!/^[A-Za-z0-9._-]+$/.test(parsed.value)) return { error: "filename may only contain letters, digits, dot, dash, underscore" };
    filename = parsed.value.endsWith(".csv") ? parsed.value : `${parsed.value}.csv`;
  }
  return { value: { version: 1, title, columns, rows, ...(filename ? { filename } : {}) } };
}

const tabularParameters = (filenameRequired) => ({
  type: "object", required: filenameRequired ? ["columns", "rows", "filename"] : ["columns", "rows"],
  properties: {
    title: { type: "string" },
    filename: { type: "string", description: "Download name; .csv is appended when missing. Required for make_csv." },
    columns: { type: "array", minItems: 1, maxItems: MAX_COLUMNS, items: { type: "string" } },
    rows: {
      type: "array", minItems: 1, maxItems: MAX_ROWS,
      items: { type: "array", items: { type: ["string", "number", "null"] } },
    },
  },
});

function block(language, spec) {
  return "```" + language + "\n" + JSON.stringify(spec) + "\n```";
}

function tabularTool(name, language, requireFilename) {
  return {
    name,
    label: language === "csv" ? "CSV export" : "Table",
    description: language === "csv"
      ? "Build a downloadable CSV export from columns and rows. Returns a fenced csv block; include it verbatim in a fenced code block with language csv. The UI renders a download button and a preview. Null cells become empty fields."
      : "Build a comparison table from columns and rows (cells: string, number, or null). Returns a fenced table block; include it verbatim in a fenced code block with language table. With an optional filename the UI also offers a CSV download.",
    exposure: "codemode",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    parameters: tabularParameters(requireFilename),
    async execute(_toolCallId, args) {
      const validated = validateTabular(args, { requireFilename });
      if (validated.error) return fail(validated.error);
      const spec = validated.value;
      return ok(block(language, spec), { [language]: spec });
    },
  };
}

export const localTools = [
  statsTool,
  convertTool,
  haTimeTool,
  tabularTool("make_table", "table", false),
  tabularTool("make_csv", "csv", true),
];
