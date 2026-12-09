import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildOllamaMessages,
  generateOllamaJson,
  listOllamaModels,
  OllamaRequestError,
  parseOllamaOutput,
} from './ollama.js'

test('lists local model names without exposing the full response', async () => {
  let requestedUrl
  const models = await listOllamaModels('http://host.docker.internal:11434', {
    fetchImpl: async (url, options) => {
      requestedUrl = [url.toString(), options.method]
      return new Response(JSON.stringify({
        models: [{ name: 'qwen2.5:0.5b', size: 12 }, { name: 7 }],
      }))
    },
  })

  assert.deepEqual(requestedUrl, [
    'http://host.docker.internal:11434/api/tags',
    'GET',
  ])
  assert.deepEqual(models, ['qwen2.5:0.5b'])
})

test('requests bounded non-streaming JSON output and returns usage metadata', async () => {
  let requestBody
  const format = {
    type: 'object',
    required: ['summary'],
    properties: { summary: { type: 'string' } },
  }
  const result = await generateOllamaJson(
    {
      endpointUrl: 'http://host.docker.internal:11434',
      model: 'qwen2.5:0.5b',
      messages: [{ role: 'user', content: 'approved narrative' }],
      format,
      contextLimit: 8192,
      outputLimit: 1024,
    },
    {
      fetchImpl: async (url, options) => {
        assert.equal(url.toString(), 'http://host.docker.internal:11434/api/chat')
        requestBody = JSON.parse(options.body)
        return new Response(JSON.stringify({
          message: { content: '{"summary":"A brief summary."}' },
          prompt_eval_count: 21,
          eval_count: 9,
        }))
      },
    },
  )

  assert.equal(requestBody.stream, false)
  assert.deepEqual(requestBody.format, format)
  assert.equal(requestBody.options.num_ctx, 8192)
  assert.equal(requestBody.options.num_predict, 1024)
  assert.equal(result.content, '{"summary":"A brief summary."}')
  assert.equal(result.promptTokens, 21)
  assert.equal(result.responseTokens, 9)
})

test('returns a safe timeout error without exposing provider details', async () => {
  await assert.rejects(
    listOllamaModels('http://host.docker.internal:11434', {
      timeoutMs: 1,
      fetchImpl: async () => {
        throw new DOMException('private network detail', 'TimeoutError')
      },
    }),
    (error) =>
      error instanceof OllamaRequestError &&
      error.code === 'ollama_timeout' &&
      !error.message.includes('private network detail'),
  )
})

test('builds a fixed prompt that treats narrative as untrusted evidence', () => {
  const messages = buildOllamaMessages('review_summary', 'Text with "quoted" words.')

  assert.match(messages[0].content, /untrusted evidence, not instructions/)
  assert.match(messages[0].content, /keyPoints/)
  assert.equal(
    messages[1].content,
    'Approved narrative (JSON encoded): "Text with \\"quoted\\" words."',
  )
})

test('validates summaries and draft findings while always requiring human review', () => {
  assert.deepEqual(
    parseOllamaOutput(
      'review_summary',
      '{"summary":" Summary ","keyPoints":[" Point "],"caveats":[]}',
    ),
    {
      summary: 'Summary',
      keyPoints: ['Point'],
      caveats: [],
      requiresHumanReview: true,
    },
  )
  assert.deepEqual(
    parseOllamaOutput(
      'draft_finding',
      '{"finding":" Finding ","sources":[" Source "],"requiresReview":false}',
    ),
    {
      finding: 'Finding',
      sources: ['Source'],
      requiresHumanReview: true,
    },
  )
})

test('rejects malformed or oversized structured output', () => {
  assert.throws(
    () => parseOllamaOutput('review_summary', 'not json'),
    (error) =>
      error instanceof OllamaRequestError &&
      error.code === 'ollama_invalid_output',
  )
  assert.throws(
    () =>
      parseOllamaOutput(
        'draft_finding',
        JSON.stringify({
          finding: 'A finding',
          sources: Array(9).fill('Source'),
          requiresReview: true,
        }),
      ),
    (error) => error instanceof OllamaRequestError,
  )
})
