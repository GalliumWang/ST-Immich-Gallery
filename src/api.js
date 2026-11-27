import { DEFAULT_SERVER_URL } from './defaults.js';

export function normalizeBaseUrl(url) {
    return String(url || DEFAULT_SERVER_URL).trim().replace(/\/+$/, '');
}

export function resolveMediaUrl(serverUrl, pathOrUrl) {
    if (!pathOrUrl) return '';
    if (/^https?:\/\//i.test(pathOrUrl) || pathOrUrl.startsWith('data:')) {
        return pathOrUrl;
    }
    const base = normalizeBaseUrl(serverUrl);
    const p = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
    return `${base}${p}`;
}

async function requestJson(serverUrl, path, { method = 'GET', body = null, timeoutMs = 45000 } = {}) {
    const base = normalizeBaseUrl(serverUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const opts = {
            method,
            mode: 'cors',
            signal: controller.signal,
            headers: {},
        };
        if (body !== null) {
            opts.headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(body);
        }
        const resp = await fetch(`${base}${path}`, opts);
        const text = await resp.text();
        let data = null;
        try {
            data = text ? JSON.parse(text) : null;
        } catch {
            data = { raw: text };
        }
        if (!resp.ok) {
            const msg = data?.detail || data?.message || text || `HTTP ${resp.status}`;
            throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
        }
        return data;
    } catch (err) {
        if (err?.name === 'AbortError') {
            throw new Error(`请求超时 (${Math.round(timeoutMs / 1000)}s): ${path}`);
        }
        throw err;
    } finally {
        clearTimeout(timer);
    }
}

export function createImmichGalleryApi(getServerUrl) {
    const base = () => normalizeBaseUrl(getServerUrl());

    return {
        baseUrl: base,
        resolveUrl: (p) => resolveMediaUrl(base(), p),
        health: () => requestJson(base(), '/api/health', { timeoutMs: 8000 }),
        getMeta: () => requestJson(base(), '/api/meta', { timeoutMs: 20000 }),
        searchCount: (query) => requestJson(base(), '/api/search/count', { method: 'POST', body: query, timeoutMs: 20000 }),
        searchPreview: (query) => requestJson(base(), '/api/search/preview', { method: 'POST', body: query, timeoutMs: 30000 }),
        list2284Presets: () => requestJson(base(), '/api/presets', { timeoutMs: 10000 }),
        listProfiles: () => requestJson(base(), '/api/rp/profiles', { timeoutMs: 10000 }),
        saveProfile: (name, config) => requestJson(base(), '/api/rp/profiles', { method: 'POST', body: { name, config }, timeoutMs: 10000 }),
        deleteProfile: (id) => requestJson(base(), `/api/rp/profiles/${encodeURIComponent(id)}`, { method: 'DELETE', timeoutMs: 10000 }),
        llmHealth: ({ baseUrl, apiKey, model }) => {
            const qs = new URLSearchParams({
                baseUrl: baseUrl || '',
                apiKey: apiKey || '',
                model: model || '',
            });
            return requestJson(base(), `/api/rp/llm/health?${qs.toString()}`, { timeoutMs: 12000 });
        },
        testKeywords: (payload) => requestJson(base(), '/api/rp/keywords', { method: 'POST', body: payload, timeoutMs: 45000 }),
        rpPick: (payload) => requestJson(base(), '/api/rp/pick', { method: 'POST', body: payload, timeoutMs: 60000 }),
    };
}
