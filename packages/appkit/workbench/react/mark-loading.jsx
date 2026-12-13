/**
 * Centered CommandAGI looped-square path-animation loader for React workbench pages & apps (mirrors dom.js markLoading).
 * Renders icon-only by default (with `aria-label` for screen readers, zero visible text); pass `label` for genuine
 * multi-step/long operations where a subtle centered caption underneath helps.
 */
import { createElement as h } from 'react';
import { markLoaderSvg } from '../dom.js';

export function MarkLoading({ label = null, ariaLabel = null, compact = false, className = '', ...rest } = {}) {
    const text = typeof label === 'string' && label.trim() ? label.trim() : null;
    const cls = ['cagi-loading-center', 'mark-loading', compact ? 'cagi-loading-compact' : '', className].filter(Boolean).join(' ');
    return h('div', {
        className: cls,
        role: 'status',
        'aria-live': 'polite',
        ...(text ? {} : { 'aria-label': ariaLabel || 'Loading' }),
        'data-loading': '',
        ...rest,
    }, h('div', { className: 'mark-loading-stack' },
        h('span', { className: 'mark-loader', 'aria-hidden': 'true', dangerouslySetInnerHTML: { __html: markLoaderSvg } }),
        text ? h('span', { className: 'mark-loading-words' }, text) : null));
}
