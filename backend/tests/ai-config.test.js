const request = require('supertest');
const app = require('../app');
const sequelize = require('../config/database');
const { AiConfig } = require('../models');
const { encrypt, decrypt } = require('../utils/crypto');
const { createUser, login } = require('./helpers');

let userA;
let userB;
let tokenA;
let tokenB;

const buildConfig = (overrides = {}) => ({
  name: '测试配置',
  baseUrl: 'https://api.example.com/v1/',
  model: 'test-model',
  apiKey: 'sk-live-secret-9999',
  ...overrides
});

beforeAll(async () => {
  await sequelize.sync({ force: true });
  userA = await createUser({ username: 'cfgA' });
  userB = await createUser({ username: 'cfgB' });
  tokenA = (await login(userA.email)).token;
  tokenB = (await login(userB.email)).token;
});

afterAll(async () => {
  await sequelize.close();
});

describe('创建 AI 配置', () => {
  it('创建成功，Key 加密落库且首个配置自动成为默认', async () => {
    const res = await request(app)
      .post('/api/ai/configs')
      .send(buildConfig())
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.status).toBe(201);
    const saved = await AiConfig.findOne({ where: { userId: userA.id } });
    expect(saved.isDefault).toBe(true);
    // 落库的不是明文
    expect(saved.apiKeyEnc).not.toContain('sk-live-secret-9999');
    // 密文可解密还原
    expect(decrypt(saved.apiKeyEnc)).toBe('sk-live-secret-9999');
  });

  it('第二个配置不再自动设为默认', async () => {
    const res = await request(app)
      .post('/api/ai/configs')
      .send(buildConfig({ name: '第二配置' }))
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.status).toBe(201);
    const created = await AiConfig.findByPk(res.body.id);
    expect(created.isDefault).toBe(false);
  });

  it('缺少 API Key 返回 400', async () => {
    const res = await request(app)
      .post('/api/ai/configs')
      .send(buildConfig({ apiKey: '' }))
      .set('Authorization', `Bearer ${tokenA}`);
    expect(res.status).toBe(400);
  });

  it('非法 Base URL 返回 400', async () => {
    // 注：isURL({ require_tld: false }) 是宽松校验（允许 localhost/内网），'not-a-url' 会被当作主机名放行；
    // 含空格等明显非法格式才被拒绝
    const res = await request(app)
      .post('/api/ai/configs')
      .send(buildConfig({ baseUrl: 'http://bad url with spaces' }))
      .set('Authorization', `Bearer ${tokenA}`);
    expect(res.status).toBe(400);
  });
});

describe('配置列表与脱敏', () => {
  it('列表返回脱敏 Key（尾 4 位）且不泄露完整 Key/密文', async () => {
    const res = await request(app)
      .get('/api/ai/configs')
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThanOrEqual(2);
    const first = res.body[0];
    expect(first.apiKeyMasked).toBe('****9999');
    expect(JSON.stringify(res.body)).not.toContain('sk-live-secret-9999');
    expect(first).not.toHaveProperty('apiKeyEnc');
    expect(first).not.toHaveProperty('apiKey');
  });

  it('配置列表跨用户隔离：B 看不到 A 的配置', async () => {
    const res = await request(app)
      .get('/api/ai/configs')
      .set('Authorization', `Bearer ${tokenB}`);

    expect(res.status).toBe(200);
    expect(res.body.length).toBe(0);
  });
});

describe('更新 AI 配置', () => {
  it('更新时 apiKey 留空表示沿用已保存的 Key', async () => {
    const created = await request(app)
      .post('/api/ai/configs')
      .send(buildConfig({ name: '沿用Key目标' }))
      .set('Authorization', `Bearer ${tokenA}`);
    const configId = created.body.id;
    const before = await AiConfig.findByPk(configId);

    const res = await request(app)
      .put(`/api/ai/configs/${configId}`)
      .send(buildConfig({ name: '沿用Key目标-改', apiKey: '' }))
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.status).toBe(200);
    const after = await AiConfig.findByPk(configId);
    expect(after.name).toBe('沿用Key目标-改');
    expect(after.apiKeyEnc).toBe(before.apiKeyEnc);
    expect(decrypt(after.apiKeyEnc)).toBe('sk-live-secret-9999');
  });

  it('更新时提供新 Key 则替换', async () => {
    const created = await request(app)
      .post('/api/ai/configs')
      .send(buildConfig({ name: '换Key目标' }))
      .set('Authorization', `Bearer ${tokenA}`);

    const res = await request(app)
      .put(`/api/ai/configs/${created.body.id}`)
      .send(buildConfig({ name: '换Key目标', apiKey: 'sk-new-key-1111' }))
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.status).toBe(200);
    const after = await AiConfig.findByPk(created.body.id);
    expect(decrypt(after.apiKeyEnc)).toBe('sk-new-key-1111');
  });

  it('B 更新 A 的配置返回 404', async () => {
    const created = await request(app)
      .post('/api/ai/configs')
      .send(buildConfig({ name: 'A的私有配置' }))
      .set('Authorization', `Bearer ${tokenA}`);

    const res = await request(app)
      .put(`/api/ai/configs/${created.body.id}`)
      .send(buildConfig({ name: '被篡改' }))
      .set('Authorization', `Bearer ${tokenB}`);

    expect(res.status).toBe(404);
  });
});

describe('切换默认配置', () => {
  it('切换后旧默认自动取消', async () => {
    const second = await AiConfig.findOne({ where: { userId: userA.id, isDefault: false } });

    const res = await request(app)
      .put(`/api/ai/configs/${second.id}/default`)
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.status).toBe(200);
    const defaults = await AiConfig.findAll({ where: { userId: userA.id, isDefault: true } });
    expect(defaults.length).toBe(1);
    expect(defaults[0].id).toBe(second.id);
  });

  it('B 切换 A 的配置为默认返回 404', async () => {
    const aConfig = await AiConfig.findOne({ where: { userId: userA.id } });

    const res = await request(app)
      .put(`/api/ai/configs/${aConfig.id}/default`)
      .set('Authorization', `Bearer ${tokenB}`);

    expect(res.status).toBe(404);
  });
});

describe('删除 AI 配置', () => {
  it('删除默认配置后自动指定剩余最早一条为默认', async () => {
    const current = await request(app)
      .get('/api/ai/configs')
      .set('Authorization', `Bearer ${tokenA}`);
    // 按接口排序：默认在前
    const defaultConfig = current.body.find((c) => c.isDefault);

    const res = await request(app)
      .delete(`/api/ai/configs/${defaultConfig.id}`)
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.status).toBe(200);
    const rest = await AiConfig.findAll({ where: { userId: userA.id }, order: [['id', 'ASC']] });
    expect(rest.length).toBeGreaterThanOrEqual(1);
    const defaults = rest.filter((c) => c.isDefault);
    expect(defaults.length).toBe(1);
    expect(defaults[0].id).toBe(rest[0].id);
  });

  it('删除不存在的配置返回 404', async () => {
    const res = await request(app)
      .delete('/api/ai/configs/999999')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(res.status).toBe(404);
  });
});

describe('损坏配置的容错', () => {
  it('apiKeyEnc 损坏时列表显示已损坏标记', async () => {
    await AiConfig.create({
      userId: userB.id,
      name: '损坏配置',
      baseUrl: 'https://api.example.com/v1',
      apiKeyEnc: 'not-a-valid-cipher',
      model: 'test-model',
      isDefault: true
    });

    const res = await request(app)
      .get('/api/ai/configs')
      .set('Authorization', `Bearer ${tokenB}`);

    expect(res.status).toBe(200);
    const broken = res.body.find((c) => c.name === '损坏配置');
    expect(broken.apiKeyMasked).toBe('****（已损坏）');
  });
});
