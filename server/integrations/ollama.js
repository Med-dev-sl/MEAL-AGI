export class OllamaRequestError extends Error {
  constructor(code, message, status = 503) {
    super(message)
    this.name = 'OllamaRequestError'
    this.code = code
    this.status = status
  }
}

async function request(url, options, timeoutMs, fetchImpl) {
  try {
    return await fetchImpl(url, {
      ...options,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      throw new OllamaRequestError(
        'ollama_timeout',
        'Ollama did not respond before the request timed out.',
        504,
      )
    }
    throw new OllamaRequestError(
      'ollama_unreachable',
      'Ollama could not be reached from the API container.',
      503,
    )
  }
}

async function readJson(response, endpoint) {
  try {
    return await response.json()
  } catch {
    throw new OllamaRequestError(
      'ollama_invalid_response',
      `Ollama returned an unreadable ${endpoint} response.`,
      502,
    )
  }
}

export async function listOllamaModels(
  endpointUrl,
  { timeoutMs = 3000, fetchImpl = fetch } = {},
) {
  const response = await request(
    new URL('/api/tags', endpointUrl),
    { method: 'GET' },
    timeoutMs,
    fetchImpl,
  )
  if (!response.ok) {
    await response.body?.cancel()
    throw new OllamaRequestError(
      'ollama_http_error',
      `Ollama model-list request returned HTTP ${response.status}.`,
      502,
    )
  }
  const body = await readJson(response, 'model-list')
  if (!Array.isArray(body?.models)) {
    throw new OllamaRequestError(
      'ollama_invalid_response',
      'Ollama returned an invalid model-list response.',
      502,
    )
  }
  return body.models
    .map((model) => model?.name)
    .filter((name) => typeof name === 'string' && name.length > 0)
}

export async function generateOllamaJson(
  {
    endpointUrl,
    model,
    messages,
    format = 'json',
    contextLimit,
    outputLimit,
  },
  { timeoutMs = 120000, fetchImpl = fetch } = {},
) {
  const response = await request(
    new URL('/api/chat', endpointUrl),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        format,
        options: {
          temperature: 0.2,
          num_ctx: contextLimit,
          num_predict: outputLimit,
        },
      }),
    },
    timeoutMs,
    fetchImpl,
  )
  if (!response.ok) {
    await response.body?.cancel()
    throw new OllamaRequestError(
      'ollama_http_error',
      `Ollama inference request returned HTTP ${response.status}.`,
      502,
    )
  }
  const body = await readJson(response, 'inference')
  if (typeof body?.message?.content !== 'string') {
    throw new OllamaRequestError(
      'ollama_invalid_response',
      'Ollama returned an invalid inference response.',
      502,
    )
  }
  return {
    content: body.message.content,
    promptTokens:
      Number.isInteger(body.prompt_eval_count) && body.prompt_eval_count >= 0
        ? body.prompt_eval_count
        : 0,
    responseTokens:
      Number.isInteger(body.eval_count) && body.eval_count >= 0
        ? body.eval_count
        : 0,
  }
}
