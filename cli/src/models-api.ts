// 拉取 OpenAI 兼容端点的模型列表（GET /v1/models）。
// 不 import 任何核心模块 —— 配置向导在 env 注入前运行。

const FETCH_TIMEOUT_MS = 10_000

export async function fetchAvailableModels(baseUrl: string, apiKey: string): Promise<string[]> {
  const url = `${baseUrl.replace(/\/+$/, '')}/models`
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(`GET /models failed: HTTP ${response.status}`)
  }

  const body = (await response.json()) as { data?: Array<{ id?: unknown }> }
  if (!Array.isArray(body?.data)) {
    throw new Error('GET /models returned unexpected shape (missing data[])')
  }

  const ids = body.data
    .map(m => m?.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
  if (ids.length === 0) {
    throw new Error('GET /models returned no models')
  }

  return [...new Set(ids)].sort((a, b) => a.localeCompare(b))
}

export interface ProviderModels {
  provider: string
  models: string[]
  error?: string
}

/** 并行拉取多个 provider 的模型列表；单个失败不阻塞其他（带 error 返回） */
export async function fetchAllProviderModels(
  providers: { name: string; baseUrl: string; apiKey: string }[],
): Promise<ProviderModels[]> {
  const results = await Promise.allSettled(
    providers.map(p => fetchAvailableModels(p.baseUrl, p.apiKey)),
  )
  return results.map((result, i) => ({
    provider: providers[i].name,
    models: result.status === 'fulfilled' ? result.value : [],
    ...(result.status === 'rejected'
      ? { error: (result.reason as Error)?.message || 'failed' }
      : {}),
  }))
}
