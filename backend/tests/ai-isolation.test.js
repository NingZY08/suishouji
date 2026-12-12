// AI 事件查询跨用户隔离测试
// 通过 mock streamChat 直接驱动真实 executor，验证 userId 强制注入不可旁路
jest.mock('../services/llm', () => {
  const actual = jest.requireActual('../services/llm');
  return { ...actual, streamChat: jest.fn() };
});

const request = require('supertest');
const app = require('../app');
const sequelize = require('../config/database');
const { User, Event, AiConfig } = require('../models');
const { encrypt } = require('../utils/crypto');
const { createUser, login, makeToken } = require('./helpers');
const { streamChat } = require('../services/llm');

const parseSse = (text) => text
  .split('\n')
  .filter((l) => l.startsWith('data: '))
  .map((l) => JSON.parse(l.slice(6)));

let userA;
let userB;
let tokenA;

beforeAll(async () => {
  await sequelize.sync({ force: true });
  userA = await createUser({ username: 'userA' });
  userB = await createUser({ username: 'userB' });
  tokenA = (await login(userA.email)).token;

  await Event.bulkCreate([
    { userId: userA.id, title: '蓝图评审会-A', content: '讨论项目蓝图', typeLevel1: '工作', status: 'completed', startDate: '2026-11-01' },
    { userId: userA.id, title: '蓝图定稿-A', content: '蓝图最终确认', typeLevel1: '工作', status: 'completed', startDate: '2026-11-05' },
    { userId: userB.id, title: '蓝图评审会-B', content: 'B用户的蓝图会议', typeLevel1: '工作', status: 'completed', startDate: '2026-11-02' },
    { userId: userB.id, title: '私密事项-B', content: 'B的私人蓝图计划', typeLevel1: '个人', status: 'pending', startDate: '2026-11-03' }
  ]);

  await AiConfig.create({
    userId: userA.id,
    name: 'test-config',
    baseUrl: 'https://fake.example.com/v1',
    apiKeyEnc: encrypt('sk-test-key'),
    model: 'test-model',
    isDefault: true
  });
});

afterAll(async () => {
  await sequelize.close();
});

beforeEach(() => {
  streamChat.mockReset();
});

describe('AI 事件查询跨用户隔离', () => {
  it('A 用户查询：工具结果只包含 A 自己的事件，B 的事件不可见', async () => {
    streamChat.mockImplementation(async ({ executor, onDelta, onToolEvents }) => {
      const events = await executor({ keyword: '蓝图' });
      if (onToolEvents) onToolEvents(events);
      onDelta(`命中 ${events.length} 条`);
      return `命中 ${events.length} 条`;
    });

    const res = await request(app)
      .post('/api/ai/chat')
      .send({ messages: [{ role: 'user', content: '帮我找蓝图相关的事件' }] })
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.status).toBe(200);
    const frames = parseSse(res.text);
    const toolFrame = frames.find((f) => f.type === 'tool');
    expect(toolFrame).toBeTruthy();

    const titles = toolFrame.events.map((e) => e.title);
    // executor 按 startDate 倒序返回
    expect(titles).toEqual(['蓝图定稿-A', '蓝图评审会-A']);
    expect(titles.some((t) => t.endsWith('-B'))).toBe(false);
    expect(frames.some((f) => f.type === 'done')).toBe(true);
  });

  it('关键词只命中 B 独有事件时，A 得到空结果', async () => {
    streamChat.mockImplementation(async ({ executor, onDelta }) => {
      const events = await executor({ keyword: '私密事项' });
      onDelta(`命中 ${events.length} 条`);
      return `命中 ${events.length} 条`;
    });

    const res = await request(app)
      .post('/api/ai/chat')
      .send({ messages: [{ role: 'user', content: '查私密事项' }] })
      .set('Authorization', `Bearer ${tokenA}`);

    const frames = parseSse(res.text);
    // 路由约定：空结果不发送 tool 帧，直接 done
    const toolFrame = frames.find((f) => f.type === 'tool');
    expect(toolFrame).toBeUndefined();
    expect(frames.some((f) => f.type === 'done')).toBe(true);
  });

  it('executor 忽略 LLM 参数中伪造的用户标识（userId 只来自登录态）', async () => {
    streamChat.mockImplementation(async ({ executor, onDelta, onToolEvents }) => {
      // 模拟恶意模型在工具参数里夹带 userId 篡改企图
      const events = await executor({ keyword: '蓝图', userId: userB.id, user_id: userB.id });
      if (onToolEvents) onToolEvents(events);
      onDelta(`命中 ${events.length} 条`);
      return `命中 ${events.length} 条`;
    });

    const res = await request(app)
      .post('/api/ai/chat')
      .send({ messages: [{ role: 'user', content: '查蓝图' }] })
      .set('Authorization', `Bearer ${tokenA}`);

    const frames = parseSse(res.text);
    const toolFrame = frames.find((f) => f.type === 'tool');
    expect(toolFrame.events.every((e) => e.title.endsWith('-A'))).toBe(true);
  });

  it('executor 返回的事件包含内容摘要且超长截断', async () => {
    const longContent = '长'.repeat(900);
    await Event.create({
      userId: userA.id, title: '超长内容-A', content: longContent,
      typeLevel1: '工作', status: 'completed', startDate: '2026-11-06'
    });
    streamChat.mockImplementation(async ({ executor, onDelta, onToolEvents }) => {
      const events = await executor({ keyword: '超长内容' });
      if (onToolEvents) onToolEvents(events);
      onDelta(`命中 ${events.length} 条`);
      return `命中 ${events.length} 条`;
    });

    const res = await request(app)
      .post('/api/ai/chat')
      .send({ messages: [{ role: 'user', content: '查超长内容' }] })
      .set('Authorization', `Bearer ${tokenA}`);

    const frames = parseSse(res.text);
    const toolFrame = frames.find((f) => f.type === 'tool');
    expect(toolFrame.events[0].content.endsWith('…（内容过长已截断）')).toBe(true);
    expect(toolFrame.events[0].content.length).toBeLessThanOrEqual(810);
  });

  it('无 token 发起 AI 对话返回 401', async () => {
    const res = await request(app)
      .post('/api/ai/chat')
      .send({ messages: [{ role: 'user', content: 'hi' }] });
    expect(res.status).toBe(401);
  });
});
