// streamChat 核心循环测试：只 mock global.fetch 返回手工构造的 SSE 流，其余全部走真实代码
const { streamChat, LLMError } = require('../services/llm');

const ORIGINAL_FETCH = global.fetch;

const openaiChunk = (delta, finishReason = null) => JSON.stringify({
  choices: [{ delta, finish_reason: finishReason }]
});

// 组装 OpenAI 风格 SSE 文本（自动追加 [DONE]）
const sse = (...items) => items.map((i) => `data: ${i}\n\n`).join('') + 'data: [DONE]\n\n';

const sseResponse = (sseText, { status = 200, ok = true } = {}) => {
  const encoder = new TextEncoder();
  return {
    ok,
    status,
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(sseText));
        controller.close();
      }
    })
  };
};

const textChunks = (text) => [
  sse(openaiChunk({ content: text.slice(0, 3) })),
  sse(openaiChunk({ content: text.slice(3) }), null),
];

// 第一轮返回工具调用、第二轮返回文本的标准两轮剧本
const toolCallChunks = (toolCall, finalText) => [
  sse(
    JSON.stringify({
      choices: [{
        index: 0,
        delta: {
          tool_calls: [
            { index: 0, id: 'call_1', function: { name: toolCall.name.slice(0, 8), arguments: '' } }
          ]
        },
        finish_reason: null
      }]
    }),
    JSON.stringify({
      choices: [{
        index: 0,
        delta: {
          tool_calls: [
            { index: 0, function: { name: toolCall.name.slice(8), arguments: JSON.stringify(toolCall.args) } }
          ]
        },
        finish_reason: 'tool_calls'
      }]
    })
  ),
  sse(openaiChunk({ content: finalText }, 'stop')),
];

const emptyChunks = () => [sse()];

const streamChatBase = (overrides = {}) => ({
  baseUrl: 'https://fake.example.com/v1/',
  apiKey: 'sk-test',
  model: 'test-model',
  messages: [{ role: 'user', content: '你好' }],
  tools: [{ type: 'function', function: { name: 'search_events', parameters: {} } }],
  executor: async () => [],
  ...overrides
});

beforeEach(() => {
  global.fetch = jest.fn();
});

afterEach(() => {
  global.fetch = ORIGINAL_FETCH;
  jest.useRealTimers();
});

describe('纯文本流式输出', () => {
  it('delta 分段累积并逐段触发 onDelta，返回完整文本', async () => {
    global.fetch
      .mockResolvedValueOnce(sseResponse(sse(openaiChunk({ content: '你' }), openaiChunk({ content: '好呀' }, 'stop'))));

    const deltas = [];
    const result = await streamChat(streamChatBase({
      onDelta: (t) => deltas.push(t)
    }));

    expect(result).toBe('你好呀');
    expect(deltas).toEqual(['你', '好呀']);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    // 请求体携带工具定义与流式标志
    const reqBody = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(reqBody.stream).toBe(true);
    expect(reqBody.tools[0].function.name).toBe('search_events');
  });
});

describe('工具调用循环', () => {
  it('第一轮 tool_calls → executor 执行 → 工具结果回填 → 第二轮生成回答', async () => {
    const executorArgsSeen = [];
    const executorResults = [{ id: 'e1', title: '事件甲', content: '内容甲', type: '工作', status: '进行中', startDate: '2026-11-01', endDate: null }];

    global.fetch
      .mockResolvedValueOnce(sseResponse(toolCallChunks({ name: 'search_events', args: { keyword: '甲' } }, '根据查询结果，你有一个事件甲。')[0]))
      .mockResolvedValueOnce(sseResponse(toolCallChunks({ name: 'search_events', args: { keyword: '甲' } }, '根据查询结果，你有一个事件甲。')[1]));

    let toolEventsSent = null;
    const result = await streamChat(streamChatBase({
      executor: async (args) => {
        executorArgsSeen.push(args);
        return executorResults;
      },
      onToolEvents: (events) => { toolEventsSent = events; }
    }));

    // executor 收到解析后的参数
    expect(executorArgsSeen).toEqual([{ keyword: '甲' }]);
    // onToolEvents 收到 executor 结果
    expect(toolEventsSent).toEqual(executorResults);
    // 第二轮请求的 messages 中包含 tool 角色消息，内容为工具结果
    const secondBody = JSON.parse(global.fetch.mock.calls[1][1].body);
    const toolMsg = secondBody.messages.find((m) => m.role === 'tool');
    expect(toolMsg.tool_call_id).toBe('call_1');
    const parsed = JSON.parse(toolMsg.content);
    expect(parsed.ok).toBe(true);
    expect(parsed.count).toBe(1);
    expect(parsed.events[0].title).toBe('事件甲');
    // 最终回答来自第二轮
    expect(result).toBe('根据查询结果，你有一个事件甲。');
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('executor 抛错时回填失败结果，对话不中断', async () => {
    global.fetch
      .mockResolvedValueOnce(sseResponse(toolCallChunks({ name: 'search_events', args: {} }, '查询出了点问题，请稍后再试。')[0]))
      .mockResolvedValueOnce(sseResponse(toolCallChunks({ name: 'search_events', args: {} }, '查询出了点问题，请稍后再试。')[1]));

    const result = await streamChat(streamChatBase({
      executor: async () => { throw new Error('数据库炸了'); }
    }));

    expect(result).toBe('查询出了点问题，请稍后再试。');
    const secondBody = JSON.parse(global.fetch.mock.calls[1][1].body);
    const toolMsg = secondBody.messages.find((m) => m.role === 'tool');
    const parsed = JSON.parse(toolMsg.content);
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toContain('失败');
  });

  it('连续工具调用达到轮数上限后返回空字符串', async () => {
    // 每轮都要求工具调用：round0-2 执行（共 3 次 executor），round3 不再执行
    global.fetch.mockImplementation(async () => sseResponse(toolCallChunks({ name: 'search_events', args: {} }, '')[0]));

    const executorCalls = jest.fn().mockResolvedValue([]);
    const result = await streamChat(streamChatBase({ executor: executorCalls }));

    expect(result).toBe('');
    expect(executorCalls).toHaveBeenCalledTimes(3);
    expect(global.fetch).toHaveBeenCalledTimes(4);
  });
});

describe('空响应自动重试', () => {
  it('第一轮空响应后自动重试一次并成功', async () => {
    global.fetch
      .mockResolvedValueOnce(sseResponse(emptyChunks()[0]))
      .mockResolvedValueOnce(sseResponse(sse(openaiChunk({ content: '重试后正常' }, 'stop'))));

    const deltas = [];
    const result = await streamChat(streamChatBase({ onDelta: (t) => deltas.push(t) }));

    expect(result).toBe('重试后正常');
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(deltas).toEqual(['重试后正常']);
  });

  it('连续空响应最终抛出 LLMError 502', async () => {
    global.fetch.mockImplementation(async () => sseResponse(emptyChunks()[0]));

    await expect(streamChat(streamChatBase())).rejects.toBeInstanceOf(LLMError);
    await expect(streamChat(streamChatBase())).rejects.toMatchObject({ status: 502 });
    await expect(streamChat(streamChatBase())).rejects.toThrow('AI 服务返回了空响应');
  });
});

describe('上游故障透传', () => {
  it('HTTP 200 + SSE 流内 error 事件抛出 LLMError 透传上游消息（cline 网关场景）', async () => {
    global.fetch.mockImplementation(async () => sseResponse(sse(JSON.stringify({ error: 'No endpoints found that support tool use' }))));

    await expect(streamChat(streamChatBase())).rejects.toBeInstanceOf(LLMError);
    await expect(streamChat(streamChatBase())).rejects.toMatchObject({ status: 502 });
    await expect(streamChat(streamChatBase())).rejects.toThrow('No endpoints found that support tool use');
  });

  it('HTTP 500 响应经 describeHttpError 转为可读 LLMError', async () => {
    global.fetch.mockImplementation(async () => ({
      ok: false,
      status: 500,
      text: async () => JSON.stringify({ error: { message: 'internal upstream error' } })
    }));

    await expect(streamChat(streamChatBase())).rejects.toBeInstanceOf(LLMError);
    await expect(streamChat(streamChatBase())).rejects.toMatchObject({ status: 500 });
    await expect(streamChat(streamChatBase())).rejects.toThrow('internal upstream error');
  });

  it('超长的流内错误信息被截断到 300 字符', async () => {
    const longMsg = 'x'.repeat(500);
    global.fetch.mockImplementation(async () => sseResponse(sse(JSON.stringify({ error: longMsg }))));

    let caught = null;
    try {
      await streamChat(streamChatBase());
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(LLMError);
    expect(caught.message.length).toBeLessThanOrEqual(300);
  });
});

describe('空闲超时', () => {
  it('流长时间无数据时触发 504 超时', async () => {
    jest.useFakeTimers();

    // 模拟挂起的流：发出一段数据后永久等待，abort 时以 AbortError 拒绝
    const hangingResponse = (signal) => {
      const encoder = new TextEncoder();
      let abortReject = null;
      const body = new ReadableStream({
        start(controller) {
          // 只发一行不含 [DONE] 的数据，流保持打开，等待空闲超时触发
          controller.enqueue(encoder.encode(`data: ${openaiChunk({ content: 'a' })}\n\n`));
          if (signal.aborted) return;
          signal.addEventListener('abort', () => {
            if (abortReject) abortReject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
          }, { once: true });
        },
        pull() {
          return new Promise((resolve, reject) => {
            if (signal.aborted) {
              reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
              return;
            }
            abortReject = reject;
          });
        }
      });
      return { ok: true, status: 200, body };
    };

    global.fetch.mockImplementation(async (url, opts = {}) => hangingResponse(opts.signal));

    const promise = streamChat(streamChatBase());
    const assertion = expect(promise).rejects.toBeInstanceOf(LLMError);
    const statusAssertion = expect(promise).rejects.toMatchObject({ status: 504 });

    // 推进假时钟越过 30 秒空闲阈值
    await jest.advanceTimersByTimeAsync(31000);
    await assertion;
    await statusAssertion;
  });
});
