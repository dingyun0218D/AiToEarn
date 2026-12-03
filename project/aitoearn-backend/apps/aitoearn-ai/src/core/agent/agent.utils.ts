import type { Base64ImageSource, ContentBlockParam } from '@anthropic-ai/sdk/resources'
import type { ContentBlock } from './agent.dto'
import { SDKMessage } from '@anthropic-ai/claude-agent-sdk'

const SUPPORTED_INLINE_IMAGE_MEDIA_TYPES = new Set<Base64ImageSource['media_type']>([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
])

const DEFAULT_INLINE_IMAGE_MAX_BYTES = 5 * 1024 * 1024 // 5MB (Anthropic inline image limit)
const DEFAULT_INLINE_IMAGE_TIMEOUT_MS = 15_000

export interface InlineImageBlocksOptions {
  maxBytes?: number
  timeoutMs?: number
  fetchFn?: typeof fetch
  logger?: {
    warn: (obj: unknown, msg?: string) => void
  }
}

function normalizeInlineImageMediaType(
  contentType: string | null,
  url: string,
): Base64ImageSource['media_type'] | undefined {
  const normalized = contentType?.split(';')[0]?.trim().toLowerCase()
  if (normalized === 'image/jpg') {
    return 'image/jpeg'
  }
  if (normalized && SUPPORTED_INLINE_IMAGE_MEDIA_TYPES.has(normalized as Base64ImageSource['media_type'])) {
    return normalized as Base64ImageSource['media_type']
  }

  try {
    const pathname = new URL(url).pathname.toLowerCase()
    if (pathname.endsWith('.jpg') || pathname.endsWith('.jpeg')) {
      return 'image/jpeg'
    }
    if (pathname.endsWith('.png')) {
      return 'image/png'
    }
    if (pathname.endsWith('.gif')) {
      return 'image/gif'
    }
    if (pathname.endsWith('.webp')) {
      return 'image/webp'
    }
  }
  catch {
    return undefined
  }

  return undefined
}

/**
 * 将 ContentBlockParam 中的 URL 图片块预下载并转换为 base64 内联块
 * 避免多轮 Agent 对话中上游模型每轮重复跨公网拉取图片 URL 导致偶发 400 失败
 * 超过体积限制、类型不支持或下载失败时自动降级保留原 URL 块
 */
export async function inlineImageBlocks(
  blocks: ContentBlockParam[],
  options: InlineImageBlocksOptions = {},
): Promise<ContentBlockParam[]> {
  const maxBytes = options.maxBytes ?? DEFAULT_INLINE_IMAGE_MAX_BYTES
  const timeoutMs = options.timeoutMs ?? DEFAULT_INLINE_IMAGE_TIMEOUT_MS
  const fetchFn = options.fetchFn ?? fetch

  return await Promise.all(blocks.map(async (block): Promise<ContentBlockParam> => {
    if (block.type !== 'image' || block.source.type !== 'url') {
      return block
    }

    const { url } = block.source
    try {
      const response = await fetchFn(url, {
        signal: AbortSignal.timeout(timeoutMs),
      })

      if (!response.ok) {
        options.logger?.warn({ url, status: response.status }, 'Failed to fetch image for base64 inlining, falling back to URL')
        return block
      }

      const contentLengthHeader = response.headers.get('content-length')
      const contentLength = contentLengthHeader ? Number(contentLengthHeader) : Number.NaN
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        options.logger?.warn({ url, contentLength, maxBytes }, 'Image exceeds inline size limit, falling back to URL')
        return block
      }

      const mediaType = normalizeInlineImageMediaType(response.headers.get('content-type'), url)
      if (!mediaType) {
        options.logger?.warn({ url, contentType: response.headers.get('content-type') }, 'Unsupported image media type for base64 inlining, falling back to URL')
        return block
      }

      const arrayBuffer = await response.arrayBuffer()
      if (arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > maxBytes) {
        options.logger?.warn({ url, byteLength: arrayBuffer.byteLength, maxBytes }, 'Image byte length invalid for base64 inlining, falling back to URL')
        return block
      }

      return {
        ...block,
        source: {
          type: 'base64',
          media_type: mediaType,
          data: Buffer.from(arrayBuffer).toString('base64'),
        },
      }
    }
    catch (error) {
      options.logger?.warn({ url, error }, 'Error fetching image for base64 inlining, falling back to URL')
      return block
    }
  }))
}

/**
 * 脱敏 ContentBlockParam 供 debug 日志输出，避免将大段 base64 图片数据写入日志
 */
export function sanitizeContentBlocksForLog(blocks: ContentBlockParam[]): ContentBlockParam[] {
  return blocks.map((block) => {
    if (block.type === 'image' && block.source.type === 'base64') {
      return {
        ...block,
        source: {
          ...block.source,
          data: `<base64:${block.source.data.length} chars>`,
        },
      }
    }
    return block
  })
}

/**
 * 标准化 prompt 为 content 数组
 * 将字符串转换为文本内容块数组，或直接返回已有的内容块数组
 */
export function normalizePrompt(prompt: string | ContentBlock[]): ContentBlock[] {
  if (typeof prompt === 'string') {
    return [{ type: 'text', text: prompt }]
  }
  return prompt
}

/**
 * 增强 prompt，在文本中添加图片和视频URL的结构化说明
 * 用于发送给模型，不应保存到数据库
 * 注意：video 块会被过滤掉（转换为文本说明），因为 Anthropic SDK 原生不支持 video 类型
 */
export function enhancePrompt(blocks: ContentBlock[]): ContentBlockParam[] {
  const imageUrls: string[] = []
  const videoUrls: string[] = []

  for (const block of blocks) {
    if (block.type === 'image' && 'source' in block && block.source && typeof block.source === 'object' && 'url' in block.source) {
      imageUrls.push(block.source.url as string)
    }
    if (block.type === 'video' && 'source' in block && block.source && typeof block.source === 'object' && 'url' in block.source) {
      videoUrls.push(block.source.url as string)
    }
  }

  // 过滤掉 video 块（原生不支持）
  const filteredBlocks = blocks.filter(block => block.type !== 'video')

  if (imageUrls.length === 0 && videoUrls.length === 0) {
    return filteredBlocks
  }

  let mediaListText = ''

  if (imageUrls.length > 0) {
    mediaListText += `\n\nReference Images:\n${imageUrls.map((url, index) => `- Image ${index + 1}: ${url}`).join('\n')}`
  }

  if (videoUrls.length > 0) {
    mediaListText += `\n\nReference Videos:\n${videoUrls.map((url, index) => `- Video ${index + 1}: ${url}`).join('\n')}`
  }

  let firstTextBlockIndex = -1
  for (let i = 0; i < filteredBlocks.length; i++) {
    if (filteredBlocks[i].type === 'text') {
      firstTextBlockIndex = i
      break
    }
  }

  const result = [...filteredBlocks]

  if (firstTextBlockIndex !== -1) {
    const textBlock = result[firstTextBlockIndex] as { type: 'text', text: string }
    result[firstTextBlockIndex] = {
      type: 'text',
      text: `${textBlock.text}${mediaListText}`,
    }
  }
  else {
    result.unshift({
      type: 'text',
      text: `Please use the following media:${mediaListText}`,
    })
  }

  return result
}

/**
 * 过滤请求 headers，移除基础 HTTP headers，保留业务相关的 headers
 * @param headers 原始请求 headers
 * @returns 过滤后的 headers
 */
export function filterHeaders(headers: Record<string, unknown>): Record<string, string> {
  const basicHeaders = new Set([
    'host',
    'connection',
    'content-length',
    'content-type',
    'accept',
    'accept-encoding',
    'user-agent',
    'cache-control',
    'pragma',
    'upgrade-insecure-requests',
    'if-modified-since',
    'if-none-match',
  ])

  const filtered: Record<string, string> = {}

  for (const [key, value] of Object.entries(headers)) {
    const lowerKey = key.toLowerCase()
    if (!basicHeaders.has(lowerKey)) {
      if (typeof value === 'string') {
        filtered[key] = value
      }
      else if (Array.isArray(value)) {
        filtered[key] = value.join(', ')
      }
    }
  }

  return filtered
}

/**
 * 判断消息是否应该被过滤
 * 过滤掉 type 为 user 且 isSynthetic 为 true 的消息
 * 这些消息不应该保存到数据库，也不应该返回到前端
 */
export function shouldFilterSyntheticMessage(message: SDKMessage): boolean {
  return (
    message.type === 'user'
    && 'isSynthetic' in message
    && message.isSynthetic === true
  ) || message.type === 'system'
}

export function sanitizeMessage(msg: SDKMessage): Omit<SDKMessage, 'session_id'> {
  const { session_id, ...rest } = msg
  if (rest.type === 'assistant') {
    rest.message.content.forEach((block) => {
      if (block.type === 'text' && block.text === '(no content)') {
        block.text = ''
      }
    })
  }
  if (rest.type === 'user' && typeof rest.message.content !== 'string') {
    rest.message.content.forEach((block) => {
      if (block.type === 'tool_result' && block.content && typeof block.content !== 'string') {
        block.content.forEach((subBlock) => {
          if (subBlock.type === 'image') {
            if (subBlock.source.type === 'base64') {
              subBlock.source.data = ''
            }
          }
        })
      }
    })
    if (rest.tool_use_result && typeof rest.tool_use_result !== 'string' && Array.isArray(rest.tool_use_result)) {
      rest.tool_use_result.forEach((block) => {
        if (block.type === 'image') {
          if (block.source.type === 'base64') {
            block.source.data = ''
          }
        }
      })
    }
  }
  return rest
}
