/**
 * Pure table density and metric-rate formatting helpers for the workbench.
 *
 * Zero dependencies so any view, editor, or Node test can import these
 * directly without pulling in DOM or shell state.
 */

/**
 * Explicit ratio/rate keys whose numeric values in `[0, 1]` are rendered as
 * percentages. Keys outside this allowlist (for example `learning_rate`,
 * `sample_rate`, `frame_rate`, or `refresh_rate`) are never heuristically
 * converted to percentages.
 */
const PERCENT_METRIC_KEY_SET = new Set([
    'success_rate',
    'pass_rate',
    'failure_rate',
    'error_rate',
    'cache_hit_rate',
    'hit_rate',
    'conversion_rate',
    'completion_rate',
]);

export const PERCENT_METRIC_KEYS = Object.freeze({
    has(key) {
        return PERCENT_METRIC_KEY_SET.has(key);
    },
    values() {
        return PERCENT_METRIC_KEY_SET.values();
    },
    [Symbol.iterator]() {
        return PERCENT_METRIC_KEY_SET.values();
    },
    get size() {
        return PERCENT_METRIC_KEY_SET.size;
    },
});

const STATUS_COLUMN_KEY_RE = /(?:^|[_-])(?:status|state|health|phase)$/i;

function normalizeKey(key) {
    return typeof key === 'string' ? key.trim().toLowerCase() : '';
}

function safeToString(value) {
    if (typeof value === 'string')
        return value;
    try {
        return String(value);
    }
    catch {
        return Object.prototype.toString.call(value);
    }
}

function isEmptyCell(value) {
    if (value === null || value === undefined)
        return true;
    if (typeof value === 'number' && !Number.isFinite(value))
        return true;
    if (typeof value === 'string')
        return value.trim().length === 0;
    return false;
}

function isStatusColumn(col) {
    if (!col || typeof col !== 'object')
        return false;
    if (col.isStatus === true || col.status === true || col.kind === 'status' || col.type === 'status')
        return true;
    const key = typeof col.key === 'string' ? col.key.trim() : '';
    return STATUS_COLUMN_KEY_RE.test(key);
}

/**
 * Format a metric cell value. Only explicit ratio/rate fields listed in
 * `PERCENT_METRIC_KEYS` with finite numeric values in `[0, 1]` are formatted
 * as percentages (for example `0.875` → `"87.5%"`). Non-allowlisted rate
 * fields such as `learning_rate: 0.0025`, `sample_rate: 1000`, or
 * `frame_rate: 30` are returned as plain strings.
 */
export function formatMetricValue(key, value) {
    if (value === null || value === undefined || value === '')
        return '';
    if (typeof value === 'number' && !Number.isFinite(value))
        return '';
    const normKey = normalizeKey(key);
    if (PERCENT_METRIC_KEY_SET.has(normKey) && typeof value === 'number' && value >= 0 && value <= 1) {
        return `${(value * 100).toFixed(1)}%`;
    }
    return safeToString(value);
}

/**
 * Group rows while suppressing noisy 1–2 item headings. A group heading is
 * created only when a bucket has at least `minGroupSize` rows (default `3`).
 * Smaller buckets and rows with empty keys are collected in order inside
 * `ungrouped` so callers can render them with inline labels instead of sparse
 * group headers. Does not mutate `rows`.
 *
 * @template T
 * @param {readonly T[]} rows
 * @param {(row: T) => unknown} keyFn
 * @param {number} [minGroupSize=3]
 * @returns {{ groups: Array<{ key: string, rows: T[] }>, ungrouped: T[] }}
 */
export function groupRowsWithMinSize(rows, keyFn, minGroupSize = 3) {
    if (!Array.isArray(rows) || rows.length === 0)
        return { groups: [], ungrouped: [] };
    const threshold = typeof minGroupSize === 'number' && Number.isFinite(minGroupSize) && minGroupSize >= 1
        ? Math.floor(minGroupSize)
        : 3;
    const readKey = typeof keyFn === 'function' ? keyFn : () => '';
    const buckets = new Map();
    const ungrouped = [];

    for (const row of rows) {
        const raw = readKey(row);
        if (isEmptyCell(raw)) {
            ungrouped.push(row);
            continue;
        }
        const key = safeToString(raw).trim();
        if (!key) {
            ungrouped.push(row);
            continue;
        }
        let list = buckets.get(key);
        if (!list) {
            list = [];
            buckets.set(key, list);
        }
        list.push(row);
    }

    const groups = [];
    for (const [key, bucket] of buckets) {
        if (bucket.length >= threshold) {
            groups.push({ key, rows: bucket });
        }
        else {
            for (const row of bucket)
                ungrouped.push(row);
        }
    }

    return { groups, ungrouped };
}

/**
 * Fold status columns whose non-empty value is identical across all rows
 * (when `rows.length >= 2`) out of `visibleColumns` and into `headerSummaries`
 * (`[{ key, label, value }]`). Non-status columns and columns with fewer than
 * two rows, any empty value, or differing values remain visible. Does not
 * mutate `columns` or `rows`.
 *
 * @template {{ key: string, label?: string, kind?: string, type?: string, isStatus?: boolean, status?: boolean }} C
 * @param {readonly C[]} columns
 * @param {readonly Record<string, unknown>[]} rows
 * @returns {{ visibleColumns: C[], headerSummaries: Array<{ key: string, label: string, value: unknown }> }}
 */
export function dropConstantStatusColumns(columns, rows) {
    if (!Array.isArray(columns) || columns.length === 0)
        return { visibleColumns: [], headerSummaries: [] };
    if (!Array.isArray(rows) || rows.length < 2)
        return { visibleColumns: [...columns], headerSummaries: [] };

    const visibleColumns = [];
    const headerSummaries = [];

    for (const col of columns) {
        if (!isStatusColumn(col) || typeof col.key !== 'string' || col.key.length === 0) {
            visibleColumns.push(col);
            continue;
        }
        const key = col.key;
        let constantValue;
        let hasConstant = true;

        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            const raw = row != null && typeof row === 'object' && Object.prototype.hasOwnProperty.call(row, key)
                ? row[key]
                : undefined;
            if (isEmptyCell(raw)) {
                hasConstant = false;
                break;
            }
            const normalized = typeof raw === 'string' ? raw.trim() : raw;
            if (i === 0) {
                constantValue = normalized;
            }
            else if (!Object.is(normalized, constantValue)) {
                hasConstant = false;
                break;
            }
        }

        if (hasConstant) {
            headerSummaries.push({
                key,
                label: typeof col.label === 'string' && col.label.trim().length > 0 ? col.label : key,
                value: constantValue,
            });
        }
        else {
            visibleColumns.push(col);
        }
    }

    return { visibleColumns, headerSummaries };
}
