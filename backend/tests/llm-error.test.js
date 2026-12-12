const { describeHttpError } = require('../services/llm');

const fakeResp = (status, raw) => ({ status, text: async () => raw });

describe('上游 HTTP 错误解析', () => {
  it('标准 OpenAI 格式 error.message 被提取并透传', async () => {
    const err = await describeHttpError(fakeResp(500, JSON.stringify({
      error: { message: 'No endpoints found for stealth/space-bunny-alpha', type: 'invalid_request_error' }
    })));
    expect(err).toBeInstanceOf(Error);
    expect(err.status).toBe(500);
    expect(err.message).toContain('No endpoints found');
  });

  it('非标准网关格式 error 为字符串时同样透传（cline 网关场景）', async () => {
    const err = await describeHttpError(fakeResp(500, JSON.stringify({
      error: 'No endpoints found that support tool use'
    })));
    expect(err.message).toContain('No endpoints found that support tool use');
  });

  it('message 字段的错误也能提取', async () => {
    const err = await describeHttpError(fakeResp(502, JSON.stringify({
      message: 'upstream timeout'
    })));
    expect(err.message).toContain('upstream timeout');
  });

  it('非 JSON 纯文本响应原样透传', async () => {
    const err = await describeHttpError(fakeResp(502, 'Bad Gateway from nginx'));
    expect(err.message).toContain('Bad Gateway from nginx');
  });

  it('401 映射为 API Key 提示', async () => {
    const err = await describeHttpError(fakeResp(401, JSON.stringify({ error: { message: 'bad key' } })));
    expect(err.status).toBe(401);
    expect(err.message).toContain('API Key 无效');
    expect(err.message).toContain('bad key');
  });

  it('404 映射为 Base URL/模型名提示', async () => {
    const err = await describeHttpError(fakeResp(404, ''));
    expect(err.status).toBe(404);
    expect(err.message).toContain('Base URL 或模型名不正确');
  });

  it('429 映射为限流提示', async () => {
    const err = await describeHttpError(fakeResp(429, ''));
    expect(err.message).toContain('限流');
  });

  it('无细节的其他状态码回退为通用提示', async () => {
    const err = await describeHttpError(fakeResp(503, ''));
    expect(err.message).toBe('LLM 服务返回 503');
  });

  it('超长错误信息截断到 300 字符', async () => {
    const err = await describeHttpError(fakeResp(500, 'x'.repeat(1000)));
    expect(err.message.length).toBeLessThanOrEqual(300);
  });

  it('错误信息中的换行与多空白被折叠', async () => {
    const err = await describeHttpError(fakeResp(500, JSON.stringify({ error: 'line1\n\nline2\t tab' })));
    expect(err.message).toContain('line1 line2 tab');
  });
});
