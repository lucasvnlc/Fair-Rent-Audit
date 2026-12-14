// Cliente HTTP/JSON do motor de IA (FastAPI). Só o backend fala com o motor; o navegador nunca.
import { config } from '../config.js';
import { AppError } from './errors.js';

export class EngineClient {
  constructor({ url = config.engineUrl, key = config.engineKey, timeoutMs = config.engineTimeoutMs } = {}) {
    this.url = url;
    this.key = key;
    this.timeoutMs = timeoutMs;
  }

  async #call(path, { method = 'GET', body } = {}) {
    let res;
    try {
      res = await fetch(`${this.url}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(this.key ? { 'x-engine-key': this.key } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new AppError(503, 'ENGINE_UNAVAILABLE', 'O motor de IA está indisponível no momento. Tente novamente em instantes.', { cause: e.name });
    }
    if (res.status === 422) {
      const j = await res.json().catch(() => ({}));
      const details = (Array.isArray(j.detail) ? j.detail : []).map((d) => ({ path: (d.loc || []).slice(1).join('.'), message: d.msg }));
      throw new AppError(400, 'VALIDATION_ERROR', 'Dados do imóvel inválidos', details);
    }
    if (!res.ok) {
      console.error(`[engine] ${method} ${path} -> ${res.status}`);
      throw new AppError(502, 'ENGINE_ERROR', 'O motor de IA retornou um erro inesperado');
    }
    return res.json();
  }

  health() {
    return this.#call('/health');
  }

  info() {
    return this.#call('/v1/model/info');
  }

  async auditOne(item) {
    return this.#call('/v1/audit', { method: 'POST', body: item });
  }

  /** Audita em lotes (o motor limita MAX_BATCH por chamada). A ordem da resposta segue a da entrada. */
  async auditMany(items, chunk = 250) {
    const out = [];
    for (let i = 0; i < items.length; i += chunk) {
      const { results } = await this.#call('/v1/audit/batch', { method: 'POST', body: { items: items.slice(i, i + chunk) } });
      out.push(...results);
    }
    return out;
  }
}

export const engine = new EngineClient();
