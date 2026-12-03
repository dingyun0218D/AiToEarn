import type { ContentBlockParam } from '@anthropic-ai/sdk/resources'
import { ResponseCode, UserType } from '@yikart/common'
import { AiLogStatus, ContentGenerationTaskStatus } from '@yikart/mongodb'
import { describe, expect, it, vi } from 'vitest'
import { inlineImageBlocks, sanitizeContentBlocksForLog } from '../agent.utils'
import { AgentMessageType } from '../agent.vo'
import { AgentRuntimeService } from './agent-runtime.service'

describe('inlineImageBlocks', () => {
  it('inlines URL image blocks as base64 and preserves non-image blocks', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4])
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'image/jpg; charset=binary' },
      }),
    )

    const blocks: ContentBlockParam[] = [
      { type: 'text', text: 'hello' },
      {
        type: 'image',
        source: {
          type: 'url',
          url: 'https://example.com/photo.jpg',
        },
      },
    ]

    const result = await inlineImageBlocks(blocks, { fetchFn })

    expect(result[0]).toEqual({ type: 'text', text: 'hello' })
    expect(result[1]).toEqual({
      type: 'image',
      source: {
        type: 'base64',
        media_type: 'image/jpeg',
        data: Buffer.from(bytes).toString('base64'),
      },
    })
  })

  it('infers media type from URL extension when content-type is octet-stream', async () => {
    const bytes = new Uint8Array([9, 8, 7])
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      }),
    )

    const result = await inlineImageBlocks(
      [
        {
          type: 'image',
          source: { type: 'url', url: 'https://example.com/pic.png?token=1' },
        },
      ],
      { fetchFn },
    )

    expect(result[0]).toEqual({
      type: 'image',
      source: {
        type: 'base64',
        media_type: 'image/png',
        data: Buffer.from(bytes).toString('base64'),
      },
    })
  })

  it('falls back to original URL block when fetch fails or exceeds maxBytes', async () => {
    const logger = { warn: vi.fn() }
    const failFetch = vi.fn().mockResolvedValue(new Response('not found', { status: 404 }))
    const oversizedFetch = vi.fn().mockResolvedValue(
      new Response(new Uint8Array(10), {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': '10' },
      }),
    )

    const urlBlock: ContentBlockParam = {
      type: 'image',
      source: { type: 'url', url: 'https://example.com/a.png' },
    }

    const failedResult = await inlineImageBlocks([urlBlock], { fetchFn: failFetch, logger })
    expect(failedResult[0]).toEqual(urlBlock)

    const oversizedResult = await inlineImageBlocks([urlBlock], {
      fetchFn: oversizedFetch,
      maxBytes: 5,
      logger,
    })
    expect(oversizedResult[0]).toEqual(urlBlock)
    expect(logger.warn).toHaveBeenCalledTimes(2)
  })
})

describe('sanitizeContentBlocksForLog', () => {
  it('redacts base64 image data for logging', () => {
    const blocks: ContentBlockParam[] = [
      { type: 'text', text: 'prompt' },
      {
        type: 'image',
        source: {
          type: 'base64',
          media_type: 'image/jpeg',
          data: 'abcdef',
        },
      },
    ]

    expect(sanitizeContentBlocksForLog(blocks)).toEqual([
      { type: 'text', text: 'prompt' },
      {
        type: 'image',
        source: {
          type: 'base64',
          media_type: 'image/jpeg',
          data: '<base64:6 chars>',
        },
      },
    ])
  })
})

describe('agentRuntimeService.transformMessage', () => {
  function createService() {
    const aiLogRepo = { create: vi.fn().mockResolvedValue(undefined) }
    const contentGenerateRepository = {
      updateMessage: vi.fn().mockResolvedValue(undefined),
      updateStatus: vi.fn().mockResolvedValue(undefined),
    }

    const service = new AgentRuntimeService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      aiLogRepo as never,
      contentGenerateRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    )

    return {
      service: service as unknown as {
        transformMessage: (
          chunk: unknown,
          taskId: string,
          userId: string,
          userType: UserType,
          taskResult?: unknown,
          sessionId?: string,
        ) => Promise<{ type: AgentMessageType, code?: number }>
      },
      aiLogRepo,
      contentGenerateRepository,
    }
  }

  it('treats result chunk with subtype success and is_error true as error', async () => {
    const { service, aiLogRepo, contentGenerateRepository } = createService()

    const chunk = {
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: 'API Error: 400 Failed to download image',
      total_cost_usd: 0.01,
      session_id: 'sess-1',
      modelUsage: {},
    }

    const output = await service.transformMessage(chunk, 'task-1', 'user-1', UserType.User, undefined, 'sess-1')

    expect(output.type).toBe(AgentMessageType.Error)
    expect(output.code).toBe(ResponseCode.AgentTaskFailed)
    expect(contentGenerateRepository.updateStatus).toHaveBeenCalledWith('task-1', ContentGenerationTaskStatus.Error)
    expect(aiLogRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      status: AiLogStatus.Failed,
    }))
  })

  it('marks task completed when result chunk has subtype success and is_error false', async () => {
    const { service, aiLogRepo, contentGenerateRepository } = createService()

    const chunk = {
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Done',
      uuid: 'uuid-2',
      duration_ms: 100,
      duration_api_ms: 80,
      num_turns: 1,
      total_cost_usd: 0.01,
      session_id: 'sess-2',
      modelUsage: {},
    }

    const output = await service.transformMessage(chunk, 'task-2', 'user-1', UserType.User, undefined, 'sess-2')

    expect(output.type).toBe(AgentMessageType.Result)
    expect(contentGenerateRepository.updateStatus).toHaveBeenCalledWith('task-2', ContentGenerationTaskStatus.Completed)
    expect(aiLogRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      status: AiLogStatus.Success,
    }))
  })
})
